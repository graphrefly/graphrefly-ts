/**
 * The timers a graph gives its nodes (graphrefly-ts:D197): `{ set(fn, ms), clear(handle) }`, as
 * graphrefly reference/operators/recover.mjs has them. A graph is built with them,
 * `graph({ timers })`, or runs on the host's; every timer a node of the graph starts runs on them
 * (the time operators, retry and repeat, restartable, the timer sources and fromCron's poll), and
 * none of them reads the time itself.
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
