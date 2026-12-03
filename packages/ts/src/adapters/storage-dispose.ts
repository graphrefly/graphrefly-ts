/**
 * The dispose bound the storage adapters share (graphrefly-ts:D205): dispose waits for every write
 * queued before it, at most this long, and an expired bound is reported with the number of writes
 * it abandoned. The bound runs on the timers of the adapter's graph (graphrefly-ts:D197), so a
 * graph given its own clock times its adapters' dispose too, and no adapter starts raw host timers
 * (R-no-raw-async).
 *
 * @internal
 */

import { type Graph, hostOfGraph } from "../graph/graph.js";

/** The dispose bound when an adapter is given none, as the executors' closing flow uses. */
export const DEFAULT_STORAGE_DISPOSE_BOUND_MS = 5_000;

/** The adapter's dispose bound: the given one, checked, or the default. @internal */
export function storageDisposeBoundMs(value: number | undefined, name: string): number {
	if (value === undefined) return DEFAULT_STORAGE_DISPOSE_BOUND_MS;
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
		throw new RangeError(`${name}: the dispose bound must be a non-negative finite number`);
	return value;
}

/** The message an expired dispose bound reports. @internal */
export function storageDisposeExpiredMessage(
	name: string,
	boundMs: number,
	abandonedWrites: number,
): string {
	return `${name}: dispose did not end within ${boundMs} ms; ${abandonedWrites} unfinished write(s) abandoned (the one running and those queued).`;
}

/**
 * Starts the dispose bound on the graph's timers; gives the function that clears it.
 * @internal
 */
export function startStorageDisposeBound(
	graph: Graph,
	boundMs: number,
	onExpired: () => void,
): () => void {
	const { timers } = hostOfGraph(graph);
	const handle = timers.set(onExpired, boundMs);
	return () => timers.clear(handle);
}
