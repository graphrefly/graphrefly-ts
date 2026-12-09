/**
 * A clock a test owns, for a graph given its own timers (graphrefly-ts:D197): no timer fires but
 * by advance(ms). A short form of @graphrefly/ts's test clock, for the modules' run timeouts
 * (graphrefly-ts:D223). With `reuse`, a handle is the least one not held, so a timer that fired or
 * was cleared gives its handle to the next one set, as a host may. Test-only.
 */
import type { Timers } from "@graphrefly/ts";

export interface ManualClock {
	readonly timers: Timers;
	/** Moves the clock forward by ms and fires what comes due on the way, earliest first. */
	advance(ms: number): void;
	/** How many timers are running. */
	readonly running: number;
}

export function manualClock({ reuse = false }: { reuse?: boolean } = {}): ManualClock {
	let now = 0;
	let last = 0;
	const running = new Map<number, { at: number; fn: () => void }>();
	const timers: Timers = Object.freeze({
		set(fn: () => void, ms: number): unknown {
			if (reuse) {
				last = 1;
				while (running.has(last)) last += 1;
			} else last += 1;
			running.set(last, { at: now + ms, fn });
			return last;
		},
		clear(handle: unknown): void {
			running.delete(handle as number);
		},
	});
	const next = (end: number) => {
		let found: { handle: number; at: number; fn: () => void } | undefined;
		for (const [handle, timer] of running)
			if (timer.at <= end && (found === undefined || timer.at < found.at))
				found = { handle, ...timer };
		return found;
	};
	return {
		timers,
		advance(ms: number): void {
			const end = now + ms;
			for (let timer = next(end); timer !== undefined; timer = next(end)) {
				running.delete(timer.handle);
				now = timer.at;
				timer.fn();
			}
			now = end;
		},
		get running() {
			return running.size;
		},
	};
}
