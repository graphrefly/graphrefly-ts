import { assertLocalName } from "../node/naming.js";
/**
 * Checkpoint restore (R-checkpoint@1, graphrefly:D802; TS layout graphrefly-ts:D178).
 *
 * Restore builds a new graph from a strict-JSON checkpoint: no subscribers, each node after its
 * declared dependencies and otherwise in checkpoint order, and no recipe function runs. A state
 * gets its saved values as one array and then its terminal; a computed node gets its values,
 * terminal, private state and lifetime dependencies as a construction seed (R-subscription@3),
 * and an open one a note of what it received and its function wrapped: its first run runs the
 * function once only if a dependency no longer holds what it had received (restore-first-run).
 * No storage I/O.
 */

import type { Ctx, NodeFn } from "../ctx/types.js";
import { strictCanonicalJsonBytes } from "../json/codec.js";
import type { Node, OperatorHost } from "../node/node.js";
import type { NodeOptions, NodeSeed } from "../node/types.js";
import { isInvalidErrorPayload, SENTINEL } from "../protocol/messages.js";
import {
	CHECKPOINT_REFUSAL,
	checkpointJsonOf,
	GRAPH_CHECKPOINT_FORMAT,
	type GraphCheckpoint,
	type GraphCheckpointJson,
	type GraphCheckpointNode,
	type GraphCheckpointPolicies,
	type GraphCheckpointRecipe,
	type GraphCheckpointSugar,
	type GraphCheckpointTerminal,
	notRestorable,
	OperatorInputsError,
	toCheckpointJson,
} from "./checkpoint.js";
import { type PlaceMember, snapshotRequest } from "./data-structures/core.js";
import type { IndexRow, ReactiveIndex } from "./data-structures/reactive-index.js";
import { restoreReactiveIndexFromBackendState } from "./data-structures/reactive-index.js";
import { createReactiveList, type ReactiveList } from "./data-structures/reactive-list.js";
import { createReactiveLog, type ReactiveLog } from "./data-structures/reactive-log.js";
import {
	type ReactiveMap,
	restoreReactiveMapFromBackendState,
} from "./data-structures/reactive-map.js";
import {
	buildWithRestoreSeeds,
	type Graph,
	graph,
	hostOfGraph,
	isCheckpointSugar,
	restoreNodeInGraph,
	restoreStateNodeInGraph,
	sugarNodeParts,
} from "./graph.js";
import { isNonAuthoritativeCollectionHelper } from "./graph-support.js";
import { operatorRestoreRegistry } from "./operator-restore.js";
import { admitsLifetime, checkOperatorInputs, operatorNodeFn, operatorSetup } from "./operators.js";
import { pausableRestoreDescriptor } from "./pause.js";
import { restartRecipes } from "./restart.js";
import { type RestoredReceived, restoredNote } from "./restore-first-run.js";
import {
	forgetRestoredCollections,
	keptCollections,
	markRestoredGraph,
	restoredNode,
} from "./restored-modules.js";
import { timer } from "./sources.js";
import { timeRecipes } from "./time.js";
import { checkedTimers, type Timers } from "./timers.js";
import * as topology from "./topology.js";

/** Any function a definition may name: an operator's callback (O-common@2). */
// biome-ignore lint/suspicious/noExplicitAny: a definition names a callback of any signature.
export type DefinedFn = (...args: any[]) => unknown;

/**
 * A registered named function, for a recipe whose configuration names one: a built-in operator's
 * callback, given with a recipe (O-common@2, R-checkpoint).
 */
export interface GraphRestoreDefinition<F extends DefinedFn = DefinedFn> {
	readonly kind: "definition";
	readonly ref: string;
	readonly fn: F;
}

/** What a recipe factory gives: the instance's function and any setup (R-checkpoint). */
export interface GraphRecipeBuild {
	readonly fn: NodeFn;
	readonly setup?: NodeOptions["setup"];
}

/** What a recipe factory is given besides its configuration (R-checkpoint). */
export interface GraphRecipeContext {
	/** The graph being restored. */
	readonly graph: Graph;
	/** The node's id. */
	readonly id: string;
	/** The host of the graph being restored, over the node's declared dependencies. */
	readonly host: OperatorHost;
	/** Build another registered recipe, for a recipe that takes another by reference. */
	make(recipe: GraphCheckpointRecipe): GraphRecipeBuild;
	/** A registered named function. */
	definition<F extends DefinedFn = DefinedFn>(ref: string): GraphRestoreDefinition<F>;
}

/** A registered recipe factory: given its configuration, it gives the function and setup. */
export interface GraphRecipeFactory<C = GraphCheckpointJson | undefined> {
	readonly ref: string;
	validateConfig?(config: GraphCheckpointJson | undefined): C;
	build(config: C, ctx: GraphRecipeContext): GraphRecipeBuild;
}

/**
 * What a recipe factory gives for a node built with `g.derived`, `g.effect` or `g.producer`
 * (R-checkpoint): the value-level callback, and for a producer its setup when it has one. For
 * derived it is `(...values) => value`, for effect `(...values) => cleanup | void`, for producer
 * the `NodeFn`. Restore builds the node with the same sugar and gate around it.
 */
export interface GraphSugarRecipeBuild {
	readonly fn: (...args: any[]) => unknown;
	/**
	 * A producer's setup, which runs at the restored producer's first activation and reopens its
	 * work; a derived or an effect takes none, and one given is refused.
	 */
	// biome-ignore lint/suspicious/noConfusingVoidType: a setup returns its cleanup or nothing.
	readonly setup?: (ctx: Ctx) => (() => void) | undefined | void;
}

/** A registered recipe factory for a sugar node: given its configuration, it gives the callback. */
export interface GraphSugarRecipeFactory<C = GraphCheckpointJson | undefined> {
	readonly ref: string;
	validateConfig?(config: GraphCheckpointJson | undefined): C;
	build(config: C, ctx: GraphRecipeContext): GraphSugarRecipeBuild;
}

/** What a restore extension is given (graphrefly-ts:D178). */
export interface GraphRestoreExtensionContext<C = GraphCheckpointJson | undefined> {
	readonly graph: Graph;
	readonly id: string;
	readonly name?: string;
	readonly deps: readonly Node<unknown>[];
	readonly config: C;
	readonly checkpoint: GraphCheckpointNode;
}

/**
 * TS package extension (graphrefly-ts:D178): rebuilds a collection's nodes from the collection's
 * saved backend (`backendState`), registering them itself. The checkpoint rule leaves a
 * collection's backend to the package.
 */
export interface GraphRestoreExtension<C = GraphCheckpointJson | undefined> {
	readonly ref: string;
	validateConfig?(config: GraphCheckpointJson | undefined, checkpoint: GraphCheckpointNode): C;
	create(ctx: GraphRestoreExtensionContext<C>): Node<unknown>;
}

export type GraphRestoreEntry =
	| GraphRecipeFactory<any>
	| GraphSugarRecipeFactory<any>
	| GraphRestoreExtension<any>
	| GraphRestoreDefinition;

export type GraphRestoreRegistry =
	| ReadonlyMap<string, GraphRestoreEntry>
	| Readonly<Record<string, GraphRestoreEntry>>;

export interface RestoreGraphOptions {
	registry: GraphRestoreRegistry;
	/**
	 * R-node / R-checkpoint@2: the restored graph refuses computed nodes built or replaced without
	 * a recipe. A checkpoint does not hold this requirement, so a host that wants it asks here.
	 */
	requireRecipe?: boolean;
	/**
	 * The timers the restored graph runs on, and each mounted graph the restore builds
	 * (graphrefly-ts:D197); the host's when absent. A checkpoint holds no timers, as a graph's
	 * timers are not JSON, so every graph of the restored tree runs on these same timers: a parent
	 * and a mounted child built on different timers are restored onto one set.
	 */
	timers?: Timers;
}

type TimerConfig = { ms: number; period?: number };
type LogConfig = { maxSize?: number };

function objectConfig(
	config: GraphCheckpointJson | undefined,
	ref: string,
): Record<string, GraphCheckpointJson> {
	if (
		config === undefined ||
		config === null ||
		Array.isArray(config) ||
		typeof config !== "object"
	) {
		throw new Error(`restoreGraph: '${ref}' recipe requires an object config`);
	}
	return config as Record<string, GraphCheckpointJson>;
}

function finiteNumber(value: GraphCheckpointJson | undefined, ref: string, key: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`restoreGraph: '${ref}' config.${key} must be a finite number`);
	}
	return value;
}

export const timerRestoreDescriptor: GraphRecipeFactory<TimerConfig> = {
	ref: "timer",
	validateConfig(config) {
		const raw = objectConfig(config, "timer");
		return raw.period === undefined
			? { ms: finiteNumber(raw.ms, "timer", "ms") }
			: {
					ms: finiteNumber(raw.ms, "timer", "ms"),
					period: finiteNumber(raw.period, "timer", "period"),
				};
	},
	build(config, ctx) {
		// The timer is opened by the setup, which runs at the restored node's first activation.
		const op =
			config.period === undefined ? timer(config.ms) : timer(config.ms, { period: config.period });
		checkOperatorInputs(op, ctx.host.deps);
		return { fn: operatorNodeFn(op, ctx.host), setup: operatorSetup(op, ctx.host) };
	},
};

type RestoredCollection =
	| { kind: "reactiveList"; collection: ReactiveList<unknown>; members: CollectionMembers }
	| {
			kind: "reactiveIndex";
			collection: ReactiveIndex<unknown, unknown>;
			members: CollectionMembers;
	  }
	| { kind: "reactiveLog"; collection: ReactiveLog<unknown>; members: CollectionMembers }
	| RestoredMap;

/** A map's backend, and how to build its first node, which may come after nodes that read it. */
type RestoredMap = {
	kind: "reactiveMap";
	collection: ReactiveMap<unknown, unknown>;
	members: CollectionMembers;
	intent: () => Node<unknown>;
};

/** The node whose turn builds each collection, from its saved backend. */
const FIRST_MEMBER = {
	reactiveList: "delta",
	reactiveIndex: "delta",
	reactiveLog: "delta",
	reactiveMap: "intent",
} as const satisfies Record<RestoredCollection["kind"], string>;

/** How to build each node of a restored collection after its first, by id. */
type CollectionMembers = Map<string, () => Node<unknown>>;

/** Each member waits for its own turn, so one replaced with another recipe is built by that alone. */
function placeInTurn(graph: Graph): { members: CollectionMembers; place: PlaceMember } {
	const members: CollectionMembers = new Map();
	return {
		members,
		place<N>(id: string, build: () => N): () => N {
			let node: N | undefined;
			members.set(id, build as () => Node<unknown>);
			return () => {
				node ??= restoredNode<N>(graph, id);
				return node;
			};
		},
	};
}

// The collections a restore builds are kept by graph: each collection's restored entry
// (`reactiveListOf` and the others) gives its handle (graphrefly-ts:D215).
function restoredCollectionMap(graph: Graph): Map<string, RestoredCollection> {
	return keptCollections(graph) as Map<string, RestoredCollection>;
}

function collectionBaseId(
	id: string,
	suffix: "/intent" | "/apply" | "/snapshotPrep" | "/delta" | "/snapshot" | "/snapshotRequest",
	ref: string,
): string {
	if (!id.endsWith(suffix)) {
		throw new Error(`restoreGraph: '${ref}' node '${id}' must end with '${suffix}'`);
	}
	return id.slice(0, -suffix.length);
}

function noCollectionConfig(config: GraphCheckpointJson | undefined, ref: string): undefined {
	if (config !== undefined) {
		throw new Error(`restoreGraph: '${ref}' descriptor does not accept config`);
	}
	return undefined;
}

function backendArray(
	checkpoint: GraphCheckpointNode,
	ref: string,
): readonly GraphCheckpointJson[] {
	const state = checkpoint.backendState;
	if (!Array.isArray(state)) {
		throw new Error(`restoreGraph: '${ref}' node '${checkpoint.id}' requires array backendState`);
	}
	return state;
}

function primitiveJsonKey(
	value: GraphCheckpointJson,
	path: string,
): string | number | boolean | null {
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	throw new Error(`restoreGraph: ${path} must be a JSON primitive primary key`);
}

function indexRows(
	checkpoint: GraphCheckpointNode,
	ref: string,
): readonly IndexRow<unknown, unknown>[] {
	const rows: IndexRow<unknown, unknown>[] = [];
	const seen = new Set<string>();
	for (const [i, row] of backendArray(checkpoint, ref).entries()) {
		const path = `${checkpoint.id}.backendState[${i}]`;
		if (row === null || Array.isArray(row) || typeof row !== "object") {
			throw new Error(`restoreGraph: ${path} must be an index row object`);
		}
		if (
			!Object.hasOwn(row, "primary") ||
			!Object.hasOwn(row, "secondary") ||
			!Object.hasOwn(row, "value")
		) {
			throw new Error(`restoreGraph: ${path} must contain primary, secondary, and value`);
		}
		const obj = row as Record<string, GraphCheckpointJson>;
		const primary = primitiveJsonKey(obj.primary as GraphCheckpointJson, `${path}.primary`);
		const stablePrimary = JSON.stringify(primary);
		if (seen.has(stablePrimary)) {
			throw new Error(`restoreGraph: ${path}.primary duplicates an earlier index row`);
		}
		seen.add(stablePrimary);
		rows.push({
			primary,
			secondary: obj.secondary,
			value: obj.value,
		});
	}
	return rows;
}

function stableJsonKey(value: GraphCheckpointJson): string {
	return Array.from(strictCanonicalJsonBytes(value)).join(",");
}

function mapEntries(
	checkpoint: GraphCheckpointNode,
	ref: string,
): readonly (readonly [unknown, unknown])[] {
	const entries: Array<readonly [unknown, unknown]> = [];
	const seen = new Set<string>();
	for (const [i, entry] of backendArray(checkpoint, ref).entries()) {
		const path = `${checkpoint.id}.backendState[${i}]`;
		if (!Array.isArray(entry) || entry.length !== 2) {
			throw new Error(`restoreGraph: ${path} must be a [key, value] map entry`);
		}
		const key = entry[0] as GraphCheckpointJson;
		const stableKey = stableJsonKey(key);
		if (seen.has(stableKey)) {
			throw new Error(`restoreGraph: ${path}[0] duplicates an earlier map key`);
		}
		seen.add(stableKey);
		entries.push([key, entry[1]] as const);
	}
	return entries;
}

function restoredList(ctx: GraphRestoreExtensionContext, ref: string): ReactiveList<unknown> {
	const base = collectionBaseId(ctx.id, "/delta", ref);
	if (ctx.deps.length !== 0) {
		throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
	}
	const { members, place } = placeInTurn(ctx.graph);
	const state = backendArray(ctx.checkpoint, ref);
	const collection = createReactiveList(ctx.graph, state, { name: base }, place);
	restoredCollectionMap(ctx.graph).set(base, { kind: "reactiveList", collection, members });
	return collection;
}

function restoredIndex(ctx: GraphRestoreExtensionContext, ref: string): ReactiveIndex<unknown> {
	const base = collectionBaseId(ctx.id, "/delta", ref);
	if (ctx.deps.length !== 0) {
		throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
	}
	const rows = indexRows(ctx.checkpoint, ref);
	const { members, place } = placeInTurn(ctx.graph);
	const collection = restoreReactiveIndexFromBackendState(ctx.graph, rows, { name: base }, place);
	restoredCollectionMap(ctx.graph).set(base, { kind: "reactiveIndex", collection, members });
	return collection;
}

function restoredLog(
	ctx: GraphRestoreExtensionContext<LogConfig>,
	ref: string,
): ReactiveLog<unknown> {
	const base = collectionBaseId(ctx.id, "/delta", ref);
	if (ctx.deps.length !== 0) {
		throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
	}
	const state = backendArray(ctx.checkpoint, ref);
	if (ctx.config.maxSize !== undefined && state.length > ctx.config.maxSize) {
		throw new Error(`restoreGraph: '${ref}' node '${ctx.id}' backendState exceeds config.maxSize`);
	}
	const { members, place } = placeInTurn(ctx.graph);
	const { maxSize } = ctx.config;
	const options = { name: base, ...(maxSize !== undefined ? { maxSize } : {}) };
	const collection = createReactiveLog(ctx.graph, state, options, place);
	restoredCollectionMap(ctx.graph).set(base, { kind: "reactiveLog", collection, members });
	return collection;
}

/** Read the map whose intent `checkpoint` records, building none of its nodes yet. */
function restoredMap(graph: Graph, checkpoint: GraphCheckpointNode): RestoredMap {
	const ref = "reactiveMap.intent";
	const base = collectionBaseId(checkpoint.id, "/intent", ref);
	if (checkpoint.deps.length !== 0) {
		throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
	}
	const entries = mapEntries(checkpoint, ref);
	const { members, place } = placeInTurn(graph);
	const collection = restoreReactiveMapFromBackendState(graph, entries, { name: base }, place);
	const intent = members.get(checkpoint.id) as () => Node<unknown>;
	members.delete(checkpoint.id);
	const map: RestoredMap = { kind: "reactiveMap", collection, members, intent };
	restoredCollectionMap(graph).set(base, map);
	return map;
}

/** Build a collection's member after its first, now that its turn has come. */
function collectionMember(
	ctx: GraphRestoreExtensionContext,
	ref: string,
	kind: RestoredCollection["kind"],
	suffix: "/apply" | "/snapshotPrep" | "/delta" | "/snapshot" | "/snapshotRequest",
): Node<unknown> {
	const base = collectionBaseId(ctx.id, suffix, ref);
	// The lookup builds it, unless it is recorded with another collection's recipe.
	const found = ctx.graph.find(ctx.id);
	const item = restoredCollectionMap(ctx.graph).get(base);
	// A request built before its collection, whose turn is later.
	if (item === undefined && suffix === "/snapshotRequest" && found !== undefined) return found;
	if (item === undefined || item.kind !== kind)
		throw new Error(
			`restoreGraph: '${ref}' node '${ctx.id}' is missing restored '${base}/${FIRST_MEMBER[kind]}'`,
		);
	return found ?? (item.members.get(ctx.id) as () => Node<unknown>)();
}

/**
 * How to build the request `id` before its collection, which a later turn builds; none when the
 * checkpoint has no such collection.
 */
function requestAlone(
	graph: Graph,
	id: string,
	recordOf: (id: string) => GraphCheckpointNode | undefined,
): (() => Node<unknown>) | undefined {
	const base = id.slice(0, id.lastIndexOf("/"));
	const recipe = recordOf(id)?.recipe;
	for (const [collection, first] of Object.entries(FIRST_MEMBER))
		if (
			id === `${base}/snapshotRequest` &&
			recipe?.ref === `${collection}.request` &&
			recordOf(`${base}/${first}`)?.recipe?.ref === `${collection}.${first}`
		)
			return () => snapshotRequest(graph, base, collection, recipe);
	return undefined;
}

function validateLogConfig(config: GraphCheckpointJson | undefined, ref: string): LogConfig {
	if (config === undefined) return {};
	const obj = objectConfig(config, ref);
	if (obj.maxSize === undefined) return {};
	const maxSize = finiteNumber(obj.maxSize, ref, "maxSize");
	if (!Number.isInteger(maxSize) || maxSize < 1) {
		throw new Error(`restoreGraph: '${ref}' config.maxSize must be a positive integer`);
	}
	return { maxSize };
}

export const reactiveListDeltaRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveList.delta",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveList.delta");
	},
	create(ctx) {
		return restoredList(ctx, "reactiveList.delta").delta as Node<unknown>;
	},
};

export const reactiveListRequestRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveList.request",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveList.request");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveList.request", "reactiveList", "/snapshotRequest");
	},
};

export const reactiveListSnapshotRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveList.snapshot",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveList.snapshot");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveList.snapshot", "reactiveList", "/snapshot");
	},
};

export const reactiveIndexDeltaRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveIndex.delta",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveIndex.delta");
	},
	create(ctx) {
		return restoredIndex(ctx, "reactiveIndex.delta").delta as Node<unknown>;
	},
};

export const reactiveIndexRequestRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveIndex.request",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveIndex.request");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveIndex.request", "reactiveIndex", "/snapshotRequest");
	},
};

export const reactiveIndexSnapshotRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveIndex.snapshot",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveIndex.snapshot");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveIndex.snapshot", "reactiveIndex", "/snapshot");
	},
};

export const reactiveLogDeltaRestoreDescriptor: GraphRestoreExtension<LogConfig> = {
	ref: "reactiveLog.delta",
	validateConfig(config) {
		return validateLogConfig(config, "reactiveLog.delta");
	},
	create(ctx) {
		return restoredLog(ctx, "reactiveLog.delta").delta as Node<unknown>;
	},
};

export const reactiveLogRequestRestoreDescriptor: GraphRestoreExtension<LogConfig> = {
	ref: "reactiveLog.request",
	validateConfig(config) {
		return validateLogConfig(config, "reactiveLog.request");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveLog.request", "reactiveLog", "/snapshotRequest");
	},
};

export const reactiveLogSnapshotRestoreDescriptor: GraphRestoreExtension<LogConfig> = {
	ref: "reactiveLog.snapshot",
	validateConfig(config) {
		return validateLogConfig(config, "reactiveLog.snapshot");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveLog.snapshot", "reactiveLog", "/snapshot");
	},
};

export const reactiveMapIntentRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.intent",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.intent");
	},
	create(ctx) {
		const base = collectionBaseId(ctx.id, "/intent", "reactiveMap.intent");
		const read = restoredCollectionMap(ctx.graph).get(base);
		const map = read?.kind === "reactiveMap" ? read : restoredMap(ctx.graph, ctx.checkpoint);
		return map.intent();
	},
};

export const reactiveMapApplyRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.apply",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.apply");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveMap.apply", "reactiveMap", "/apply");
	},
};

export const reactiveMapRequestRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.request",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.request");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveMap.request", "reactiveMap", "/snapshotRequest");
	},
};

export const reactiveMapSnapshotPrepRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.snapshotPrep",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.snapshotPrep");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveMap.snapshotPrep", "reactiveMap", "/snapshotPrep");
	},
};

export const reactiveMapDeltaRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.delta",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.delta");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveMap.delta", "reactiveMap", "/delta");
	},
};

export const reactiveMapSnapshotRestoreDescriptor: GraphRestoreExtension<undefined> = {
	ref: "reactiveMap.snapshot",
	validateConfig(config) {
		return noCollectionConfig(config, "reactiveMap.snapshot");
	},
	create(ctx) {
		return collectionMember(ctx, "reactiveMap.snapshot", "reactiveMap", "/snapshot");
	},
};

export const defaultRestoreRegistry: Readonly<Record<string, GraphRestoreEntry>> = {
	...operatorRestoreRegistry,
	timer: timerRestoreDescriptor,
	"pause.pausable": pausableRestoreDescriptor,
	...restartRecipes(),
	...timeRecipes(),
	"reactiveList.delta": reactiveListDeltaRestoreDescriptor,
	"reactiveList.request": reactiveListRequestRestoreDescriptor,
	"reactiveList.snapshot": reactiveListSnapshotRestoreDescriptor,
	"reactiveIndex.delta": reactiveIndexDeltaRestoreDescriptor,
	"reactiveIndex.request": reactiveIndexRequestRestoreDescriptor,
	"reactiveIndex.snapshot": reactiveIndexSnapshotRestoreDescriptor,
	"reactiveLog.delta": reactiveLogDeltaRestoreDescriptor,
	"reactiveLog.request": reactiveLogRequestRestoreDescriptor,
	"reactiveLog.snapshot": reactiveLogSnapshotRestoreDescriptor,
	"reactiveMap.intent": reactiveMapIntentRestoreDescriptor,
	"reactiveMap.apply": reactiveMapApplyRestoreDescriptor,
	"reactiveMap.request": reactiveMapRequestRestoreDescriptor,
	"reactiveMap.snapshotPrep": reactiveMapSnapshotPrepRestoreDescriptor,
	"reactiveMap.delta": reactiveMapDeltaRestoreDescriptor,
	"reactiveMap.snapshot": reactiveMapSnapshotRestoreDescriptor,
};

type Prepared = {
	checkpoint: GraphCheckpointNode;
	entry: GraphRecipeFactory | GraphRestoreExtension | undefined;
	/** The sugar a recipe's node was built with, rebuilt the same way. */
	sugar?: GraphCheckpointSugar;
	config: GraphCheckpointJson | undefined;
	terminal: true | unknown | undefined;
	received?: RestoredReceived[];
};

type PreparedCheckpoint = {
	checkpoint: GraphCheckpoint;
	nodes: Map<string, Prepared>;
	mounts: Array<{ at: string; prepared: PreparedCheckpoint }>;
};

function registryGet(registry: GraphRestoreRegistry, ref: string): GraphRestoreEntry | undefined {
	return registry instanceof Map
		? registry.get(ref)
		: (registry as Readonly<Record<string, GraphRestoreEntry>>)[ref];
}

function isFactory(entry: GraphRestoreEntry | undefined): entry is GraphRecipeFactory {
	return entry !== undefined && "build" in entry;
}

function isExtension(entry: GraphRestoreEntry | undefined): entry is GraphRestoreExtension {
	return entry !== undefined && "create" in entry;
}

function isDefinition(entry: GraphRestoreEntry | undefined): entry is GraphRestoreDefinition {
	return entry !== undefined && "kind" in entry && entry.kind === "definition";
}

function assertString(value: unknown, label: string): string {
	if (typeof value !== "string") throw new Error(`restoreGraph: ${label} must be a string`);
	return value;
}

function assertArray(value: unknown, label: string): unknown[] {
	if (!Array.isArray(value)) throw new Error(`restoreGraph: ${label} must be an array`);
	return value;
}

function assertRecord(value: unknown, label: string): void {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		throw new Error(`restoreGraph: ${label} must be an object`);
}

function restoredTerminal(
	value: GraphCheckpointTerminal,
	label: string,
): true | unknown | undefined {
	assertRecord(value, `${label} terminal`);
	const keys = Object.keys(value);
	if (keys.length === 1 && value.kind === "none") return undefined;
	if (keys.length === 1 && value.kind === "COMPLETE") return true;
	if (keys.length === 2 && value.kind === "ERROR" && Object.hasOwn(value, "error")) {
		if (isInvalidErrorPayload(value.error))
			throw new Error(`restoreGraph: ${label} ERROR requires a non-SENTINEL, non-boolean payload`);
		return value.error;
	}
	throw new Error(`restoreGraph: ${label} has an invalid terminal`);
}

function entryFor(
	registry: GraphRestoreRegistry,
	ref: string,
	id: string,
): GraphRecipeFactory | GraphRestoreExtension {
	// R-checkpoint@2: a recipe without a reference is a missing recipe; one the registry lacks is
	// named with its reference.
	if (ref === "") throw notRestorable(id, CHECKPOINT_REFUSAL.missingRecipe);
	const entry = registryGet(registry, ref);
	if (!isFactory(entry) && !isExtension(entry))
		throw notRestorable(id, `${CHECKPOINT_REFUSAL.missingRecipe} ${ref}`);
	if (entry.ref !== ref)
		throw new Error(`restoreGraph: registry entry for '${ref}' reports ref '${entry.ref}'`);
	return entry;
}

function prepareNode(given: GraphCheckpointNode, registry: GraphRestoreRegistry): Prepared {
	let node = given;
	const id = node.id;
	if (node.kind !== "state" && node.kind !== "computed")
		throw new Error(`restoreGraph: node '${id}' has an invalid kind`);
	assertString(node.factory, `node '${id}' factory`);
	if (node.name !== undefined) assertString(node.name, `node '${id}' name`);
	if (node.meta !== undefined) assertRecord(node.meta, `node '${id}' meta`);
	assertArray(node.deps, `node '${id}' deps`).forEach((d, i) => {
		assertString(d, `${id}.deps[${i}]`);
	});
	assertArray(node.values, `node '${id}' values`);
	const terminal = restoredTerminal(node.terminal, `node '${id}'`);
	// R-checkpoint@4 (graphrefly:D836): a state is built over no dependency.
	if (node.kind === "state" && node.deps.length !== 0)
		throw notRestorable(id, CHECKPOINT_REFUSAL.unbuiltDependencies);
	if (node.kind === "computed" && node.lifetime === undefined)
		throw notRestorable(id, CHECKPOINT_REFUSAL.missingReceived);
	// Of an ended node only the values and the terminal are read (R-checkpoint@4): it has no lifetime.
	if (node.kind === "computed" && terminal !== undefined) node = { ...node, lifetime: null };
	let receivedInputs: RestoredReceived[] | undefined;
	if (node.lifetime != null) {
		if (typeof node.lifetime !== "object" || Array.isArray(node.lifetime))
			throw notRestorable(id, CHECKPOINT_REFUSAL.missingReceived);
		if (node.kind !== "computed")
			throw new Error(`restoreGraph: state node '${id}' cannot have a lifetime`);
		const lifetimeDeps = node.lifetime.deps ?? node.deps;
		if (node.lifetime.deps !== undefined) {
			assertArray(node.lifetime.deps, `node '${id}' lifetime.deps`).forEach((dep, i) => {
				assertString(dep, `${id}.lifetime.deps[${i}]`);
			});
			// A lifetime may repeat a dependency, as a declared list may (graphrefly:D821).
		}
		if (!Array.isArray(node.lifetime.received))
			throw notRestorable(id, CHECKPOINT_REFUSAL.missingReceived);
		const received = node.lifetime.received;
		if (received.length !== lifetimeDeps.length)
			throw notRestorable(id, CHECKPOINT_REFUSAL.missingReceived);
		receivedInputs = received.map((r, i) => {
			if (
				r == null ||
				typeof r !== "object" ||
				!Array.isArray(r.values) ||
				r.terminal === undefined ||
				(Object.hasOwn(r, "replaced") && r.replaced !== true)
			)
				throw notRestorable(id, CHECKPOINT_REFUSAL.missingReceived);
			return {
				values: r.values,
				terminal: restoredTerminal(r.terminal, `${id}.lifetime.received[${i}]`),
				...(r.replaced === true ? { replaced: true as const } : {}),
			};
		});
	}
	if (node.kind === "computed") {
		assertRecord(node.policies, `computed node '${id}' policies`);
		const policies = node.policies as GraphCheckpointPolicies;
		if (typeof policies.quiet !== "boolean")
			throw new Error(`restoreGraph: node '${id}' policies.quiet must be a boolean`);
		for (const key of ["complete", "error", "invalidate"] as const)
			if (policies[key] !== "auto" && policies[key] !== "manual")
				throw new Error(`restoreGraph: node '${id}' policies.${key} must be auto or manual`);
	}
	if (node.recipe === undefined) {
		// R-checkpoint@1: a local-only node fails at restore, not at capture.
		if (node.kind === "computed") throw notRestorable(id, CHECKPOINT_REFUSAL.localOnly);
		return { checkpoint: node, entry: undefined, config: undefined, terminal };
	}
	assertRecord(node.recipe, `node '${id}' recipe`);
	if (typeof node.recipe.ref !== "string" || node.recipe.ref === "")
		throw notRestorable(id, CHECKPOINT_REFUSAL.missingRecipe);
	const ref = node.recipe.ref;
	const sugar = node.recipe.sugar;
	if (sugar !== undefined && (!isCheckpointSugar(sugar) || node.kind !== "computed"))
		throw new Error(
			`restoreGraph: node '${id}' recipe.sugar must name derived, effect or producer`,
		);
	const entry = entryFor(registry, ref, id);
	if (node.kind === "state" && !isExtension(entry))
		throw new Error(`restoreGraph: state node '${id}' recipe '${ref}' is not a restore extension`);
	if (sugar !== undefined && !isFactory(entry))
		throw notRestorable(id, `its ${sugar} recipe '${ref}' is not a recipe factory`);
	return {
		checkpoint: node,
		entry,
		config: node.recipe.config,
		terminal,
		...(receivedInputs === undefined ? {} : { received: receivedInputs }),
		...(sugar === undefined ? {} : { sugar }),
	};
}

function validateCheckpointNodeJson(
	checkpoint: GraphCheckpoint,
	seen = new WeakSet<object>(),
): void {
	if (checkpoint == null || typeof checkpoint !== "object" || seen.has(checkpoint)) return;
	seen.add(checkpoint);
	// Classify known node fields before the package-wide JSON shape check, so a caller-provided
	// checkpoint gets the same refusal cause as capture.
	for (const node of Array.isArray(checkpoint.nodes) ? checkpoint.nodes : []) {
		if (node == null || typeof node.id !== "string") continue;
		const id = node.id;
		assertLocalName(id);
		if (typeof node.name === "string") assertLocalName(node.name);
		if (node.values !== undefined) checkpointJsonOf(id, CHECKPOINT_REFUSAL.values, node.values);
		if (node.recipe?.config !== undefined)
			checkpointJsonOf(id, CHECKPOINT_REFUSAL.recipeConfig, node.recipe.config);
		if (node.terminal?.kind === "ERROR")
			checkpointJsonOf(id, CHECKPOINT_REFUSAL.errorPayload, node.terminal.error);
		if (node.lifetime?.state !== undefined)
			checkpointJsonOf(id, CHECKPOINT_REFUSAL.privateState, node.lifetime.state);
		for (const received of Array.isArray(node.lifetime?.received) ? node.lifetime.received : []) {
			if (received?.values !== undefined)
				checkpointJsonOf(id, CHECKPOINT_REFUSAL.receivedValues, received.values);
			if (received?.terminal?.kind === "ERROR")
				checkpointJsonOf(id, CHECKPOINT_REFUSAL.errorPayload, received.terminal.error);
		}
	}
	for (const mount of Array.isArray(checkpoint.mounts) ? checkpoint.mounts : []) {
		if (typeof mount?.at === "string") assertLocalName(mount.at);
		if (mount?.checkpoint) validateCheckpointNodeJson(mount.checkpoint, seen);
	}
}

/**
 * Visit each id after what it depends on, otherwise in the order given. On an explicit stack, so
 * the call stack does not bound a chain's length.
 */
function dependenciesFirst(
	ids: Iterable<string>,
	dependencies: (id: string) => readonly string[],
	visit: (id: string) => void,
): void {
	const visited = new Set<string>();
	const visiting = new Set<string>();
	const stack: { id: string; rest: Iterator<string> }[] = [];
	const open = (id: string): void => {
		if (visiting.has(id)) throw notRestorable(id, "dependency cycle");
		if (visited.has(id)) return;
		visiting.add(id);
		stack.push({ id, rest: dependencies(id)[Symbol.iterator]() });
	};
	for (const root of ids) {
		open(root);
		for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
			const next = top.rest.next();
			if (!next.done) {
				open(next.value);
				continue;
			}
			visit(top.id);
			stack.pop();
			visiting.delete(top.id);
			visited.add(top.id);
		}
	}
}

function prepareCheckpoint(
	checkpoint: GraphCheckpoint,
	registry: GraphRestoreRegistry,
	path = "checkpoint",
	mountAt?: string,
): PreparedCheckpoint {
	// R-checkpoint: a checkpoint lacking what the rule saves, such as one written to an earlier
	// format, is refused rather than completed.
	if (checkpoint?.format !== GRAPH_CHECKPOINT_FORMAT)
		throw new Error(
			`restoreGraph: ${path} is not a ${GRAPH_CHECKPOINT_FORMAT} checkpoint (an earlier format lacks what R-checkpoint saves)`,
		);
	if (checkpoint.name !== undefined) assertString(checkpoint.name, `${path}.name`);
	const nodes = new Map<string, Prepared>();
	for (const node of assertArray(checkpoint.nodes, `${path}.nodes`) as GraphCheckpointNode[]) {
		assertRecord(node, `${path}.nodes[]`);
		const id = assertString(node.id, `${path}.nodes[].id`);
		assertLocalName(id);
		if (node.name !== undefined) assertString(node.name, `node '${id}' name`);
		assertLocalName(node.name);
		if (nodes.has(id)) throw new Error(`restoreGraph: duplicate node id '${id}'`);
		if (mountAt !== undefined && id.startsWith(`${mountAt}::`))
			throw new Error(
				`restoreGraph: mounted checkpoint at '${mountAt}' must use child-local node id '${id.slice(`${mountAt}::`.length)}', not '${id}'`,
			);
		nodes.set(
			id,
			restoringNode(id, () => prepareNode(node, registry)),
		);
	}
	for (const { checkpoint: node } of nodes.values()) {
		for (const dep of [...node.deps, ...(node.lifetime?.deps ?? [])])
			if (!nodes.has(dep)) throw notRestorable(node.id, `missing dep '${dep}'`);
	}
	const dependencies = (id: string): string[] => {
		const { deps, lifetime } = (nodes.get(id) as Prepared).checkpoint;
		return [...deps, ...(lifetime?.deps ?? [])];
	};
	dependenciesFirst(nodes.keys(), dependencies, () => {});
	if (checkpoint.mounts !== undefined) assertArray(checkpoint.mounts, `${path}.mounts`);
	const mountPaths = new Set<string>();
	const mounts: PreparedCheckpoint["mounts"] = [];
	for (const mount of checkpoint.mounts ?? []) {
		assertRecord(mount, `${path}.mounts[]`);
		const at = assertString(mount.at, `${path}.mounts[].at`);
		assertLocalName(at);
		if (at.length === 0) throw new Error("restoreGraph: mount path must not be empty");
		if (mountPaths.has(at)) throw new Error(`restoreGraph: duplicate mount path '${at}'`);
		mountPaths.add(at);
		mounts.push({
			at,
			prepared: prepareCheckpoint(mount.checkpoint, registry, `${path}.mounts.${at}`, at),
		});
	}
	return { checkpoint, nodes, mounts };
}

/** Node-specific refusals have one envelope; malformed whole checkpoints remain package errors. */
function restoringNode<T>(id: string, run: () => T): T {
	try {
		return run();
	} catch (cause) {
		// R-checkpoint@4 (graphrefly:D836): an operator restored over inputs it does not take gives
		// the shared reason, not its builder's words.
		if (cause instanceof OperatorInputsError)
			throw notRestorable(id, CHECKPOINT_REFUSAL.unbuiltDependencies, cause);
		const message = cause instanceof Error ? cause.message : String(cause);
		if (message.startsWith("not restorable: ")) throw cause;
		throw notRestorable(id, message.replace(/^restoreGraph: /, ""), cause);
	}
}

/** One runtime adapter for ordinary, sugar and nested recipe factory results. */
function buildRecipe(
	entry: GraphRecipeFactory,
	config: unknown,
	ctx: GraphRecipeContext,
): GraphRecipeBuild {
	const result = entry.build(config as GraphCheckpointJson | undefined, ctx);
	if (result === null || typeof result !== "object" || typeof result.fn !== "function")
		throw notRestorable(ctx.id, `its recipe '${entry.ref}' gives no callback function`);
	if (result.setup !== undefined && typeof result.setup !== "function")
		throw notRestorable(ctx.id, `its recipe '${entry.ref}' gives an invalid setup`);
	return result;
}

function recipeContext(
	registry: GraphRestoreRegistry,
	out: Graph,
	id: string,
	deps: readonly Node<unknown>[] = [],
): GraphRecipeContext {
	const ctx: GraphRecipeContext = {
		graph: out,
		id,
		host: hostOfGraph(out, deps, id),
		make(recipe) {
			const entry = registryGet(registry, recipe.ref);
			if (!isFactory(entry))
				throw notRestorable(id, `${CHECKPOINT_REFUSAL.missingRecipe} ${recipe.ref}`);
			const config = entry.validateConfig ? entry.validateConfig(recipe.config) : recipe.config;
			return buildRecipe(entry, config, ctx);
		},
		definition<F extends DefinedFn>(ref: string) {
			const entry = registryGet(registry, ref);
			if (!isDefinition(entry))
				throw notRestorable(id, `${CHECKPOINT_REFUSAL.missingRecipe} ${ref}`);
			return entry as unknown as GraphRestoreDefinition<F>;
		},
	};
	return ctx;
}

function policyOptions(
	p: GraphCheckpointPolicies,
): Pick<NodeOptions<unknown>, "complete" | "error" | "invalidate" | "quiet"> {
	return {
		complete: p.complete,
		error: p.error,
		invalidate: p.invalidate,
		quiet: p.quiet,
	};
}

/**
 * R-checkpoint: each saved node's construction seed: its values, terminal, private state and
 * lifetime dependencies, and for an open computed node with a lifetime a note of what it had
 * received, which its first run compares.
 */
function restoreSeedsOf(
	prepared: PreparedCheckpoint,
): Map<string, { seed: NodeSeed; firstRun: boolean }> {
	const seeds = new Map<string, { seed: NodeSeed; firstRun: boolean }>();
	for (const [id, item] of prepared.nodes) {
		const node = item.checkpoint;
		const lifetime = node.lifetime;
		// An ended node never runs again, so it gets no note (R-checkpoint@1).
		const received: RestoredReceived[] | undefined =
			item.terminal !== undefined ? undefined : item.received;
		seeds.set(id, {
			seed: {
				values: node.values,
				terminal: item.terminal,
				privateState: lifetime?.state === undefined ? SENTINEL : lifetime.state,
				// A ctx.rewire's lifetime dependencies; the declared ones come back when it closes.
				...(lifetime?.deps === undefined ? {} : { deps: [...lifetime.deps] }),
				...(received === undefined ? {} : { note: restoredNote(received) }),
			},
			firstRun: received !== undefined,
		});
	}
	return seeds;
}

/** What a restore gives every graph it builds, the mounted ones included. */
interface ConstructOptions {
	readonly requireRecipe: boolean;
	readonly timers: Timers;
}

function constructPrepared(
	prepared: PreparedCheckpoint,
	registry: GraphRestoreRegistry,
	given: ConstructOptions,
): Graph {
	const out = graph({ name: prepared.checkpoint.name, ...given });
	try {
		const built = new Map<string, Node<unknown>>();
		// R-checkpoint: each node is built after its declared dependencies, otherwise in checkpoint
		// order; no recipe function runs.
		const buildNode = (id: string): void =>
			restoringNode(id, () => {
				const item = prepared.nodes.get(id) as Prepared;
				const node = item.checkpoint;
				const deps = node.deps.map((dep) => built.get(dep) as Node<unknown>);
				const config = item.entry?.validateConfig
					? isExtension(item.entry)
						? item.entry.validateConfig!(item.config, node)
						: item.entry.validateConfig(item.config)
					: item.config;
				const common = {
					name: node.name,
					meta: node.meta,
					...(node.recipe === undefined ? {} : { recipe: node.recipe }),
				};
				let made: Node<unknown>;
				if (item.entry === undefined) {
					made = restoreStateNodeInGraph(out, id, common) as Node<unknown>;
				} else if (isExtension(item.entry)) {
					made = item.entry.create({
						graph: out,
						id,
						name: node.name,
						deps,
						config,
						checkpoint: node,
					});
					if (out.find(id) !== made)
						throw new Error(
							`restoreGraph: restore extension '${item.entry.ref}' did not register node '${id}'`,
						);
				} else if (item.sugar !== undefined) {
					// R-checkpoint@4 (graphrefly:D836): a derived is refused over dependencies building it
					// would not give it (O-derived@2), with the shared reason; a producer is built over none.
					if (
						(item.sugar === "derived" &&
							(deps.length === 0 || new Set(deps).size !== deps.length)) ||
						(item.sugar === "producer" && deps.length !== 0)
					)
						throw notRestorable(id, CHECKPOINT_REFUSAL.unbuiltDependencies);
					// R-checkpoint: a sugar node gets only its value-level callback from the registry and
					// is built with the same sugar and gate; a setup from the registry is refused.
					const build = buildRecipe(item.entry, config, recipeContext(registry, out, id, deps)) as
						| GraphRecipeBuild
						| GraphSugarRecipeBuild;
					// A producer's setup reopens its work at its first activation (R-checkpoint).
					if (build.setup !== undefined && item.sugar !== "producer")
						throw notRestorable(
							id,
							`its ${item.sugar} recipe '${item.entry.ref}' gives a setup; a ${item.sugar} takes none`,
						);
					if (build.setup !== undefined && typeof build.setup !== "function")
						throw notRestorable(id, `its recipe '${item.entry.ref}' gives an invalid setup`);

					const parts = sugarNodeParts(item.sugar, build.fn);
					const setup = item.sugar === "producer" ? build.setup : parts.setup;
					made = restoreNodeInGraph(out, id, node.factory, deps, parts.fn, {
						...common,
						...policyOptions(node.policies as GraphCheckpointPolicies),
						...(setup === undefined ? {} : { setup }),
					});
				} else {
					const build = buildRecipe(item.entry, config, recipeContext(registry, out, id, deps));
					// R-checkpoint@4 (graphrefly:D836): an operator that rewires to slots of its own says
					// which lifetimes it could have had, whatever registry entry gave its function.
					if (
						node.lifetime != null &&
						!admitsLifetime(build.fn, {
							id,
							declared: node.deps,
							deps: node.lifetime.deps ?? node.deps,
							state: node.lifetime.state,
							computed: (dep) => prepared.nodes.get(dep)?.checkpoint.kind === "computed",
						})
					)
						throw notRestorable(id, CHECKPOINT_REFUSAL.unbuiltDependencies);
					made = restoreNodeInGraph(out, id, node.factory, deps, build.fn, {
						...common,
						...policyOptions(node.policies as GraphCheckpointPolicies),
						...(build.setup === undefined ? {} : { setup: build.setup }),
					});
				}
				// R-checkpoint@4 (graphrefly:D836): built over dependencies other than the saved ones.
				if (made.deps.length !== deps.length || made.deps.some((dep, i) => dep !== deps[i]))
					throw notRestorable(id, CHECKPOINT_REFUSAL.unbuiltDependencies);
				built.set(id, made);
			});
		// A map's nodes may come before its intent; a host's own intent recipe is not read early.
		const collectionOf = (id: string): RestoredCollection | undefined => {
			const base = id.slice(0, id.lastIndexOf("/"));
			const collection = restoredCollectionMap(out).get(base);
			const intent = prepared.nodes.get(`${base}/intent`);
			if (collection !== undefined || intent?.entry !== reactiveMapIntentRestoreDescriptor)
				return collection;
			return restoringNode(intent.checkpoint.id, () => restoredMap(out, intent.checkpoint));
		};
		const declared = (id: string) => (prepared.nodes.get(id) as Prepared).checkpoint.deps;
		// A host's recipe may look a collection's node up: built then, over its built dependencies,
		// unless the checkpoint records it with another recipe, which then builds it.
		const member = (id: string): Node<unknown> | undefined => {
			const record = (of: string) => prepared.nodes.get(of)?.checkpoint;
			const node = record(id);
			if (node === undefined) return undefined;
			if (!isNonAuthoritativeCollectionHelper(node.meta, node.recipe)) return undefined;
			const build = collectionOf(id)?.members.get(id) ?? requestAlone(out, id, record);
			if (build === undefined) return undefined;
			return node.deps.every((dep) => out.find(dep) !== undefined) ? build() : undefined;
		};
		// R-checkpoint: every node gets its seed at construction (graphrefly-ts:D194).
		const unseeded = buildWithRestoreSeeds(out, restoreSeedsOf(prepared), member, () => {
			dependenciesFirst(prepared.nodes.keys(), declared, buildNode);
		});
		if (unseeded.length > 0)
			throw notRestorable(unseeded[0] as string, "its restore did not build it under its id");

		for (const mount of prepared.mounts) {
			topology.mount(out, constructPrepared(mount.prepared, registry, given), mount.at);
		}
	} catch (error) {
		forgetRestoredCollections(out);
		throw error;
	}
	// graphrefly-ts:D215: each module's restored entry finds its instance among these ids.
	markRestoredGraph(out, prepared.nodes.keys());
	return out;
}

/**
 * Restore a new graph from a checkpoint and a registry of recipes (R-checkpoint).
 *
 * The graph has no subscribers, a module's own hold included. Each module that holds nodes from
 * construction gives them back through its entry, `<module>Of(graph, name)` (`cqrsOf`,
 * `processBundleOf`, `reactiveMapOf` and the others, graphrefly-ts:D215), which takes that hold
 * and gives the module's handle (on a graph restoreGraph did not build, an entry is refused, and
 * so is a call made while the first call for the same instance is still taking the hold,
 * graphrefly-ts:D218 (1)); a module inside a mounted graph has none yet, since no public API gives
 * the restored mounted graph. Write through the handle after the entry: a write that bypasses it (a write to the
 * module's input found with `find`) before the hold is not refused, but until a restored node's
 * first activation it receives no waves, so its first run takes only the last such write, and
 * what it sends in that run reaches only the nodes already active: a node activating with it sees
 * only its last value.
 *
 * @param checkpoint - A `graphrefly-ts/checkpoint@2` checkpoint; an earlier format is refused.
 * @param options - The registry of recipe factories, restore extensions and named definitions,
 *   whether the restored graph requires a recipe on every computed node, and the timers it and
 *   each mounted graph run on (the host's by default).
 * @returns A new graph with no subscribers; no recipe function has run.
 * @example
 * ```ts
 * import { defaultRestoreRegistry, graph, restoreGraph } from "@graphrefly/ts/graph";
 *
 * const original = graph();
 * const restored = restoreGraph(original.checkpoint(), { registry: defaultRestoreRegistry });
 * ```
 * @category graph
 */
export function restoreGraph(checkpoint: GraphCheckpoint, options: RestoreGraphOptions): Graph {
	if (options == null || options.registry === undefined) {
		throw new Error("restoreGraph: registry is required");
	}
	if (
		!(options.registry instanceof Map) &&
		(typeof options.registry !== "object" || options.registry === null)
	) {
		throw new Error("restoreGraph: registry must be a Map or object");
	}
	for (const key of Object.keys(options)) {
		if (key !== "registry" && key !== "requireRecipe" && key !== "timers") {
			throw new Error(`restoreGraph: unknown option '${key}'`);
		}
	}
	const timers = checkedTimers(options.timers, "restoreGraph");
	validateCheckpointNodeJson(checkpoint);
	// JSON admission owns one detached input tree before any registry callback sees its data.
	const detached = toCheckpointJson(checkpoint) as unknown as GraphCheckpoint;
	const prepared = prepareCheckpoint(detached, options.registry);
	if (options.requireRecipe !== undefined && typeof options.requireRecipe !== "boolean")
		throw new Error("restoreGraph: requireRecipe must be a boolean");
	return constructPrepared(prepared, options.registry, {
		requireRecipe: options.requireRecipe === true,
		timers,
	});
}
