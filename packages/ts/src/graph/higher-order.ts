/**
 * Higher-order operators: switchMap, mergeMap, concatMap and exhaustMap (graphrefly-ts:D191 (4)).
 *
 * Written from the active root contracts O-switchMap@1, O-mergeMap@1, O-concatMap@1 and
 * O-exhaustMap@1 and the common reading O-common@2, following reference/operators/higher-order.mjs
 * at the pinned root commit. One body in four modes:
 *
 *   outer ──► id ◄── id/inner, id/inner1, ... ◄── (the node each inner follows)
 *
 * project(value) returns the inner Node to follow; any other result is the operator's ERROR, as a
 * throw of project is (O-common@2). The operator keeps each inner it holds at a fixed path of its
 * graph, `<id>/inner<N>`: a node that relays the followed node's DATA, built the first time and
 * given the next one to follow by replace (graphrefly-ts:D193 (1)), since the kernel deletes no
 * node. Its dependencies are its outer and the inner slots it holds: one ctx.rewire, asked for in
 * the run and made after the wave (R-request-order), so what an inner holds when it is attached
 * arrives as a wave of its own. No node is released: a slot it no longer holds stays in the graph,
 * inactive, and is replaced to follow nothing until it is used again, so it keeps no ended or
 * released inner in the graph's topology or in a checkpoint.
 *
 *   switch   holds the inner of the latest outer value. The new selection is applied first: what
 *            the inner it supersedes delivers in that wave, DATA or ERROR, is not sent; its
 *            INVALIDATE still retracts. An outer INVALIDATE releases the selection, also one that
 *            came while the graph was saved. A value that projects to the node it follows
 *            supersedes nothing.
 *   merge    holds up to `concurrent` inners; further outer values wait in order, unprojected.
 *   concat   merge with a capacity of one.
 *   exhaust  holds one inner and drops the outer values that arrive while it does.
 *
 * In a run the held inners' DATA goes out first and the slots of those that ended are freed; then
 * outer values are admitted. After the outer's COMPLETE the operator ends when it holds no inner,
 * which also means that no value waits. An ERROR of the outer or of a held inner ends it without
 * that wave's DATA and without calling project (O-common@2); a switch, in the wave of its selected
 * inner's ERROR, calls project for the last outer value, since only the result says whether that
 * inner is superseded.
 *
 * Policies: manual COMPLETE (an inner's COMPLETE frees a slot, and the outer's alone ends
 * nothing), manual ERROR (a superseded inner's ERROR is not the operator's) and manual INVALIDATE
 * (an outer INVALIDATE releases a switch's selection); every input's INVALIDATE retracts the
 * output. What a run that throws had sent is dropped by the kernel (R-failure).
 *
 * The private state is JSON (the slot ids held, the waiting values, whether the outer completed),
 * and each slot carries its recipe, so a checkpoint keeps the inners' identities and a restore
 * builds them again without calling project (R-checkpoint).
 */

import type { Ctx, CtxDep, NodeFn } from "../ctx/types.js";
import { Node, nodeDefinition, type OperatorHost } from "../node/node.js";
import { errorPayload, type Message } from "../protocol/messages.js";
import { eachInputArray } from "./each-input-array.js";
import { type Graph, graphOfHost } from "./graph.js";
import { type Callback, callbackParts, initNode, type Operator } from "./operators.js";
import { fromAsyncIter, fromIter, fromPromise, type NodeInput, of } from "./sources.js";

/**
 * Project an outer value to the inner Node to follow (O-common@2: any other result is the
 * operator's ERROR). It is given the host of the operator's graph, in which it may build an inner
 * of its own.
 */
export type Project<TIn, TOut> = (value: TIn, host: OperatorHost) => Node<TOut>;

type Mode = "switch" | "merge" | "exhaust";

/** Options for {@link mergeMap}. */
export interface MergeMapOptions {
	/**
	 * The capacity: how many inners it holds at once, a positive integer. `undefined` or
	 * `Infinity` is no bound; with one, outer values beyond it wait in order, unprojected, and are
	 * projected when admitted (O-mergeMap@1).
	 */
	readonly concurrent?: number;
}

/** The operator's private state: the inner slots it holds, the waiting outer values, the outer's end. */
interface HigherOrderState {
	inners: string[];
	queue: unknown[];
	sourceDone: boolean;
}

/** @internal An inner slot's ref in a recipe, and the function it is built with. */
export const INNER_REF = "higherOrder.inner";

/** @internal An inner slot's function: it sends its one dependency's DATA, array by array. */
export const relay: NodeFn = (ctx) => {
	const followed = ctx.deps[0]; // a free slot follows nothing
	if (followed === undefined) return;
	for (const w of followed.waves) if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", v]));
};

/** The slot at position k of the operator node `id`: `<id>/inner`, `<id>/inner1`, ... */
const slotId = (id: string, k: number): string => `${id}/inner${k === 0 ? "" : k}`;

/** The graph and graph id the operator keeps its inner slots under. */
function slotsOf(factory: string, host: OperatorHost): { g: Graph; id: string } {
	const g = graphOfHost(host);
	const id = host.id?.();
	if (g === undefined || id === undefined)
		throw new Error(
			`${factory}: its node must be registered in a graph, which keeps its inners under its id`,
		);
	return { g, id };
}

/** O-common@2: project's result must be a Node. */
function nodeOf(factory: string, result: unknown): Node<unknown> {
	if (!(result instanceof Node))
		throw new TypeError(`${factory}: project gave ${String(result)}, which is not a Node`);
	return result;
}

function capacityOf(factory: string, concurrent: number | undefined): number {
	if (concurrent === undefined || concurrent === Number.POSITIVE_INFINITY)
		return Number.POSITIVE_INFINITY;
	if (!Number.isInteger(concurrent) || concurrent < 1)
		throw new RangeError(`${factory}: concurrent must be a positive integer or Infinity`);
	return concurrent;
}

/** The shared body (reference/operators/higher-order.mjs `operator`). */
function higherOrder<TIn, TOut>(
	factory: string,
	mode: Mode,
	project: Callback<Project<TIn, TOut>>,
	bound: number,
	config: Record<string, number | null> = {},
): Operator<TIn, TOut> {
	const { fn: projectFn, ref } = callbackParts(factory, project);
	const body = (ctx: Ctx, host: OperatorHost): void => {
		const st = ctx.state.get<HigherOrderState>() ?? { inners: [], queue: [], sourceDone: false };
		const source = ctx.deps[0] as CtxDep;
		let inners = st.inners;
		let queue = st.queue;
		let changed = false;
		const values = source.waves.flat() as TIn[];
		const placed = new Map<string, Node<unknown>>();

		if (ctx.deps.some((d) => d.invalidated)) ctx.down([["INVALIDATE"]]);
		// A slot it no longer holds is replaced to follow nothing, so that it keeps no hold on an
		// inner that has ended or been released: the kernel deletes no node, and a slot that kept
		// following such an inner would keep it in the graph's topology and in a checkpoint.
		const free = (kept: readonly string[]) => {
			const gone = st.inners.filter((slot) => !kept.includes(slot) && !placed.has(slot));
			if (gone.length === 0) return;
			const { g } = slotsOf(factory, host);
			for (const slot of gone) g.replace(slot, [], relay, { recipe: { ref: INNER_REF } });
		};
		if (source.terminal?.kind === "error") {
			free([]);
			ctx.down([["ERROR", source.terminal.error]]);
			return;
		}

		// What each held slot follows. A slot given a node in this run is replaced only after the
		// wave (R-request-order), so this run's placements are read from here.
		const follows = (slot: string): Node<unknown> | undefined => {
			const now = placed.get(slot);
			if (now !== undefined) return now;
			const node = slotsOf(factory, host).g.find(slot);
			return node === undefined ? undefined : nodeDefinition(node).deps[0];
		};
		const holds = (next: Node<unknown>) => inners.some((slot) => follows(slot) === next);
		const project = (v: TIn) => nodeOf(factory, projectFn(v, host));
		const place = (k: number, next: Node<unknown>): string => {
			const { g, id } = slotsOf(factory, host);
			const slot = slotId(id, k);
			const recipe = { ref: INNER_REF };
			if (g.find(slot) === undefined)
				g.node([next], relay, { name: slot, factory: "inner", recipe });
			else g.replace(slot, [next], relay, { recipe });
			placed.set(slot, next);
			return slot;
		};

		// switch: the selection is settled before anything of the held inner is sent.
		let selected: Node<unknown> | undefined;
		if (mode === "switch") {
			// A restored switch's first run (ctx.seed): an outer that holds no value now was
			// invalidated while the graph was saved, which releases the selection too. The output
			// stays (R-checkpoint).
			if (source.invalidated || (ctx.seed !== undefined && !source.has)) {
				changed = inners.length > 0;
				inners = [];
			}
			if (values.length > 0) {
				const next = project(values[values.length - 1] as TIn);
				if (!holds(next)) selected = next;
			}
			if (selected !== undefined) inners = [];
		}

		// The held inners, in the order they were accepted: an ERROR ends the operator, DATA goes
		// out, and one that ended frees its slot.
		const held = inners
			.map((slot) => ctx.deps.find((d) => d.id === slot))
			.filter((d): d is CtxDep => d !== undefined);
		const error = held.find((d) => d.terminal?.kind === "error")?.terminal;
		if (error?.kind === "error") {
			free([]);
			ctx.down([["ERROR", error.error]]);
			return;
		}
		for (const d of held)
			for (const w of d.waves) if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", v]));
		const ended = new Set(held.filter((d) => d.terminal !== undefined).map((d) => d.id));
		if (ended.size > 0) {
			inners = inners.filter((slot) => !ended.has(slot));
			changed = true;
		}

		if (selected !== undefined) {
			inners = [place(0, selected)];
			changed = true;
		} else if (mode === "exhaust") {
			if (inners.length === 0 && values.length > 0) queue = [values[0]];
		} else if (mode === "merge") {
			queue = [...queue, ...values];
		}
		while (queue.length > 0 && inners.length < bound) {
			const next = project(queue[0] as TIn);
			queue = queue.slice(1);
			if (holds(next)) continue;
			// The first slot not held. One whose inner ended in this wave is free; replacing it
			// sends the operator its new value, and the rewire below keeps it in place.
			const { id } = slotsOf(factory, host);
			const taken = new Set(inners);
			let k = 0;
			while (taken.has(slotId(id, k))) k += 1;
			inners = [...inners, place(k, next)];
			changed = true;
		}

		const sourceDone = st.sourceDone || source.terminal !== undefined;
		ctx.state.set<HigherOrderState>({ inners, queue, sourceDone });
		if (changed) {
			const g = inners.length > 0 ? slotsOf(factory, host).g : undefined;
			ctx.rewire([
				host.deps[0] as Node<unknown>,
				...inners.map((slot) => g?.find(slot) as Node<unknown>),
			]);
		}
		free(inners); // after the rewire, which releases those slots first
		// A waiting value implies a held inner.
		if (sourceDone && inners.length === 0) ctx.down([["COMPLETE"]]);
	};
	return {
		factory,
		inputs: 1,
		...(ref === undefined ? {} : { recipe: { ref: factory, config: { project: ref, ...config } } }),
		opts: { complete: "manual", error: "manual", invalidate: "manual" },
		body,
	};
}

/**
 * switchMap: follow the inner Node that `project` returns for the latest outer value, releasing
 * the one before it, and send the selected inner's DATA (O-switchMap@1). After the outer's
 * COMPLETE it ends when the selected inner ends, or at once when none is selected. An inner's
 * ERROR, the outer's ERROR, a throw from project or a result that is not a Node ends it with ERROR.
 *
 * Only the last outer value of a wave is projected, and the new selection is applied first: what
 * the superseded inner delivers in that wave is not sent, though its INVALIDATE still retracts. An
 * outer value that projects to the node already followed supersedes nothing. An outer INVALIDATE
 * retracts the output and releases the selection; the selected inner's INVALIDATE retracts it and
 * the inner stays attached.
 *
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of such a
 *   function, which gives the operator a recipe (R-checkpoint).
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { switchMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const tabs = { a: g.state("A"), b: g.state("B") };
 * const tab = g.state<"a" | "b">("a");
 * const view = g.initNode(switchMap((t: "a" | "b") => tabs[t]), [tab], { name: "view" });
 * ```
 */
export function switchMap<TIn, TOut>(project: Callback<Project<TIn, TOut>>): Operator<TIn, TOut> {
	return higherOrder("switchMap", "switch", project, 1);
}

/**
 * mergeMap: project every outer value to an inner Node and send the DATA of every inner it holds
 * (O-mergeMap@1). An outer value that projects to a node it already holds adds no inner and takes
 * no slot. With a capacity (`concurrent`), outer values beyond it wait in order, unprojected, and
 * are projected only when admitted. After the outer's COMPLETE it ends when the accepted work is
 * done. An inner's ERROR, the outer's ERROR, a throw from project or a result that is not a Node
 * ends it with ERROR; of two inners that end with ERROR in one wave, the one accepted first gives
 * it.
 *
 * In a run it first sends the DATA of the inners it holds and frees the slots of those that ended,
 * then admits outer values in order. An outer INVALIDATE retracts the output; held inners keep
 * running and waiting values stay. An inner's INVALIDATE retracts the output and the inner keeps
 * its slot.
 *
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one.
 * @param opts - `concurrent`: the capacity, a positive integer; none is no bound.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { mergeMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const feeds = { a: g.state(1), b: g.state(2) };
 * const pick = g.state<"a" | "b">("a");
 * const all = g.initNode(mergeMap((k: "a" | "b") => feeds[k], { concurrent: 2 }), [pick], {
 *   name: "all",
 * });
 * ```
 */
export function mergeMap<TIn, TOut>(
	project: Callback<Project<TIn, TOut>>,
	opts: MergeMapOptions = {},
): Operator<TIn, TOut> {
	const bound = capacityOf("mergeMap", opts.concurrent);
	return higherOrder("mergeMap", "merge", project, bound, {
		concurrent: bound === Number.POSITIVE_INFINITY ? null : bound, // JSON has no Infinity
	});
}

/**
 * concatMap: hold one inner at a time (O-concatMap@1). It projects an outer value when no inner is
 * held, and keeps later outer values in order, unprojected, until the held inner ends. After the
 * outer's COMPLETE it ends when the accepted work is done. An inner's ERROR, the outer's ERROR, a
 * throw from project or a result that is not a Node ends it with ERROR.
 *
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { concatMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const jobs = { a: g.state(1), b: g.state(2) };
 * const next = g.state<"a" | "b">("a");
 * const inTurn = g.initNode(concatMap((k: "a" | "b") => jobs[k]), [next], { name: "inTurn" });
 * ```
 */
export function concatMap<TIn, TOut>(project: Callback<Project<TIn, TOut>>): Operator<TIn, TOut> {
	return higherOrder("concatMap", "merge", project, 1);
}

/**
 * exhaustMap: project an outer value only when it holds no inner, and ignore outer values that
 * arrive while one is held (O-exhaustMap@1). After the outer's COMPLETE it ends when the held inner
 * ends, or at once when none is held. An inner's ERROR, the outer's ERROR, a throw from project or
 * a result that is not a Node ends it with ERROR.
 *
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { exhaustMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const runs = { a: g.state(1), b: g.state(2) };
 * const click = g.state<"a" | "b">("a");
 * const busy = g.initNode(exhaustMap((k: "a" | "b") => runs[k]), [click], { name: "busy" });
 * ```
 */
export function exhaustMap<TIn, TOut>(project: Callback<Project<TIn, TOut>>): Operator<TIn, TOut> {
	return higherOrder("exhaustMap", "exhaust", project, 1);
}

function fromAnyInCtx<T>(host: OperatorHost, input: NodeInput<T>): Node<unknown> {
	if (isNode(input)) return input as Node<unknown>;
	const make = (op: Operator<never, T>) => initNode(host, op, []) as Node<unknown>;
	if (isThenable(input)) return make(fromPromise(input as PromiseLike<T>));
	if (input !== null && input !== undefined) {
		const candidate = input as {
			[Symbol.asyncIterator]?: unknown;
			[Symbol.iterator]?: unknown;
		};
		if (typeof candidate[Symbol.asyncIterator] === "function") {
			return make(fromAsyncIter(input as AsyncIterable<T>));
		}
		if (typeof candidate[Symbol.iterator] === "function") {
			return make(fromIter(input as Iterable<T>));
		}
	}
	return make(of(input as T));
}

function isNode(x: unknown): x is Node {
	return (
		x != null &&
		typeof x === "object" &&
		"cache" in x &&
		typeof (x as Node).subscribe === "function"
	);
}

function isThenable(x: unknown): x is PromiseLike<unknown> {
	return x != null && typeof (x as PromiseLike<unknown>).then === "function";
}

/** Per-node bookkeeping for {@link repeat}: the round index + the current live inner. */
interface RepeatState {
	started: boolean;
	round: number;
	inner: Node<unknown> | null;
}

/**
 * repeat: play a source `count` times in sequence (RxJS `repeat`). A DEPLESS self-driving operator
 * (Operator<never, S>, instantiate via `g.initNode(repeat(factory, count), [])`) — NOT a dep-operator.
 *
 * It takes a `factory: () => NodeInput<S>` (a RECIPE), not a source Node, because GraphReFly Nodes
 * are HOT/shared (multicast + cache): re-subscribing the SAME node replays its cache, it does not
 * re-RUN the source. RxJS `repeat` re-subscribes the COLD source = a fresh subscription each round;
 * the GraphReFly analogue is a fresh node per round → a factory. (A `repeat(count)`-over-a-Node
 * shape remains deferred: D47's no-net-change-is-a-no-op makes
 * `rewire away(S)+rewire to(S)` on the SAME boundary cancel out. D115 keeps the model to
 * ordinary unsubscribe plus a later subscribe, so same-node repeat needs a separate future design.)
 *
 * Mechanism (reuses the D47 self-rewire substrate, like the *Map family; NOT an internal subscribe,
 * D45): on activation it mints round 0's inner via `ctx.rewire.rewire to`; each round's inner DATA
 * is forwarded; on the inner's COMPLETE (the manual COMPLETE policy)
 * it rewire away's the finished inner and, if rounds remain, rewire to's a FRESH `factory()` inner (a
 * distinct node → a real net change, not the no-op same-node case); after the last round it emits
 * COMPLETE. An inner ERROR auto-forwards (the auto ERROR policy → repeat errors). The body is
 * SELF-CATCHING (D30) and re-supplied on every rewire. The factory MUST mint a FRESH node per call
 * (a factory returning the same Node makes rewire away+rewire to a net-zero no-op → repeat wedges).
 * @param factory - factory value used by the helper.
 * @param count - count value used by the helper.
 * @returns A `Operator<never, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { repeat } from "@graphrefly/ts/operators";
 * ```
 */
export function repeat<S>(factory: () => NodeInput<S>, count: number): Operator<never, S> {
	if (!Number.isInteger(count) || count < 1) {
		throw new RangeError(`repeat: count must be a positive integer (got ${count})`);
	}
	const body = (ctx: Ctx, host: OperatorHost): void => {
		try {
			const st = (ctx.state.get<RepeatState>() ?? {
				started: false,
				round: 0,
				inner: null,
			}) as RepeatState;
			// 1. forward the current inner's DATA this wave (the inner is the sole dep once wired).
			for (let i = 0; i < ctx.deps.length; i++)
				eachInputArray(ctx, i, (v, out) => {
					out.push(["DATA", v]);
				});
			// 2. activation: mint round 0's inner.
			if (!st.started) {
				st.started = true;
				st.round = 0;
				const inner = fromAnyInCtx(host, factory());
				st.inner = inner;
				ctx.state.set(st);
				ctx.rewire([inner]);
				return;
			}
			// 3. inner COMPLETE → next round or terminal COMPLETE.
			if (st.inner !== null && ctx.deps[0].terminal?.kind === "complete") {
				if (st.round + 1 < count) {
					st.round += 1;
					const next = fromAnyInCtx(host, factory());
					st.inner = next;
					ctx.state.set(st);
					ctx.rewire([next]); // the finished round's inner is released
				} else {
					st.inner = null;
					ctx.state.set(st);
					ctx.rewire([]);
					ctx.down([["COMPLETE"]]);
				}
			}
		} catch (e) {
			ctx.down([["ERROR", errorPayload(e, "repeat threw without a valid error payload")]]); // D30 (self-catch survives rewire)
		}
	};
	return {
		factory: "repeat",
		body,
		opts: { complete: "manual" },
	};
}
