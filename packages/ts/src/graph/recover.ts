/**
 * The recover family: catchError, retry and repeat (graphrefly-ts:D191 (4)).
 *
 * Written from the active root contracts O-catchError@1, O-retry@1 and O-repeat@1 and the common
 * reading O-common@2, following reference/operators/recover.mjs. DS-20 dropped rescue: catchError
 * replaces it.
 *
 *   catchError   one node that follows its source and, at the source's ERROR, the Node the handler
 *                returns (graphrefly-ts:D191 (4)). It follows it through a fixed inner slot
 *                `<id>/inner`, a registered node that relays the replacement (as a higher-order
 *                operator's inner, graphrefly-ts:D193 (1)); the switch is one ctx.rewire, asked for
 *                in the run and made after the wave, so what the replacement holds arrives as a
 *                wave of its own. Private state says whether it has switched, so a restored one is
 *                on its replacement and its handler is not called again.
 *
 *   retry,       the restart owner and its inner (R-restart@3), built by graph/restart.ts: the
 *   repeat       inner is the operator `of` over `deps` at `<name>/inner`, which the owner renews
 *                with a new instance of its own definition for each attempt and round. retry is an
 *                owner of one round; repeat one of `rounds`, each with a retry policy's attempts.
 *                A delay runs on the timers of the graph they are built in
 *                (graphrefly-ts:D197).
 */

import type { Ctx, CtxDep } from "../ctx/types.js";
import { Node, type OperatorHost } from "../node/node.js";
import { type Graph, graphOfHost, hostOfGraph, releasedIdOfHost } from "./graph.js";
import { freeSlotsAtClose, innerSlotCheck, placeSlot, slotId } from "./higher-order.js";
import { moduleName } from "./module-naming.js";
import {
	admitting,
	type Callback,
	callbackParts,
	checkOperatorInputs,
	type Operator,
	sendArrays,
} from "./operators.js";
import { ownedInner, type Restartable, type RestartRetry } from "./restart.js";

/**
 * The handler of a catchError: the Node to follow after the source's ERROR. It is given the host of
 * the graph the operator runs in; a handler that must be restorable (a `define()` definition) finds
 * its nodes through `host.find(id)` and must not capture graph nodes in its closure, so that a
 * restored catchError, run in the restored graph, finds them there.
 */
export type ErrorHandler<T> = (error: unknown, host: OperatorHost) => Node<T>;

/**
 * catchError(handler): follow the source; at its ERROR call `handler(error)` once and follow the
 * Node it returns, which gives its snapshot, its values and its terminal (O-catchError@1). The
 * DATA that came before the ERROR, in the same wave included, stays sent; a normal COMPLETE passes
 * without the handler. It switches at most once: a second fallback is a second catchError. It
 * follows the replacement through its slot `<id>/inner`, which it frees when it deactivates and
 * which the graph releases with it; an id another node holds is refused.
 *
 * A throw from the handler, a result that is not a Node, or the replacement's ERROR ends it with
 * that new ERROR; a throw drops what that run had sent (R-failure). An INVALIDATE of the branch it
 * follows retracts the output and changes no selection, and never calls the handler. A restored
 * catchError that had switched follows its replacement, and the handler is not called again; one
 * that deactivated has forgotten that it switched.
 *
 * @param handler - Gives the replacement Node for the source's error, or a `define()` definition
 *   of such a function, which gives the operator a recipe (R-checkpoint). A restorable handler
 *   finds its replacement through `host.find(id)`, never through a node its closure captured.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import type { Node } from "@graphrefly/ts";
 * import { graph } from "@graphrefly/ts/graph";
 * import { catchError, define } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.state("cached", { name: "fallback" });
 * const live = g.state("live");
 * const toFallback = define("toFallback", (_error: unknown, host) => host.find("fallback") as Node<string>);
 * const shown = g.initNode(catchError(toFallback), [live], { name: "shown" });
 * ```
 */
export function catchError<S>(handler: Callback<ErrorHandler<S>>): Operator<S, S> {
	const { fn, ref } = callbackParts("catchError", handler);
	const body = (ctx: Ctx, host: OperatorHost): void => {
		const switched = ctx.state.get<{ switched: boolean }>()?.switched === true;
		ctx.state.set({ switched });
		const followed = ctx.deps[0] as CtxDep;
		if (followed.invalidated) ctx.down([["INVALIDATE"]]);
		const end = followed.terminal;
		if (switched) {
			// The replacement is followed as any input is: its ERROR ends the branch without that
			// wave's DATA (O-common@2).
			if (end?.kind === "error") {
				ctx.down([["ERROR", end.error]]);
				return;
			}
			sendArrays(ctx, followed.waves);
			if (end?.kind === "complete") ctx.down([["COMPLETE"]]);
			return;
		}
		// The source's DATA of its ERROR's wave is sent first (O-catchError@1).
		sendArrays(ctx, followed.waves);
		if (end?.kind === "complete") {
			ctx.down([["COMPLETE"]]);
			return;
		}
		if (end?.kind !== "error") return;
		const next = fn(end.error, host);
		if (!(next instanceof Node))
			throw new TypeError(`catchError: the handler gave ${String(next)}, which is not a Node`);
		const g = graphOfHost(host);
		const id = host.id?.();
		if (g === undefined || id === undefined) {
			const released = releasedIdOfHost(host);
			throw new Error(
				released === undefined
					? "catchError: its node must be registered in a graph, which keeps its replacement under its id"
					: `catchError: its node '${released}' was released from its graph, which no longer keeps its replacement`,
			);
		}
		const slot = `${id}/inner`;
		placeSlot("catchError", g, id, slot, [next as Node<unknown>]);
		ctx.state.set({ switched: true });
		ctx.rewire([g.find(slot) as Node<unknown>]);
	};
	// Its source, or, once it switched, its slot, a computed node.
	admitting(body, ({ id, declared, deps, state, computed }) => {
		const slot = slotId(id, 0);
		const switched = (state as { switched?: unknown } | undefined)?.switched === true;
		return (
			deps.length === 1 && (switched && deps[0] === slot ? computed(slot) : deps[0] === declared[0])
		);
	});
	return {
		factory: "catchError",
		inputs: 1,
		...(ref === undefined ? {} : { recipe: { ref: "catchError", config: { handler: ref } } }),
		opts: { complete: "manual", error: "manual", invalidate: "manual" },
		checkId: innerSlotCheck("catchError"),
		// Its slot follows nothing once it deactivates: the next lifetime has not switched.
		setup: (_ctx, host) => freeSlotsAtClose("catchError", host, (id) => [`${id}/inner`]),
		body,
	};
}

/** What retry and repeat share: the inner, its dependencies and the name. */
interface OwnedOptions<T> {
	/** The inner: an operator, built at `<name>/inner` over `deps` and renewed for each attempt. */
	readonly of: Operator<unknown, T>;
	/** The inner's dependencies, which the owner holds too; one at least. */
	readonly deps: readonly Node<unknown>[];
	/**
	 * A recipe for the inner when its operator carries none (a callback without a definition): with
	 * one on the inner, the owner carries its recipe too and a checkpoint can restore both.
	 */
	readonly recipe?: unknown;
	readonly name?: string;
}

/** Options for {@link retry}: the inner and the retry policy. */
export interface RetryOptions<T> extends OwnedOptions<T>, Partial<RestartRetry> {}

/** Options for {@link repeat}: the inner, the rounds and an optional retry policy. */
export interface RepeatOptions<T> extends OwnedOptions<T> {
	/** How many times the inner may complete in all, the first round included: a positive integer. */
	readonly rounds: number;
	/** Within a round, an ERROR is retried as retry does, each round with a fresh attempt budget. */
	readonly retry?: RestartRetry;
}

function owned<T>(
	graph: Graph,
	factory: string,
	opts: OwnedOptions<T>,
	rounds: number,
	retry: RestartRetry | undefined,
): Restartable<T> {
	if (opts.deps.length === 0)
		throw new RangeError(`${factory}: its inner has one dependency at least`);
	const name = moduleName(graph, opts.name, factory);
	return ownedInner<T>(graph, name, opts.deps, {
		rounds,
		retry,
		// The inner operator's inputs and ids, checked before any node is built.
		check: (innerName) => {
			checkOperatorInputs(opts.of, opts.deps);
			opts.of.checkId?.(innerName, hostOfGraph(graph));
		},
		inner: (deps, innerName) =>
			graph.initNode(opts.of, deps, {
				name: innerName,
				...(opts.recipe !== undefined ? { recipe: opts.recipe } : {}),
			}),
	});
}

/**
 * retry: start the inner again when it ends with an ERROR, after the policy's delay, while
 * attempts are left (O-retry@1). `maxAttempts` counts every attempt, the first included (default
 * 1, no retry); after attempt n failed the next waits min(initialMs * factor^(n-1), maxMs). DATA
 * already sent stays sent. It is the restart owner and inner (R-restart@3): the inner is `of` over
 * `deps` at `<name>/inner`, and each attempt is a new instance of it, which runs on what its
 * dependencies hold then.
 *
 * An INVALIDATE of the running inner retracts the output and keeps the attempt and the budget;
 * while a retry waits, an INVALIDATE of a dependency retracts it and keeps the pending attempt.
 * A checkpoint keeps the attempts used; a restored retry that was waiting waits its delay again in
 * full, for the same attempt.
 *
 * @param graph - The graph the owner, its inner and its restart state are built in.
 * @param opts - The inner `of` and its `deps`, the policy, and `name`, `recipe`.
 * @returns The owner, its inner and its restart state.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { map, retry } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const url = g.state("/a");
 * const fetched = retry(g, { of: map((u: string) => u), deps: [url], maxAttempts: 3, initialMs: 100 });
 * ```
 */
export function retry<T>(graph: Graph, opts: RetryOptions<T>): Restartable<T> {
	const { maxAttempts = 1, initialMs, factor, maxMs } = opts;
	return owned(graph, "retry", opts, 1, {
		maxAttempts,
		...(initialMs === undefined ? {} : { initialMs }),
		...(factor === undefined ? {} : { factor }),
		...(maxMs === undefined ? {} : { maxMs }),
	});
}

/**
 * repeat: start the inner again when it completes normally, until `rounds` are used (O-repeat@1).
 * `rounds` is a positive integer and counts every round, the first included. With a `retry`
 * policy an ERROR is retried as retry does, each round with a fresh attempt budget, counted apart
 * from the rounds. DATA already sent stays sent. It is the restart owner and inner (R-restart@3):
 * each round is a new instance of `of`, which runs on what its dependencies hold then.
 *
 * An INVALIDATE of the running inner retracts the output and keeps the round; only a normal
 * COMPLETE advances it. A checkpoint keeps the rounds completed and the attempts used.
 *
 * @param graph - The graph the owner, its inner and its restart state are built in.
 * @param opts - The inner `of` and its `deps`, `rounds`, an optional `retry` policy, and
 *   `name`, `recipe`.
 * @returns The owner, its inner and its restart state.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { repeat, take } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const ticks = g.state(0);
 * const thrice = repeat(g, { of: take<number>(2), deps: [ticks], rounds: 3 });
 * ```
 */
export function repeat<T>(graph: Graph, opts: RepeatOptions<T>): Restartable<T> {
	if (!Number.isInteger(opts.rounds) || opts.rounds < 1)
		throw new RangeError(`repeat: rounds is a positive integer (got ${opts.rounds})`);
	return owned(graph, "repeat", opts, opts.rounds, opts.retry);
}
