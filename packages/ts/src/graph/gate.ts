/**
 * The gate family: valve and the pause operator (graphrefly-ts:D191 (4)).
 *
 * Written from the active root contracts O-valve@1 and O-pause@1 and the common reading O-common@2,
 * following reference/operators/gate.mjs. Each is one node over a source and a control, with its
 * recipe in its definition, so a graph that holds one can be captured (R-checkpoint); neither takes
 * a callback. The pause operator runs the pausable's own function (graph/pause.ts, R-pause@2) over a
 * lock state the caller gives; `pausable` builds one with its lock state and its writes.
 *
 * The two inputs have different roles, which needs three manual policies: a source INVALIDATE
 * retracts the output and a control INVALIDATE alone retracts nothing, also in the wave of an
 * ERROR; the source's COMPLETE ends the node and the control's alone does not; either input's
 * ERROR ends it, the source's first. The inputs are distinct nodes, refused when the operator is
 * built (O-common@2). DS-20 dropped settle.
 */

import type { CtxDep } from "../ctx/types.js";
import type { Message } from "../protocol/messages.js";
import { type Operator, sendArrays } from "./operators.js";
import { pausableFn } from "./pause.js";

/** The policies both gate operators take (reference gatePolicies). */
const gatePolicies = { complete: "manual", error: "manual", invalidate: "manual" } as const;

const firstError = (...deps: CtxDep[]): Message | undefined => {
	const terminal = deps.find((d) => d.terminal?.kind === "error")?.terminal;
	return terminal?.kind === "error" ? ["ERROR", terminal.error] : undefined;
};

/**
 * valve(source, control): send the source's DATA while the control's value is true, and drop it
 * otherwise (O-valve@1). It starts closed and opens only on an explicit `true`; the control's value
 * after the wave decides for that wave's source DATA. Reopening replays nothing: only a wave's own
 * source DATA goes, and the valve aborts no work in flight.
 *
 * The source's COMPLETE ends the valve, after that wave's DATA; the control's COMPLETE alone does
 * not, and a control that completed keeps its last value. A source INVALIDATE retracts the output,
 * also while closed; a control INVALIDATE leaves the control without a value, which closes the
 * valve and retracts nothing, also in the wave of an ERROR. Either input's ERROR ends it, without
 * that wave's DATA.
 *
 * @returns An operator over `[source, control]`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { valve } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const open = g.state(false);
 * const gated = g.initNode(valve<number>(), [g.state(0), open]);
 * ```
 */
export function valve<S>(): Operator<unknown, S> {
	return {
		factory: "valve",
		inputs: 2,
		recipe: { ref: "valve" },
		opts: gatePolicies,
		body: (ctx) => {
			const [source, control] = ctx.deps as [CtxDep, CtxDep];
			if (source.invalidated) ctx.down([["INVALIDATE"]]);
			const error = firstError(source, control);
			if (error !== undefined) {
				ctx.down([error]);
				return;
			}
			if (control.has && control.value === true) sendArrays(ctx, source.waves);
			if (source.terminal?.kind === "complete") ctx.down([["COMPLETE"]]);
		},
	};
}

/**
 * pause(source, lockState): hold the source's arrays while the lock state holds a non-empty list,
 * and send them, each as it arrived, when it no longer does (O-pause@1, R-pause@2). The lock state
 * is any state node whose value is the list of locks held; `pauseLocks(graph)` builds one with its
 * writes, and `pausable(graph, input)` a pausable with its own.
 *
 * The lock state's list after the wave decides for that wave's source arrays and terminal. A source
 * INVALIDATE retracts the output, also while paused, and discards what was held; an INVALIDATE of
 * the lock state leaves no list, which releases what was held and retracts nothing, also in the
 * wave of an ERROR. The source's terminal passes at once: unpaused in the last array of that run,
 * paused alone, what was held dropped. The lock state's COMPLETE alone does not end it; its ERROR
 * does. What was held is private state, saved by a checkpoint.
 *
 * @returns An operator over `[source, lockState]`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { pause } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const locks = g.state<readonly string[]>([]);
 * const held = g.initNode(pause<number>(), [g.state(0), locks]);
 * ```
 */
export function pause<S>(): Operator<unknown, S> {
	return {
		factory: "pause",
		inputs: 2,
		recipe: { ref: "pause" },
		opts: gatePolicies,
		body: (ctx) => pausableFn(ctx),
	};
}
