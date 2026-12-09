/**
 * A clock a test owns, ported from graphrefly reference/operators/clock.mjs for the trace runner's
 * `advance` step (operators/README.md, "A clock it owns"). Test-only.
 *
 * A graph is given `timers`, { set(fn, ms), clear(handle) }, and its nodes never read the time
 * (graphrefly-ts:D197). Here they are this clock's, and no time passes but by advance(ms).
 * A timer fires when the clock reaches its due time, and a timer started by a firing is due from
 * that firing's time, so one advance over several periods fires each. Two timers due at the same
 * instant fire in the order they were set, or, with `reverse`, the later one first: no rule gives
 * that order, so an operator must not rest on it. With `reuse`, a handle is the least one not
 * held, so a timer that fired or was cleared gives its handle to the next one set, as a host may.
 */
import type { Timers } from "../../index.js";

const LIMIT = 10_000; // firings in one advance; past it a timer is starting itself without end

export interface ManualClock {
	readonly timers: Timers;
	/** Moves the clock forward by ms and fires what comes due on the way, each at its own time. */
	advance(ms: number): void;
	/** Fire the timers already due, without moving the clock: a timer set for 0 ms. */
	flush(): void;
	/** Leaves every running timer behind: none fires afterwards (a restore's captured graph). */
	drop(): void;
	/** How many timers are running. */
	readonly running: number;
}

export function manualClock({
	reverse = false,
	reuse = false,
}: {
	reverse?: boolean;
	reuse?: boolean;
} = {}): ManualClock {
	let now = 0;
	let last = 0;
	let advancing = false;
	const running = new Map<number, { at: number; fn: () => void }>(); // in the order they were set

	const timers: Timers = Object.freeze({
		set(fn: () => void, ms: number): unknown {
			if (typeof fn !== "function") throw new TypeError("a timer is given a function");
			if (!Number.isFinite(ms) || ms < 0)
				throw new RangeError(`a timer's time is a number that is not negative, not ${ms}`);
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

	// The next timer due by `end`: the earliest, and of those due together the first set, or with
	// `reverse` the last.
	const next = (end: number) => {
		let found: { handle: number; at: number; fn: () => void } | null = null;
		for (const [handle, timer] of running) {
			if (timer.at > end) continue;
			if (!found || timer.at < found.at || (reverse && timer.at === found.at))
				found = { handle, ...timer };
		}
		return found;
	};

	function fireUntil(end: number): void {
		if (advancing) throw new Error("the clock is advanced from outside a timer, not from one");
		advancing = true;
		try {
			let fired = 0;
			for (let timer = next(end); timer; timer = next(end)) {
				fired += 1;
				if (fired > LIMIT) throw new Error(`more than ${LIMIT} timers fired in one advance`);
				running.delete(timer.handle);
				now = timer.at;
				timer.fn();
			}
			now = end;
		} finally {
			advancing = false;
		}
	}

	return {
		timers,
		advance(ms: number): void {
			if (!Number.isInteger(ms) || ms < 1)
				throw new RangeError(`a clock advances by a positive integer, not ${ms}`);
			fireUntil(now + ms);
		},
		flush(): void {
			fireUntil(now);
		},
		drop(): void {
			running.clear();
		},
		get running() {
			return running.size;
		},
	};
}
