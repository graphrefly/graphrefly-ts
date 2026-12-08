import type { Node, NodeOptions } from "../node/node.js";
import type { GraphCheckpointJson } from "./checkpoint.js";
import type { EnvironmentDrivers } from "./environment.js";
import type { Timers } from "./timers.js";

/** Map a tuple of Nodes to the tuple of their value types (typed value-level fn args). */
export type DepValues<D extends readonly Node<unknown>[]> = {
	[K in keyof D]: D[K] extends Node<infer V> ? V : never;
};

/** Value-level derived fn: receives dep values, returns the next value (undefined = no emit). */
export type DerivedFn<D extends readonly Node<unknown>[], T> = (
	...values: DepValues<D>
) => T | undefined;

/** Value-level effect fn: receives dep values, optionally returns a deactivation cleanup. */
export type EffectFn<D extends readonly Node<unknown>[]> = (
	...values: DepValues<D>
	// biome-ignore lint/suspicious/noConfusingVoidType: effect returns void OR a cleanup fn — the void arm keeps `(v) => { sideEffect(v) }` ergonomic (React EffectCallback idiom); dropping it would force an explicit `return undefined`.
) => void | (() => void);

/** Sugar options: node options plus naming and meta. */
export interface SugarOpts<T = unknown> extends NodeOptions<T> {
	name?: string;
	meta?: Record<string, unknown>;
}

/**
 * R-checkpoint@1: the recipe `g.derived`, `g.effect` and `g.producer` take in their options. It
 * names a function the restoring caller registers in the restore registry under `ref`, with a
 * strict-JSON `config` given to that registry entry. With one the node is restorable; without
 * one it is local-only and restore refuses it. A config that is not JSON is refused when the
 * checkpoint is taken. `g.node` takes the same shape. `opts.recipe` stays typed as the node
 * option's opaque `unknown` so option forwarders keep compiling; a recipe that is not
 * `{ ref, config }` is refused at capture.
 */
export interface SugarRecipe {
	readonly ref: string;
	readonly config?: GraphCheckpointJson;
}

export interface GraphOptions {
	name?: string;
	/** Graph-owned environment drivers for source/adapter boundaries (D130/D131). */
	environment?: EnvironmentDrivers;
	/**
	 * The timers every node of this graph starts its timers on: the time operators, retry and
	 * repeat, restartable, the timer sources, the polls of fromCron and fromGitPoll, fromFSWatch's
	 * debounce, fromRaf's timed fallback, and the retry delays of the outbound adapters and the
	 * WebSocket session (graphrefly-ts:D197). The host's when absent. None of those takes timers of its own; a part that must run on other timers is
	 * built in a graph of its own, and a mounted graph runs on its own graph's timers.
	 */
	timers?: Timers;
	/**
	 * Count and time each run of this graph's registered nodes, for graphProfile (D39; default
	 * off). The count is the graph's own (graphrefly-ts:D193 (2)).
	 */
	profile?: boolean;
	/**
	 * Host reporter (R-failure@3): a failure with no node to end, such as a sink that throws, is
	 * reported here as `{ source, error }` and the delivery goes on. A reporter that throws is
	 * ignored; with no reporter nothing is kept.
	 */
	report?: HostReporter;
	/**
	 * R-node: refuse every computed node built, or replaced, without a recipe. A checkpoint does
	 * not hold this requirement; a restore that wants it asks again (R-checkpoint@2).
	 */
	requireRecipe?: boolean;
}

/** A failure reported to the graph's host reporter (R-failure@3). */
export interface HostFailure {
	readonly source: string;
	readonly error: unknown;
}

/** The graph's host reporter callback (R-failure@3). */
export type HostReporter = (failure: HostFailure) => void;
