/**
 * Recipe factories for the built-in operators, combinators and sources (R-checkpoint@1,
 * graphrefly:D802; TS layout graphrefly-ts:D178).
 *
 * Each operator below sets `recipe: { ref, config }` on the node it builds, where `config` holds
 * only the operator's JSON parameters; the factory registered here under the same `ref` rebuilds
 * the identical function and setup from that configuration. An operator whose parameter is a
 * function or a host object (a predicate, a reducer, an abort signal) carries no recipe and stays
 * local-only. No storage I/O.
 */

import { graphIdOf } from "../node/kernel.js";
import type { OperatorHost } from "../node/node.js";
import { type AsyncJob, latestAsync } from "./async.js";
import { CHECKPOINT_REFUSAL, type GraphCheckpointJson } from "./checkpoint.js";
import {
	buffer,
	bufferCount,
	concatOf,
	race,
	sample,
	takeUntil,
	withLatestFrom,
	zip,
} from "./combinators.js";
import { pause, valve } from "./gate.js";
import { adoptOwnedId } from "./graph.js";
import {
	concatMap,
	exhaustMap,
	INNER_REF,
	mergeMap,
	type Project,
	relay,
	slotOwnerId,
	switchMap,
} from "./higher-order.js";
import {
	checkOperatorInputs,
	distinctUntilChanged,
	filter,
	first,
	last,
	map,
	merge,
	type Operator,
	operatorNodeFn,
	operatorSetup,
	pairwise,
	reduce,
	scan,
	skip,
	take,
	takeWhile,
	tap,
} from "./operators.js";
import { catchError, type ErrorHandler } from "./recover.js";
import type {
	GraphRecipeBuild,
	GraphRecipeContext,
	GraphRecipeFactory,
	GraphRestoreEntry,
} from "./restore.js";
import { empty, fromTimer, interval, never, of } from "./sources.js";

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

/**
 * The function and setup an operator gives its node, after the input checks building it makes
 * (O-common@2: arity and distinct inputs), on the node's declared dependencies.
 */
export function built(
	op: Operator<never, unknown> | Operator<unknown, unknown>,
	host: OperatorHost,
	checkInputs = true,
): GraphRecipeBuild {
	if (checkInputs) checkOperatorInputs(op as Operator<unknown, unknown>, host.deps);
	const setup = operatorSetup(op, host);
	return setup === undefined
		? { fn: operatorNodeFn(op, host) }
		: { fn: operatorNodeFn(op, host), setup };
}

/** A recipe whose operator takes no parameters: it accepts no configuration. */
function noConfig(ref: string, make: () => Operator<never, unknown> | Operator<unknown, unknown>) {
	const factory: GraphRecipeFactory<undefined> = {
		ref,
		validateConfig(config) {
			if (config !== undefined) {
				throw new Error(`restoreGraph: '${ref}' recipe does not accept config`);
			}
			return undefined;
		},
		build(_config, ctx) {
			return built(make(), ctx.host);
		},
	};
	return factory;
}

/** A recipe whose operator takes one number, saved as `config[key]`. */
function numberConfig(
	ref: string,
	key: string,
	make: (n: number) => Operator<never, unknown> | Operator<unknown, unknown>,
) {
	const factory: GraphRecipeFactory<{ n: number }> = {
		ref,
		validateConfig(config) {
			return { n: finiteNumber(objectConfig(config, ref)[key], ref, key) };
		},
		build(config, ctx) {
			return built(make(config.n), ctx.host);
		},
	};
	return factory;
}

/** A definition's ref saved under `config[key]`: a string, or null where the callback is optional. */
function callbackRef(
	config: GraphCheckpointJson | undefined,
	ref: string,
	key: string,
	optional: boolean,
): string | null {
	const value = objectConfig(config, ref)[key];
	if (typeof value === "string") return value;
	if (optional && value === null) return null;
	throw new Error(
		optional
			? `restoreGraph: '${ref}' config.${key} names a definition, or is null for none`
			: `restoreGraph: '${ref}' config.${key} must be a string definition ref`,
	);
}

/**
 * A recipe whose operator takes one callback, saved as its definition's ref under `config[key]`
 * (O-common@2); the restoring registry gives the definition by that ref.
 */
function callbackConfig(
	ref: string,
	key: string,
	make: (
		fn: (...args: never[]) => unknown,
		config: Record<string, GraphCheckpointJson>,
	) => Operator<never, unknown> | Operator<unknown, unknown>,
) {
	const factory: GraphRecipeFactory<Record<string, GraphCheckpointJson>> = {
		ref,
		validateConfig(config) {
			callbackRef(config, ref, key, false);
			return objectConfig(config, ref);
		},
		build(config, ctx: GraphRecipeContext) {
			return built(make(ctx.definition(config[key] as string).fn, config), ctx.host);
		},
	};
	return factory;
}

/** A recipe whose operator takes an optional callback: `config[key]` is its ref or null. */
function optionalCallbackConfig(
	ref: string,
	key: string,
	make: (
		fn: ((...args: never[]) => unknown) | undefined,
	) => Operator<never, unknown> | Operator<unknown, unknown>,
) {
	const factory: GraphRecipeFactory<{ cb: string | null }> = {
		ref,
		validateConfig(config) {
			return { cb: callbackRef(config, ref, key, true) };
		},
		build(config, ctx) {
			return built(make(config.cb === null ? undefined : ctx.definition(config.cb).fn), ctx.host);
		},
	};
	return factory;
}

/** A seeded reducer's saved seed: required (O-scan@1). */
function seedOf(config: Record<string, GraphCheckpointJson>, ref: string): GraphCheckpointJson {
	const seed = config.seed;
	if (seed === undefined) throw new Error(`restoreGraph: '${ref}' config.seed is required`);
	return seed;
}

type Fn1 = (v: unknown) => unknown;
type Fn2 = (a: unknown, b: unknown) => unknown;

export const mapRestoreDescriptor = callbackConfig("map", "f", (f) => map(f as Fn1));
export const filterRestoreDescriptor = callbackConfig("filter", "p", (p) =>
	filter(p as (v: unknown) => boolean),
);
export const tapRestoreDescriptor = callbackConfig("tap", "f", (f) => tap(f as Fn1));
export const scanRestoreDescriptor = callbackConfig("scan", "f", (f, config) =>
	scan(f as Fn2, seedOf(config, "scan")),
);
export const reduceRestoreDescriptor = callbackConfig("reduce", "f", (f, config) =>
	reduce(f as Fn2, seedOf(config, "reduce")),
);
export const takeWhileRestoreDescriptor = callbackConfig("takeWhile", "p", (p) =>
	takeWhile(p as (v: unknown) => boolean),
);
export const distinctUntilChangedRestoreDescriptor = optionalCallbackConfig(
	"distinctUntilChanged",
	"equal",
	(equal) => distinctUntilChanged(equal as ((a: unknown, b: unknown) => boolean) | undefined),
);
export const firstRestoreDescriptor = optionalCallbackConfig("first", "p", (p) =>
	first(p as ((v: unknown) => boolean) | undefined),
);
export const lastRestoreDescriptor = optionalCallbackConfig("last", "p", (p) =>
	last(p as ((v: unknown) => boolean) | undefined),
);
export const takeRestoreDescriptor = numberConfig("take", "n", (n) => take(n));
export const skipRestoreDescriptor = numberConfig("skip", "n", (n) => skip(n));
export const mergeRestoreDescriptor = noConfig("merge", () => merge());
export const pairwiseRestoreDescriptor = noConfig("pairwise", () => pairwise());
export const withLatestFromRestoreDescriptor = noConfig("withLatestFrom", () => withLatestFrom());
export const zipRestoreDescriptor = noConfig("zip", () => zip());
export const raceRestoreDescriptor = noConfig("race", () => race());
export const sampleRestoreDescriptor = noConfig("sample", () => sample());
export const takeUntilRestoreDescriptor = noConfig("takeUntil", () => takeUntil());
export const bufferRestoreDescriptor = noConfig("buffer", () => buffer());
export const valveRestoreDescriptor = noConfig("valve", () => valve());
export const pauseRestoreDescriptor = noConfig("pause", () => pause());
export const bufferCountRestoreDescriptor = numberConfig("bufferCount", "n", (n) => bufferCount(n));

/**
 * concat's recipe names its sources by graph id, `{ sources: [id, ...] }` (O-concat@1): its first
 * source is its declared dependency, and the others are found in the restored graph when concat
 * moves to them, since a restore may build them after concat.
 */
export const concatRestoreDescriptor: GraphRecipeFactory<{ sources: string[] }> = {
	ref: "concat",
	validateConfig(config) {
		const sources = objectConfig(config, "concat").sources;
		if (
			!Array.isArray(sources) ||
			sources.length === 0 ||
			sources.some((id) => typeof id !== "string" || id === "")
		)
			throw new Error("restoreGraph: 'concat' config.sources must be a list of node ids");
		if (new Set(sources).size !== sources.length)
			throw new Error("restoreGraph: 'concat' config.sources are distinct nodes");
		return { sources: sources as string[] };
	},
	build(config, ctx) {
		const first = ctx.host.deps[0];
		if (ctx.host.deps.length !== 1 || first === undefined || graphIdOf(first) !== config.sources[0])
			throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
		// concat declares only its first source; its sources are checked above.
		return built(
			concatOf(config.sources, (id) => ctx.graph.find(id)),
			ctx.host,
			false,
		);
	},
};
type ProjectFn = Project<unknown, unknown>;

/** A mergeMap's saved capacity, `config.concurrent`: a positive integer, or null for no bound. */
function concurrentOf(config: Record<string, GraphCheckpointJson>): number | undefined {
	const value = config.concurrent;
	if (value === null || value === undefined) return undefined;
	if (typeof value !== "number")
		throw new Error("restoreGraph: 'mergeMap' config.concurrent must be a number or null");
	return value;
}

/** The higher-order operators carry their project's definition ref under `config.project`. */
export const switchMapRestoreDescriptor = callbackConfig("switchMap", "project", (p) =>
	switchMap(p as ProjectFn),
);
export const mergeMapRestoreDescriptor = callbackConfig("mergeMap", "project", (p, config) =>
	mergeMap(p as ProjectFn, { concurrent: concurrentOf(config) }),
);
export const concatMapRestoreDescriptor = callbackConfig("concatMap", "project", (p) =>
	concatMap(p as ProjectFn),
);
/** latestAsync carries its job's definition ref under `config.f` (O-latestAsync@1). */
export const latestAsyncRestoreDescriptor = callbackConfig("latestAsync", "f", (f) =>
	latestAsync(f as AsyncJob<unknown, unknown>),
);
/** catchError carries its handler's definition ref under `config.handler` (O-catchError@1). */
export const catchErrorRestoreDescriptor = callbackConfig("catchError", "handler", (h) =>
	catchError(h as ErrorHandler<unknown>),
);
export const exhaustMapRestoreDescriptor = callbackConfig("exhaustMap", "project", (p) =>
	exhaustMap(p as ProjectFn),
);

/**
 * A higher-order operator's inner slot `<id>/inner<N>` (graphrefly-ts:D193 (1)): a relay of its one
 * dependency, the node it follows, or of none when it is free; it takes no configuration. The operator's private state names
 * the slots it holds, so a restore builds them again without calling project.
 */
export const higherOrderInnerRestoreDescriptor: GraphRecipeFactory<undefined> = {
	ref: INNER_REF,
	validateConfig(config) {
		if (config !== undefined)
			throw new Error(`restoreGraph: '${INNER_REF}' recipe does not accept config`);
		return undefined;
	},
	build(_config, ctx) {
		// R-checkpoint@4 (graphrefly:D836): its operator gives it one node, or none when it is free.
		if (ctx.host.deps.length > 1) throw new Error(CHECKPOINT_REFUSAL.unbuiltDependencies);
		// The restored slot belongs to its operator, and a release takes it with the operator.
		const owner = slotOwnerId(ctx.id);
		if (owner === undefined)
			throw new Error(`restoreGraph: '${INNER_REF}' is kept at <operator id>/inner<N>`);
		adoptOwnedId(ctx.graph, owner, ctx.id);
		return { fn: relay };
	},
};

export const intervalRestoreDescriptor = numberConfig("interval", "ms", (ms) => interval(ms));
export const emptyRestoreDescriptor = noConfig("empty", () => empty());
export const neverRestoreDescriptor = noConfig("never", () => never());

type FromTimerConfig = { ms: number; period?: number };

export const fromTimerRestoreDescriptor: GraphRecipeFactory<FromTimerConfig> = {
	ref: "fromTimer",
	validateConfig(config) {
		const obj = objectConfig(config, "fromTimer");
		const ms = finiteNumber(obj.ms, "fromTimer", "ms");
		if (obj.period === undefined) return { ms };
		return { ms, period: finiteNumber(obj.period, "fromTimer", "period") };
	},
	build(config, ctx) {
		return built(
			fromTimer(config.ms, config.period === undefined ? undefined : { period: config.period }),
			ctx.host,
		);
	},
};

type OfConfig = { values: readonly GraphCheckpointJson[] };

export const ofRestoreDescriptor: GraphRecipeFactory<OfConfig> = {
	ref: "of",
	validateConfig(config) {
		const values = objectConfig(config, "of").values;
		if (!Array.isArray(values)) {
			throw new Error("restoreGraph: 'of' config.values must be an array");
		}
		return { values };
	},
	build(config, ctx) {
		return built(of(...config.values), ctx.host);
	},
};

/**
 * @internal The operators that keep each inner in a slot `<id>/inner<N>` and rewire to it. A slot is
 * a computed node, so beside its source none of such an operator's lifetime dependencies is a state.
 */
export const innerSlotOperators: ReadonlySet<GraphRestoreEntry> = new Set<GraphRestoreEntry>([
	switchMapRestoreDescriptor,
	mergeMapRestoreDescriptor,
	concatMapRestoreDescriptor,
	exhaustMapRestoreDescriptor,
	catchErrorRestoreDescriptor,
]);

/** The recipe factories of the built-in operators, combinators and sources, keyed by ref. */
export const operatorRestoreRegistry: Readonly<Record<string, GraphRestoreEntry>> = {
	map: mapRestoreDescriptor,
	filter: filterRestoreDescriptor,
	tap: tapRestoreDescriptor,
	scan: scanRestoreDescriptor,
	reduce: reduceRestoreDescriptor,
	distinctUntilChanged: distinctUntilChangedRestoreDescriptor,
	take: takeRestoreDescriptor,
	skip: skipRestoreDescriptor,
	takeWhile: takeWhileRestoreDescriptor,
	first: firstRestoreDescriptor,
	last: lastRestoreDescriptor,
	merge: mergeRestoreDescriptor,
	pairwise: pairwiseRestoreDescriptor,
	withLatestFrom: withLatestFromRestoreDescriptor,
	zip: zipRestoreDescriptor,
	concat: concatRestoreDescriptor,
	race: raceRestoreDescriptor,
	sample: sampleRestoreDescriptor,
	takeUntil: takeUntilRestoreDescriptor,
	buffer: bufferRestoreDescriptor,
	bufferCount: bufferCountRestoreDescriptor,
	valve: valveRestoreDescriptor,
	pause: pauseRestoreDescriptor,
	switchMap: switchMapRestoreDescriptor,
	mergeMap: mergeMapRestoreDescriptor,
	concatMap: concatMapRestoreDescriptor,
	exhaustMap: exhaustMapRestoreDescriptor,
	catchError: catchErrorRestoreDescriptor,
	latestAsync: latestAsyncRestoreDescriptor,
	[INNER_REF]: higherOrderInnerRestoreDescriptor,
	interval: intervalRestoreDescriptor,
	fromTimer: fromTimerRestoreDescriptor,
	of: ofRestoreDescriptor,
	empty: emptyRestoreDescriptor,
	never: neverRestoreDescriptor,
};
