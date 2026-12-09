/**
 * Graph checkpoint data shape (R-checkpoint@1, graphrefly:D802; TS layout graphrefly-ts:D178).
 *
 * A checkpoint is strict JSON, taken only at a wave boundary. It saves the topology in creation
 * order, each computed node's recipe and policies, and each node's last-array values, terminal,
 * private state and what it received from each dependency. It holds no revision or version
 * evidence. No storage I/O.
 */

import { type StrictJsonValue, strictJsonCodec } from "../json/codec.js";
import { kOf } from "../node/kernel.js";
import type { Node } from "../node/node.js";
import { nodeBackendContributor, setNodeBackendContributor } from "../node/runtime-accessors.js";

/**
 * graphrefly-ts:D194 (5): the second format saves which dependencies were replaced and not yet
 * told (R-checkpoint@3); a checkpoint of the first is refused at restore.
 */
export const GRAPH_CHECKPOINT_FORMAT = "graphrefly-ts/checkpoint@2" as const;

export type GraphCheckpointFormat = typeof GRAPH_CHECKPOINT_FORMAT;

export type GraphCheckpointJson = StrictJsonValue;

export type GraphCheckpointTerminal =
	| { kind: "none" }
	| { kind: "COMPLETE" }
	| { kind: "ERROR"; error: GraphCheckpointJson };

/** The value-level sugar a recipe's node was built with, rebuilt the same way at restore. */
export type GraphCheckpointSugar = "derived" | "effect" | "producer";

/** R-node / R-checkpoint: a registered factory reference and its JSON configuration. */
export interface GraphCheckpointRecipe {
	ref: string;
	config?: GraphCheckpointJson;
	/**
	 * TS layout (graphrefly-ts:D178): set when the node was built with `g.derived`, `g.effect` or
	 * `g.producer`. Restore then takes only the value-level callback from the registry and builds
	 * the node with the same sugar and gate.
	 */
	sugar?: GraphCheckpointSugar;
}

/** The policies a computed node is restored with (R-checkpoint). */
export interface GraphCheckpointPolicies {
	complete: "auto" | "manual";
	error: "auto" | "manual";
	invalidate: "auto" | "manual";
	quiet: boolean;
}

/** What a node received from one dependency: that dependency's last-array values and terminal. */
export interface GraphCheckpointReceived {
	values: GraphCheckpointJson[];
	terminal: GraphCheckpointTerminal;
	/**
	 * R-checkpoint@3: the dependency was replaced while the node stayed active and the node's
	 * function has not been told yet; the restored node's first run is told.
	 */
	replaced?: true;
}

/** A computed node's lifetime at capture: its private state and what it received. */
export interface GraphCheckpointLifetime {
	/** Private state; absent when the lifetime has none. */
	state?: GraphCheckpointJson;
	/** One record per dependency of the lifetime, in dependency order. */
	received: GraphCheckpointReceived[];
	/** The lifetime's dependencies, when a ctx.rewire changed them from the declared ones. */
	deps?: string[];
}

export interface GraphCheckpointNode {
	id: string;
	name?: string;
	/** The factory name describe shows. */
	factory: string;
	kind: "state" | "computed";
	/** Declared dependencies. */
	deps: string[];
	/** Computed nodes: the current instance's recipe; absent makes the node local-only. */
	recipe?: GraphCheckpointRecipe;
	/** Computed nodes: the policies. */
	policies?: GraphCheckpointPolicies;
	/** The values of the node's last array. */
	values: GraphCheckpointJson[];
	terminal: GraphCheckpointTerminal;
	/** Required for computed nodes: null without a lifetime, otherwise its saved records. */
	lifetime?: GraphCheckpointLifetime | null;
	/** TS package extension: a collection's backend, rebuilt by its restore extension. */
	backendState?: GraphCheckpointJson;
	meta?: { [key: string]: GraphCheckpointJson };
}

export interface GraphCheckpointMount {
	at: string;
	checkpoint: GraphCheckpoint;
}

export interface GraphCheckpoint {
	format: GraphCheckpointFormat;
	name?: string;
	nodes: GraphCheckpointNode[];
	mounts?: GraphCheckpointMount[];
}

export function toCheckpointJson(value: unknown, path = "$"): GraphCheckpointJson {
	try {
		return strictJsonCodec.decode(strictJsonCodec.encode(value)) as GraphCheckpointJson;
	} catch (cause) {
		throw new TypeError(`checkpoint: value at ${path} is not strict JSON compatible`, {
			cause,
		});
	}
}

/**
 * R-checkpoint@1: the one form of a node-level refusal, the same in every package:
 * `not restorable: <node id>: <reason>`.
 */
export function notRestorable(id: string, reason: string, cause?: unknown): Error {
	const message = `not restorable: ${id}: ${reason}`;
	return cause === undefined ? new Error(message) : new Error(message, { cause });
}

/** The reasons a capture refuses a node (R-checkpoint@1: refused at capture, not at restore). */
export const CHECKPOINT_REFUSAL = {
	privateState: "its private state is not JSON",
	recipeConfig: "its recipe config is not JSON",
	values: "its retained values are not JSON",
	receivedValues: "its received values are not JSON",
	errorPayload: "its ERROR payload is not JSON",
	/** TS package extension: describe metadata saved beside the node. */
	meta: "its meta is not JSON",
	/** R-checkpoint@2: a computed node whose instance carries no recipe, refused at capture. */
	localOnly: "local-only, built or replaced without a recipe",
	/**
	 * graphrefly-ts:D216 (2), the same words as graphrefly-rs:D25 (4): a built-in factory whose
	 * work lives outside the graph refuses its node, when it has no recipe, with its own reason.
	 */
	liveConnection: "a live connection is not restored",
	runningWorker: "a running worker is not restored",
	watchState: "its watch state is held outside the graph",
	missingRecipe: "missing recipe",
	missingReceived: "missing received records",
	/**
	 * R-checkpoint@4 (graphrefly:D836): a restore refuses a node over dependencies building it
	 * would not give it with this one reason, the same in every package.
	 */
	unbuiltDependencies: "its dependencies are not those building it would give",
} as const;

/**
 * @internal An operator built over inputs it does not take (O-common@2). Building it says so in
 * the operator's own words; a restore gives the shared reason instead (graphrefly:D836).
 */
export class OperatorInputsError extends Error {}

/** The reason a built-in factory gave its node, and the function the node was built with. */
const factoryRefusals = new WeakMap<
	Node<unknown>,
	{ readonly reason: string; readonly fn: unknown }
>();

/**
 * @internal graphrefly-ts:D216 (2): mark `node`, built by a factory whose work lives outside the
 * graph, so a capture refuses it with `reason` rather than as local-only. A recipe the caller
 * gives the node sets the mark aside; a replace with a different function takes it away.
 */
export function markNotRestorable(node: Node<unknown>, reason: string): void {
	factoryRefusals.set(node, { reason, fn: kOf(node).fn });
}

/** @internal Whether a factory's mark is on `node`. */
export function isMarkedNotRestorable(node: Node<unknown>): boolean {
	return factoryRefusals.has(node);
}

/**
 * @internal Called once a replace of `node` has taken its place in request order. The node's own
 * function keeps the mark (graphrefly-ts:D216 (2)); another function takes it away for good, so
 * the factory's function given back later does not bring the reason back (graphrefly-ts:D218
 * (2)). A replace that was refused or discarded left the function, and so the mark. `unwrap`
 * gives the function a profiled graph wrapped, so this holds alike whether a factory marked the
 * node before the graph wrapped its function or after.
 */
export function afterReplaceNotRestorable(
	node: Node<unknown>,
	unwrap: (fn: unknown) => unknown,
): void {
	const marked = factoryRefusals.get(node);
	if (marked !== undefined && unwrap(marked.fn) !== unwrap(kOf(node).fn))
		factoryRefusals.delete(node);
}

/** @internal The reason a capture refuses `node` with when it has no recipe. */
export function localOnlyReason(node: Node<unknown>): string {
	return factoryRefusals.get(node)?.reason ?? CHECKPOINT_REFUSAL.localOnly;
}

/** Convert a value a capture saves for node `id`, refusing it for `reason` when it is not JSON. */
export function checkpointJsonOf(id: string, reason: string, value: unknown): GraphCheckpointJson {
	try {
		return strictJsonCodec.decode(strictJsonCodec.encode(value)) as GraphCheckpointJson;
	} catch (cause) {
		throw notRestorable(id, reason, cause);
	}
}

/** A node's terminal as a checkpoint saves it; a non-JSON ERROR payload refuses node `id`. */
export function checkpointTerminal(value: unknown, id: string): GraphCheckpointTerminal {
	if (value === undefined) return { kind: "none" };
	if (value === true) return { kind: "COMPLETE" };
	return { kind: "ERROR", error: checkpointJsonOf(id, CHECKPOINT_REFUSAL.errorPayload, value) };
}

type BackendStateContributor = () => unknown;

/** @internal TS extension (graphrefly-ts:D178): a collection's backend contributor. */
export function registerBackendStateContributor(
	node: Node<unknown>,
	contributor: BackendStateContributor,
): void {
	setNodeBackendContributor(node, contributor);
}

/**
 * @internal D160: capture a node's collection backend state when it has a contributor. The
 * backend is what the collection retains, so a non-JSON one refuses node `id` for its values.
 */
export function checkpointBackendStateOfNode(
	node: Node<unknown>,
	id: string,
): GraphCheckpointJson | undefined {
	const contributor = nodeBackendContributor(node);
	if (contributor === undefined) return undefined;
	return checkpointJsonOf(id, CHECKPOINT_REFUSAL.values, contributor());
}
