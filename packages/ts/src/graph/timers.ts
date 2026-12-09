/**
 * The timers a graph gives its nodes (graphrefly-ts:D197): `{ set(fn, ms), clear(handle) }`, as
 * graphrefly reference/operators/recover.mjs has them. A graph is built with them,
 * `graph({ timers })`, or runs on the host's; every timer a node of the graph starts runs on them
 * (the time operators, retry and repeat, restartable, the timer sources, the polls of fromCron and
 * fromGitPoll, fromFSWatch's debounce, fromRaf's timed fallback, and the retry delays of the
 * outbound adapters and the WebSocket session). The time operators read no time themselves; a
 * source that gives the time (fromCron, fromRaf's fallback) reads the wall clock. A limit is
 * the graph's when the module acts on its expiry by writing a result, such as an outcome, an
 * issue or cleanup evidence. It is the host's when its expiry only makes the host stop, kill or
 * fail work outside the graph; a record of that act does not make it the graph's
 * (graphrefly-ts:D232). So an executor's run timeout, each bounded step of a module's close and
 * managed-untrusted-js-compute's cleanup deadline run on the graph's timers (graphrefly-ts:D223,
 * D228, D230); the kill grace of a child process (fromSpawn, runProcess, nodeProcessDriver), a
 * container's stop grace and a driver's request timeout stay on the host's (graphrefly-ts:D219,
 * D223).
 */

/**
 * Timers a graph gives its nodes: a node starts and clears them and reads no time itself.
 * @category graph
 * @example
 * ```ts
 * import { graph, type Timers } from "@graphrefly/ts";
 *
 * const timers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as never) };
 * const g = graph({ timers });
 * ```
 */
export interface Timers {
	set(fn: () => void, ms: number): unknown;
	clear(handle: unknown): void;
}

/**
 * The host's timers: those of a graph built without any.
 * @category graph
 * @example
 * ```ts
 * import { graph, hostTimers } from "@graphrefly/ts";
 *
 * const g = graph({ timers: hostTimers });
 * ```
 */
export const hostTimers: Timers = Object.freeze({
	set: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
	clear: (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** @internal Refuses anything but `{ set, clear }` functions; gives the timers, or the host's. */
export function checkedTimers(timers: unknown, where: string): Timers {
	if (timers === undefined) return hostTimers;
	const t = timers as Partial<Timers> | null;
	if (
		t === null ||
		typeof t !== "object" ||
		typeof t.set !== "function" ||
		typeof t.clear !== "function"
	)
		throw new TypeError(`${where}: timers must be an object { set(fn, ms), clear(handle) }`);
	return t as Timers;
}
