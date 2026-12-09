/**
 * The shared closing flow of the executor modules (graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS,
 * graphrefly-ts:D195). A module builds one closing at construction, routes every input, every
 * piece of async work and its `dispose()` through it, and reads its one signal instead of a
 * `disposed` flag. `dispose()` runs, once for every caller:
 *
 * 1. mark closing: the signal aborts, and every later caller, concurrent or re-entrant from the
 *    module's own unsubscribes, awaits the one close;
 * 2. stop every input, each unsubscribe on its own;
 * 3. wait for in-flight work, bounded;
 * 4. close the module's external resources in order, each step bounded;
 * 5. release the topology group, which ends its states (graphrefly-ts:D193 (8));
 * 6. report: a refused release rejects with {@link ReleaseRefusedError} and a later `dispose()`
 *    retries only the release; an expired bound writes a `dispose-timed-out` issue naming the step
 *    while the states are still open, has the module mark its running work canceled, lets the
 *    remaining steps and the release go on, and then rejects with {@link DisposeTimedOutError}.
 *
 * Each bound is 5 s unless the module passes its own (graphrefly-ts:D195 (1)).
 */
import { type Graph, timersOfGraph } from "../graph/graph.js";
import {
	DisposeTimedOutError,
	endModuleWrites,
	MODULE_CLOSE_ISSUE,
	ModuleCloseState,
	ReleaseRefusedError,
} from "../graph/module-closing.js";
import type { Node } from "../node/node.js";

/** The default bound of each step of a close, in milliseconds (graphrefly-ts:D195 (1)). */
export const DEFAULT_CLOSE_STEP_BOUND_MS = 5_000;

/** One external resource a close shuts, in order, after the in-flight wait. */
export interface ModuleCloseStep {
	/** Named in the issue an expired or failed step writes, e.g. `transport.close`. */
	readonly name: string;
	readonly run: () => unknown;
	/** This step's bound; the closing's step bound when absent. */
	readonly boundMs?: number;
}

export interface ModuleClosingOptions {
	/**
	 * The graph the module is built in: each step's bound runs on its timers
	 * (graphrefly-ts:D223 (2)).
	 */
	readonly graph: Graph;
	/** The module's name, as its topology group is named. */
	readonly name: string;
	/** Releases the module's topology group; a throw is a refusal. */
	readonly release: () => void;
	/**
	 * The module's topology group, as its `moduleWrite` guard was given it: once the close reaches
	 * the release, the module's own writes are dropped, also when the release is refused.
	 */
	readonly group?: object;
	/** Writes one issue to the module's issue state (called only while its states are open). */
	readonly issue: (code: string, message: string) => void;
	/** Each step's bound unless the step names its own; 5 s when absent. */
	readonly stepBoundMs?: number;
	/** Called once, right after the inputs stopped: abort the work that is running. */
	readonly onClosing?: () => void;
	/** The in-flight wait's bound, read when the wait begins; the step bound when absent. */
	readonly inFlightBoundMs?: () => number;
	/** The external resources to close after the in-flight wait, read when that wait has ended. */
	readonly resources?: () => readonly ModuleCloseStep[];
	/** Called for each expired step, after its issue: mark the work still running as canceled. */
	readonly onExpired?: (step: string) => void;
	/** Called once after the steps, before the release: drop the module's private records. */
	readonly onClosed?: () => void;
}

/** A module's closing: its signal, its inputs and work, and its one close. */
export interface ModuleClosing {
	/** Aborted when closing begins. */
	readonly signal: AbortSignal;
	/** True once closing has begun. */
	readonly closing: boolean;

	/** Registers an input's unsubscribe; an input added once closing has begun stops at once. */
	input(unsubscribe: () => void): void;
	/**
	 * Starts a piece of work and tracks it for the in-flight wait, unless closing has begun: then
	 * nothing starts. A failure goes to `onFailure` (whose writes the module's write guard drops
	 * once the group is released); work that stops itself with `signal.throwIfAborted()` once
	 * closing has begun ends quietly.
	 */
	start(work: () => Promise<void>, onFailure: (error: unknown) => void): void;
	/** Tracks work started elsewhere for the in-flight wait. */
	track(work: Promise<unknown>): void;
	/** The module's `dispose()`. */
	dispose(): Promise<void>;
}

/** The name an expired or failed in-flight wait reports. */
export const IN_FLIGHT_STEP = "in-flight work";

/**
 * The kind of an error a driver threw, as a canceled record's `metadata.errorType` carries it
 * (graphrefly-ts:D201 (2)): the error's name, or its typeof when it is not an Error or its name is
 * not a string it can read. The message is not carried, since it may hold host, SQL or driver
 * detail. It never throws, so a close never loses a run's record to a driver's error.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function driverErrorType(error: unknown): string {
	try {
		if (error instanceof Error && typeof error.name === "string") return error.name;
	} catch {
		// A name getter that throws: the error's kind is its typeof.
	}
	return typeof error;
}
const INPUT_STEP = "input unsubscribe";

/**
 * Builds a module's closing flow.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function moduleClosing(opts: ModuleClosingOptions): ModuleClosing {
	const stepBoundMs = opts.stepBoundMs ?? DEFAULT_CLOSE_STEP_BOUND_MS;
	if (!Number.isFinite(stepBoundMs) || stepBoundMs < 0)
		throw new RangeError(`${opts.name}: the close step bound must be a non-negative number`);
	const timers = timersOfGraph(opts.graph);
	const state = new ModuleCloseState(opts.name, opts.release);
	const pending = new Set<Promise<unknown>>();
	let close: Promise<void> | undefined;
	let closed = false;

	const issue = (code: string, message: string) => {
		try {
			opts.issue(code, message);
		} catch {}
	};
	const stepFailed = (step: string) =>
		issue(MODULE_CLOSE_ISSUE.stepFailed, `${opts.name}: the close step ${step} failed.`);
	const track = (work: Promise<unknown>) => {
		pending.add(work);
		void work.then(
			() => pending.delete(work),
			() => pending.delete(work),
		);
	};
	/**
	 * Runs one bounded step; true when it ended within its bound. The bound runs on the graph's
	 * timers (graphrefly-ts:D223 (2)).
	 */
	const bounded = async (step: string, run: () => unknown, boundMs: number): Promise<boolean> => {
		let timer: unknown;
		let fired = false;
		const work = Promise.resolve()
			.then(run)
			.then(
				() => true,
				() => {
					stepFailed(step);
					return true;
				},
			);
		const expired = new Promise<false>((resolve) => {
			timer = timers.set(() => {
				fired = true;
				resolve(false);
			}, boundMs);
		});
		try {
			return await Promise.race([work, expired]);
		} finally {
			// A handle that fired may be another timer's by now: only a pending one is cleared.
			if (!fired) timers.clear(timer);
		}
	};
	const settlePending = async () => {
		while (pending.size > 0) await Promise.allSettled([...pending]);
	};
	const run = async (): Promise<readonly string[]> => {
		const timedOut: string[] = [];
		const expire = (step: string) => {
			timedOut.push(step);
			issue(
				MODULE_CLOSE_ISSUE.timedOut,
				`${opts.name}: the close step ${step} did not end within its bound.`,
			);
			try {
				opts.onExpired?.(step);
			} catch {}
		};
		const settled = await bounded(
			IN_FLIGHT_STEP,
			settlePending,
			opts.inFlightBoundMs?.() ?? stepBoundMs,
		);
		if (!settled) expire(IN_FLIGHT_STEP);
		let steps: readonly ModuleCloseStep[] = [];
		try {
			steps = opts.resources?.() ?? [];
		} catch {
			stepFailed("resources");
		}
		for (const step of steps)
			if (!(await bounded(step.name, step.run, step.boundMs ?? stepBoundMs))) expire(step.name);
		try {
			opts.onClosed?.();
		} catch {}
		return timedOut;
	};
	const report = (timedOut: readonly string[]): void => {
		if (opts.group !== undefined) endModuleWrites(opts.group);
		const refusal = state.release();
		if (refusal !== undefined) throw new ReleaseRefusedError(opts.name, refusal, timedOut);
		if (timedOut.length > 0) throw new DisposeTimedOutError(opts.name, timedOut);
	};
	return {
		get signal() {
			return state.signal;
		},
		get closing() {
			return state.closing;
		},

		input(unsubscribe) {
			state.input(unsubscribe, () => stepFailed(INPUT_STEP));
		},
		start(work, onFailure) {
			if (state.closing) return;
			track(
				work().catch((error) => {
					// Work that stops itself on the signal (signal.throwIfAborted()) ends quietly.
					if (state.closing && error === state.signal.reason) return;
					onFailure(error);
				}),
			);
		},
		track,
		dispose() {
			if (close === undefined) {
				// The memo is set before any unsubscribe runs, so a dispose() reached from one joins
				// this close; the unsubscribes still run before dispose() returns.
				let begin!: () => void;
				const begun = new Promise<void>((resolve) => {
					begin = resolve;
				});
				close = begun
					.then(run)
					.then(report)
					.finally(() => {
						closed = true;
					});
				try {
					state.begin(() => stepFailed(INPUT_STEP));
					opts.onClosing?.();
				} finally {
					begin();
				}
				return close;
			}
			// A later caller once the close has ended retries only a refused release.
			if (closed && !state.released) {
				close = Promise.resolve().then(() => report([]));
				return close;
			}
			if (closed) return Promise.resolve();
			return close;
		},
	};
}

/**
 * Runs a module's sweep for the DATA of its sweep inputs (graphrefly-ts:D207), as managed-cloud's
 * expiry sweep and cancellation redelivery and customer-hosted's expiry sweep are driven: each DATA
 * on one of `inputs` (a value an input holds when it is subscribed included) asks for one run of
 * `work`. At most one runs at a time: DATA while it runs ask for one more run once it ends, however
 * many arrive. Each run starts through the closing, so none starts once closing has begun, the close
 * waits for the one running, and a failure goes to `onFailure`; a failed run still runs the one
 * asked for during it. The inputs are the closing's, stopped with its others.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function sweepOnInputs(
	closing: ModuleClosing,
	inputs: readonly Node<unknown>[],
	work: () => Promise<void>,
	onFailure: (error: unknown) => void,
): void {
	let running = false;
	let again = false;
	const run = (): void => {
		if (closing.closing) return;
		if (running) {
			again = true;
			return;
		}
		running = true;
		again = false;
		closing.start(async () => {
			try {
				await work();
			} finally {
				running = false;
				if (again) run();
			}
		}, onFailure);
	};
	for (const node of inputs)
		closing.input(
			node.subscribe((incoming) => {
				for (const m of incoming) if (m[0] === "DATA") run();
			}),
		);
}
