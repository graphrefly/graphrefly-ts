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
 * released inner in the graph's topology or in a checkpoint. When the operator deactivates, its
 * lifetime's cleanup frees every slot the same way (its next lifetime holds none). A slot is made
 * only by the operator, after every project call of the run returned (a run that throws changes no
 * slot); an id another node holds is refused when the operator is built, or ends it with an ERROR
 * naming the slot. The graph releases the slots with the operator (a topology group release).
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
import { Node, nodeDefinition, type OperatorHost, StateNode } from "../node/node.js";
import type { Message } from "../protocol/messages.js";
import { adoptOwnedId, type Graph, graphOfHost, releasedIdOfHost } from "./graph.js";
import { admitting, type Callback, callbackParts, type Operator } from "./operators.js";

/**
 * Project an outer value to the inner Node to follow (O-common@2: any other result is the
 * operator's ERROR). It is given the host of the graph the operator runs in, in which it may build
 * an inner of its own and find a registered node by id (`host.find(id)`). A project that must be
 * restorable (a `define()` definition) finds its nodes through `host.find(id)` and must not capture
 * graph nodes in its closure: a restored operator runs in the restored graph, and `host.find`
 * finds them there.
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

/** @internal The slot at position k of the operator node `id`: `<id>/inner`, `<id>/inner1`, ... */
export const slotId = (id: string, k: number): string => `${id}/inner${k === 0 ? "" : k}`;

/** Whether `node` is an inner slot: a computed node carrying the slot's recipe. */
function isInnerSlot(node: Node<unknown>): boolean {
	if (node instanceof StateNode) return false;
	const recipe = nodeDefinition(node).recipe as { ref?: unknown } | undefined;
	return recipe?.ref === INNER_REF;
}

/** Refuse a slot id that a node the operator did not make holds (graphrefly-ts:D193 (1)). */
function assertSlotFree(factory: string, slot: string, node: Node<unknown> | undefined): void {
	if (node !== undefined && !isInnerSlot(node))
		throw new Error(
			`${factory}: its inner slot id '${slot}' is held by a node it did not make (graphrefly-ts:D193 (1))`,
		);
}

/** @internal The build check of an operator that keeps its inner at `<id>/inner` first. */
export function innerSlotCheck(factory: string): (id: string, host: OperatorHost) => void {
	return (id, host) => {
		const slot = slotId(id, 0);
		assertSlotFree(factory, slot, host.find(slot));
	};
}

/**
 * @internal Make or replace the slot `slot` of operator node `id` to follow `next` (or nothing),
 * after checking that no node the operator did not make holds it. A slot it makes is released with
 * the operator (adoptOwnedNode).
 */
export function placeSlot(
	factory: string,
	g: Graph,
	id: string,
	slot: string,
	next: readonly Node<unknown>[],
): void {
	const existing = g.find(slot);
	assertSlotFree(factory, slot, existing);
	const recipe = { ref: INNER_REF };
	if (existing !== undefined) g.replace(slot, next, relay, { recipe });
	else g.node([...next], relay, { name: slot, factory: "inner", recipe });
	adoptOwnedId(g, id, slot);
}

/** @internal The operator node id of an inner slot id `<id>/inner<N>`, or undefined. */
export function slotOwnerId(slot: string): string | undefined {
	return /^([\s\S]*)\/inner\d*$/.exec(slot)?.[1];
}

/**
 * @internal The lifetime cleanup of an operator with inner slots: the slots it held follow nothing
 * once it deactivates, since its next lifetime starts holding none (its private state is gone).
 * The slots exist at `<id>/inner`, `<id>/inner1`, ... with no gap.
 */
export function freeSlotsAtClose(
	factory: string,
	host: OperatorHost,
	slots: (id: string) => readonly string[] | "all",
): () => void {
	return () => {
		const g = graphOfHost(host);
		const id = host.id?.();
		if (g === undefined || id === undefined) return;
		const listed = slots(id);
		const each = listed === "all" ? allSlots(g, id) : listed;
		for (const slot of each) {
			const node = g.find(slot);
			if (node === undefined || !isInnerSlot(node) || nodeDefinition(node).deps.length === 0)
				continue;
			placeSlot(factory, g, id, slot, []);
		}
	};
}

function allSlots(g: Graph, id: string): string[] {
	const out: string[] = [];
	for (let k = 0; g.find(slotId(id, k)) !== undefined; k += 1) out.push(slotId(id, k));
	return out;
}

/** The graph and graph id the operator keeps its inner slots under. */
function slotsOf(factory: string, host: OperatorHost): { g: Graph; id: string } {
	const g = graphOfHost(host);
	const id = host.id?.();
	if (g === undefined || id === undefined) {
		const released = releasedIdOfHost(host);
		throw new Error(
			released === undefined
				? `${factory}: its node must be registered in a graph, which keeps its inners under its id`
				: `${factory}: its node '${released}' was released from its graph, which no longer keeps its inners`,
		);
	}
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
			const { g, id } = slotsOf(factory, host);
			for (const slot of gone) placeSlot(factory, g, id, slot, []);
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
		// A placement is only noted here, and made once every project call of the run has returned:
		// a run that throws changes no slot (R-failure).
		const place = (k: number, next: Node<unknown>): string => {
			const { g, id } = slotsOf(factory, host);
			const slot = slotId(id, k);
			assertSlotFree(factory, slot, g.find(slot));
			placed.set(slot, next);
			return slot;
		};
		const makePlacements = () => {
			if (placed.size === 0) return;
			const { g, id } = slotsOf(factory, host);
			for (const [slot, next] of placed) placeSlot(factory, g, id, slot, [next]);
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

		makePlacements();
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
	// Its outer, then slots, each once, at a position it has and a computed node. The slots its state
	// holds are not compared: a refused rewire, as to an inner that depends on the operator, leaves
	// the state ahead of the dependencies.
	admitting(body, ({ id, declared, deps: [outer, ...slots], computed }) => {
		return (
			outer === declared[0] &&
			new Set(slots).size === slots.length &&
			slots.every((slot) => {
				const k = Number(slot.slice(slotId(id, 0).length));
				return k < bound && slot === slotId(id, k) && computed(slot);
			})
		);
	});
	return {
		factory,
		inputs: 1,
		...(ref === undefined ? {} : { recipe: { ref: factory, config: { project: ref, ...config } } }),
		opts: { complete: "manual", error: "manual", invalidate: "manual" },
		checkId: innerSlotCheck(factory),
		// Its slots follow nothing once it deactivates: the next lifetime holds none.
		setup: (_ctx, host) => freeSlotsAtClose(factory, host, () => "all"),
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
 *   function, which gives the operator a recipe (R-checkpoint). A restorable project finds its
 *   nodes through `host.find(id)`, never through nodes its closure captured.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import type { Node } from "@graphrefly/ts";
 * import { graph } from "@graphrefly/ts/graph";
 * import { define, switchMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.state("A", { name: "a" });
 * g.state("B", { name: "b" });
 * const tab = g.state<"a" | "b">("a");
 * // Restorable: the project finds the tab's node by id in the graph the operator runs in.
 * const pick = define("pickTab", (t: "a" | "b", host) => host.find(t) as Node<string>);
 * const view = g.initNode(switchMap(pick), [tab], { name: "view" });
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
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one; a
 *   restorable project finds its nodes through `host.find(id)`, never through captured nodes.
 * @param opts - `concurrent`: the capacity, a positive integer; none is no bound.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import type { Node } from "@graphrefly/ts";
 * import { graph } from "@graphrefly/ts/graph";
 * import { define, mergeMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.state(1, { name: "a" });
 * g.state(2, { name: "b" });
 * const pick = g.state<"a" | "b">("a");
 * const feed = define("feed", (k: "a" | "b", host) => host.find(k) as Node<number>);
 * const all = g.initNode(mergeMap(feed, { concurrent: 2 }), [pick], { name: "all" });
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
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one; a
 *   restorable project finds its nodes through `host.find(id)`, never through captured nodes.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import type { Node } from "@graphrefly/ts";
 * import { graph } from "@graphrefly/ts/graph";
 * import { concatMap, define } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.state(1, { name: "a" });
 * g.state(2, { name: "b" });
 * const next = g.state<"a" | "b">("a");
 * const job = define("job", (k: "a" | "b", host) => host.find(k) as Node<number>);
 * const inTurn = g.initNode(concatMap(job), [next], { name: "inTurn" });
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
 * @param project - Gives the inner Node for an outer value, or a `define()` definition of one; a
 *   restorable project finds its nodes through `host.find(id)`, never through captured nodes.
 * @returns An operator over one outer node.
 * @category operators
 * @example
 * ```ts
 * import type { Node } from "@graphrefly/ts";
 * import { graph } from "@graphrefly/ts/graph";
 * import { define, exhaustMap } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.state(1, { name: "a" });
 * g.state(2, { name: "b" });
 * const click = g.state<"a" | "b">("a");
 * const run = define("run", (k: "a" | "b", host) => host.find(k) as Node<number>);
 * const busy = g.initNode(exhaustMap(run), [click], { name: "busy" });
 * ```
 */
export function exhaustMap<TIn, TOut>(project: Callback<Project<TIn, TOut>>): Operator<TIn, TOut> {
	return higherOrder("exhaustMap", "exhaust", project, 1);
}
