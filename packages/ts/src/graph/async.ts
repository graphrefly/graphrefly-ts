/**
 * The async family: latestAsync (graphrefly-ts:D191 (4)).
 *
 * Written from the active root contract O-latestAsync@1 and the common reading O-common@2,
 * following reference/operators/async.mjs. One operator node over its source, with its setup.
 *
 * `f(value, signal)` is called in the run, for the last value of a wave, and gives its result
 * later as a Promise or a PromiseLike, or a plain value, which is the result itself. The result
 * goes out through the ctx of the run that started the job, after that run returned, so it is a
 * wave of its own (R-wave). Only the job started last may publish: a newer value, a source
 * INVALIDATE and the lifetime's close each take that right from the job before and abort its
 * signal, and what a job that lost the right resolves or fails with is ignored. Which job holds
 * the right is kept per lifetime, under the lifetime's signal; the input it was started for is
 * private state, `{ pending, sourceDone }`, which a checkpoint saves, so a restored operator's
 * setup calls f again for it, with a new signal.
 *
 * Policies: manual INVALIDATE, since a source INVALIDATE revokes the job; manual COMPLETE, since
 * after the source's COMPLETE the operator waits for its job; manual ERROR, so the source's ERROR
 * ends the operator in the function. A throw of f is a throw of the function (R-failure); a failed
 * job's ERROR carries what R-failure gives a thrown value; a result that is no value ends the
 * operator with ERROR (O-common@2).
 */

import type { Ctx, CtxDep } from "../ctx/types.js";
import { errorPayloadOf } from "../node/kernel.js";
import { type Callback, callbackParts, type Operator } from "./operators.js";
import { settleLater } from "./sources.js";

/** A latestAsync's job: its result for `value`, now or later; `signal` aborts when it is revoked. */
export type AsyncJob<TIn, TOut> = (value: TIn, signal: AbortSignal) => TOut | PromiseLike<TOut>;

interface Pending {
	pending: unknown[];
	sourceDone: boolean;
}

/** The job that may publish, and the release of its hold on the lifetime's signal. */
interface Job {
	readonly controller: AbortController;
	readonly release: () => void;
}

// lifetime signal -> the job that may publish
const current = new WeakMap<AbortSignal, Job>();

/** A restored operator's first run (ctx.seed), whose source no longer holds a value. */
const lostItsValue = (ctx: Ctx, source: CtxDep): boolean => ctx.seed !== undefined && !source.has;

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * latestAsync(f): start `f(value, signal)` for the latest input and send its one result as a
 * later wave (O-latestAsync@1). Only the newest job may publish: a newer input aborts the job
 * before it, and a stale job's success or failure is ignored. Only the last input value of a wave
 * starts a job; a value equal to the one a job is pending for is a newer input.
 *
 * After the source's COMPLETE it waits for the current job, sends its result and then completes;
 * with no job it completes at once. The current job's failure ends it with ERROR. A source
 * INVALIDATE retracts the output, takes the current job's right to publish and aborts its signal;
 * the operator stays active. The input a job is pending for is private state: a restored operator
 * calls f again for it at its first activation, with a new signal, unless its source no longer
 * holds that input; a result already published stays its snapshot.
 *
 * @param f - Gives the job's result for a value, as a Promise or a plain value, or a `define()`
 *   definition of such a function, which gives the operator a recipe (R-checkpoint).
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { latestAsync } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const query = g.state("graph");
 * const results = g.initNode(
 *   latestAsync((q: string, signal) => fetch(`/search?q=${q}`, { signal }).then((r) => r.json())),
 *   [query],
 * );
 * ```
 */
export function latestAsync<TIn, TOut>(f: Callback<AsyncJob<TIn, TOut>>): Operator<TIn, TOut> {
	const { fn, ref } = callbackParts("latestAsync", f);
	// Takes the right to publish from the job that holds it, and aborts its signal.
	const revoke = (ctx: Ctx) => {
		const job = current.get(ctx.signal);
		if (job === undefined) return;
		current.delete(ctx.signal);
		job.release();
		job.controller.abort();
	};
	const start = (ctx: Ctx, value: unknown, sourceDone: boolean) => {
		revoke(ctx);
		const controller = new AbortController();
		const onClose = () => {
			current.delete(ctx.signal);
			controller.abort();
		};
		ctx.signal.addEventListener("abort", onClose, { once: true });
		const job: Job = {
			controller,
			release: () => ctx.signal.removeEventListener("abort", onClose),
		};
		current.set(ctx.signal, job);
		ctx.state.set<Pending>({ pending: [value], sourceDone });
		const mine = () => current.get(ctx.signal) === job;
		// A job that has published is done: it is not aborted afterwards.
		const finish = () => {
			current.delete(ctx.signal);
			job.release();
		};
		const result = fn(value as TIn, controller.signal); // a throw here is the function's
		settleLater(
			result,
			(v) => {
				if (!mine()) return;
				// A lifetime that closed has no state.
				const done = ctx.state.get<Pending>()?.sourceDone === true;
				finish();
				ctx.state.set<Pending>({ pending: [], sourceDone: done });
				// A result that is no value cannot be sent as DATA (R-messages): the operator ends
				// with ERROR (O-common@2).
				try {
					ctx.down([["DATA", v]]);
				} catch (e) {
					ctx.down([["ERROR", errorPayloadOf(e)]]);
					return;
				}
				if (done) ctx.down([["COMPLETE"]]);
			},
			(e: unknown) => {
				if (!mine()) return;
				finish();
				ctx.down([["ERROR", errorPayloadOf(e)]]);
			},
		);
	};
	const body = (ctx: Ctx): void => {
		const source = ctx.deps[0] as CtxDep;
		let { pending, sourceDone } = ctx.state.get<Pending>() ?? { pending: [], sourceDone: false };
		if (source.invalidated || lostItsValue(ctx, source)) {
			revoke(ctx);
			pending = [];
		}
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		if (source.terminal?.kind === "error") {
			revoke(ctx);
			ctx.state.set<Pending>({ pending: [], sourceDone });
			ctx.down([["ERROR", source.terminal.error]]);
			return;
		}
		sourceDone ||= source.terminal?.kind === "complete";
		ctx.state.set<Pending>({ pending, sourceDone });
		const values = source.waves.flat();
		if (values.length > 0) {
			start(ctx, values[values.length - 1], sourceDone);
			return;
		}
		if (sourceDone && pending.length === 0) ctx.down([["COMPLETE"]]);
	};
	// A restored operator that holds a pending input calls f again for it, with a new signal,
	// while its source still holds that input and has not ended with ERROR. When the source
	// changed while the graph was saved, the run starts the new value's job, and that one alone.
	const setup = (ctx: Ctx): undefined => {
		const st = ctx.state.get<Pending>();
		const source = ctx.deps[0] as CtxDep;
		const still =
			st !== undefined &&
			st.pending.length > 0 &&
			source.has &&
			source.terminal?.kind !== "error" &&
			sameValue(source.value, st.pending[0]);
		if (still) start(ctx, st.pending[0], st.sourceDone);
		return undefined;
	};
	return {
		factory: "latestAsync",
		inputs: 1,
		...(ref === undefined ? {} : { recipe: { ref: "latestAsync", config: { f: ref } } }),
		opts: { complete: "manual", error: "manual", invalidate: "manual" },
		body,
		setup,
	};
}
