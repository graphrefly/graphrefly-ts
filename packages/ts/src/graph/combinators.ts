/**
 * The combine family (withLatestFrom, zip, concat, race; merge is in operators.ts) and the notifier
 * family (sample, takeUntil, buffer, bufferCount) (graphrefly-ts:D191 (4)).
 *
 * Written from the active root contracts O-withLatestFrom@1, O-zip@2, O-concat@1, O-race@1,
 * O-sample@1, O-takeUntil@1, O-buffer@1 and O-bufferCount@1 and the common reading O-common@2,
 * following reference/operators/{combine,notifier}.mjs. Each is one node whose recipe is in its
 * definition, so a graph that holds one can be captured (R-checkpoint); none takes a callback.
 * What a contract leaves to O-common is what the kernel does under the node's policies. Progress
 * is private state, saved by a checkpoint and dropped when the lifetime closes (R-lifetime).
 *
 * The inputs of each are distinct nodes, refused when the operator is built (O-common@2). DS-20
 * dropped combine: derived is the one latest-value combinator (operators/README.md).
 */

import type { Ctx, CtxDep, DepTerminal } from "../ctx/types.js";
import { graphIdOf, registeredGraphIdOf } from "../node/kernel.js";
import type { Node, OperatorHost } from "../node/node.js";
import type { Message } from "../protocol/messages.js";
import { type Operator, type OperatorInstance, sendArrays } from "./operators.js";

const completed = (d: CtxDep): boolean => d.terminal?.kind === "complete";
const delivered = (d: CtxDep): boolean => d.waves.some((w) => w.length > 0);
const errorOf = (terminal: DepTerminal | undefined): Message | undefined =>
	terminal?.kind === "error" ? ["ERROR", terminal.error] : undefined;

// ── combine ──────────────────────────────────────────────────────────────────────────────────────

/**
 * withLatestFrom(primary, ...secondaries): for each DATA of the primary (the first input), send the
 * list of that value followed by the latest value of each secondary in declared order, one output
 * array for each primary array (O-withLatestFrom@1). A primary occurrence is dropped while any
 * secondary has no value, and a secondary's occurrence alone sends nothing. A value the primary
 * holds at activation is an occurrence; a secondary that delivers in the wave of a primary
 * occurrence gives its final value of that wave.
 *
 * The primary's COMPLETE ends it, after that wave's DATA; a secondary that completed keeps its
 * latest value. An INVALIDATE of either kind of input retracts the output; a secondary's also
 * clears that secondary's latest value, so primary occurrences are dropped until it delivers again.
 *
 * @returns An operator over `[primary, ...secondaries]`, at least one secondary.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { withLatestFrom } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const clicks = g.state(0);
 * const mode = g.state("edit");
 * const tagged = g.initNode(withLatestFrom<number, string>(), [clicks, mode]);
 * ```
 */
export function withLatestFrom<A, B>(): Operator<unknown, readonly [A, B]> {
	return {
		factory: "withLatestFrom",
		minInputs: 2,
		recipe: { ref: "withLatestFrom" },
		// The primary's COMPLETE ends it; a secondary's does not.
		opts: { complete: "manual" },
		body: (ctx) => {
			const [primary, ...secondaries] = ctx.deps as [CtxDep, ...CtxDep[]];
			if (secondaries.every((d) => d.has)) {
				const latest = secondaries.map((d) => d.value);
				for (const w of primary.waves)
					if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", [v, ...latest]]));
			}
			if (completed(primary)) ctx.down([["COMPLETE"]]);
		},
	};
}

/** zip's private state: each input's queue, and whether it completed (O-zip@2). */
interface ZipState {
	queues: unknown[][];
	done: boolean[];
}

/**
 * zip: queue each input's DATA by position and send, in one array, every tuple a run can form,
 * each the list of one item from every input in declared order (O-zip@2). It has no capacity and
 * drops nothing. It ends when an input that has completed has no queued item left, also while
 * another still has items, and its COMPLETE goes in the array of that run's tuples.
 *
 * zip ends itself at the tuple that leaves a completed input with nothing queued, so an ERROR of
 * that wave, or of the snapshot zip activates on, is then not sent. An input that ended with ERROR
 * does not end zip that way: its ERROR ends zip without that run's tuples. An INVALIDATE retracts
 * the output and keeps the queues. An input replaced by a new instance (R-subscription) is no
 * longer counted as completed; what was queued from the old instance stays.
 *
 * @returns An operator over one or more inputs.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { zip } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const pairs = g.initNode(zip<[number, string]>(), [g.state(1), g.state("a")]);
 * ```
 */
export function zip<T extends readonly unknown[]>(): Operator<unknown, T> {
	return {
		factory: "zip",
		minInputs: 1,
		recipe: { ref: "zip" },
		// Manual COMPLETE: it ends when a completed input has nothing queued. Manual ERROR: it reads
		// the DATA of a wave that carries an ERROR to see whether a tuple ends it first.
		opts: { complete: "manual", error: "manual" },
		body: (ctx) => {
			const saved = ctx.state.get<ZipState>() ?? {
				queues: ctx.deps.map(() => []),
				done: ctx.deps.map(() => false),
			};
			const queues = saved.queues.map((q, i) => [...q, ...(ctx.deps[i] as CtxDep).waves.flat()]);
			const done = saved.done.map((was, i) => {
				const d = ctx.deps[i] as CtxDep;
				return (was && !d.replaced) || completed(d);
			});
			const out: Message[] = [];
			while (queues.every((q) => q.length > 0)) out.push(["DATA", queues.map((q) => q.shift())]);
			// No tuple can form after a completed input runs dry.
			const ends = done.some((ended, i) => ended && (queues[i] as unknown[]).length === 0);
			ctx.state.set({ queues, done });
			const error = errorOf(ctx.deps.find((d) => d.terminal?.kind === "error")?.terminal);
			if (error !== undefined && !(ends && out.length > 0)) {
				ctx.down([error]);
				return;
			}
			if (ends) out.push(["COMPLETE"]);
			if (out.length > 0) ctx.down(out);
		},
	};
}

/** The sources a concat follows: their graph ids and the node at each position. */
interface ConcatSources {
	ids(): readonly string[];
	node(index: number): Node<unknown>;
}

/** concat's body over its sources (O-concat@1). Which source it is at is private state. */
function concatOperator<S>(sources: (host: OperatorHost) => ConcatSources): Operator<S, S> {
	return {
		factory: "concat",
		minInputs: 1,
		// Only the current source's COMPLETE moves concat on; the last one's ends it.
		opts: { complete: "manual" },
		body: (ctx, host) => {
			const list = sources(host);
			const current = ctx.deps[0] as CtxDep;
			let index = ctx.state.get<{ index: number }>()?.index ?? 0;
			// A saved position that is not the source it depends on, as in a checkpoint edited by
			// hand, would wait for good or end early.
			if (list.ids()[index] !== current.id)
				throw new TypeError("concat: its saved position is not the source it depends on");
			sendArrays(ctx, current.waves);
			if (completed(current)) {
				index += 1;
				if (index < list.ids().length) ctx.rewire([list.node(index)]);
				else ctx.down([["COMPLETE"]]);
			}
			ctx.state.set({ index });
		},
	};
}

/**
 * concat: follow one source at a time, in the order given, and complete when the last one does
 * (O-concat@1). concat depends on one source at a time: the node's declared dependency is the
 * first source, and when the current one completes, concat makes the next its one dependency
 * (`ctx.rewire`, R-request-order), so what that source holds arrives as a wave of its own. What a
 * later source sent before its turn is not replayed, and one that has already completed is passed
 * in turn. Only the current source's terminal reaches concat: its ERROR ends concat, and its
 * INVALIDATE retracts the output.
 *
 * The recipe names the sources by their graph ids; a concat over a source its graph has not
 * registered carries none and is local-only.
 *
 * @returns An operator over one or more sources, given as `g.initNode(concat(), [a, b, c])`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { concat } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const first = g.state(1, { name: "first" });
 * const second = g.state(2, { name: "second" });
 * const both = g.initNode(concat<number>(), [first, second]);
 * ```
 */
export function concat<S>(): Operator<S, S> {
	const op = concatOperator<S>((host) => ({
		ids: () => host.deps.map(graphIdOf),
		node: (index) => host.deps[index] as Node<unknown>,
	}));
	return {
		...op,
		declare: (inputs): OperatorInstance => {
			const ids = inputs.map(registeredGraphIdOf);
			const first = inputs.slice(0, 1);
			return ids.every((id) => id !== undefined)
				? { deps: first, recipe: { ref: "concat", config: { sources: ids as string[] } } }
				: { deps: first };
		},
	};
}

/**
 * @internal A concat restored from a recipe over the sources named by `ids`, found by `find` when
 * concat moves to them: they may be rebuilt after concat itself at a restore.
 */
export function concatOf<S>(
	ids: readonly string[],
	find: (id: string) => Node<unknown> | undefined,
): Operator<S, S> {
	const sources = [...ids]; // its own copy: the recipe's list is the definition's to keep
	return concatOperator<S>(() => ({
		ids: () => sources,
		node: (index) => {
			const id = sources[index] as string;
			const node = find(id);
			if (node === undefined) throw new RangeError(`concat: its source ${id} does not exist`);
			return node;
		},
	}));
}

/**
 * race: select the first input to deliver DATA or a terminal, then release the others and follow
 * the one selected: its arrays, and its terminal (O-race@1). When several are eligible in one wave
 * the first in declared order is selected, and what the others deliver in that wave, an ERROR
 * included, is not sent. An input that lost does not end race, and one that has only ended, with
 * no value, can be selected. After the selection only the selected input's INVALIDATE retracts the
 * output, also while the others are still being released (the release is a request that runs
 * after the wave, R-request-order).
 *
 * @returns An operator over one or more inputs.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { race } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const fastest = g.initNode(race<string>(), [g.state<string>(), g.state<string>()]);
 * ```
 */
export function race<S>(): Operator<S, S> {
	return {
		factory: "race",
		minInputs: 1,
		recipe: { ref: "race" },
		// Before the selection a terminal selects its input, and in the selecting wave a loser's is
		// not read; until the release runs, a loser's INVALIDATE must not retract the output.
		opts: { complete: "manual", error: "manual", invalidate: "manual" },
		body: (ctx, host) => {
			let winner = ctx.state.get<{ winner: string }>()?.winner;
			if (winner === undefined) {
				const first = ctx.deps.findIndex((d) => delivered(d) || d.terminal !== undefined);
				if (first < 0) return;
				winner = (ctx.deps[first] as CtxDep).id;
				ctx.state.set({ winner });
				// Before the selection the node depends on its declared inputs, in their order.
				if (ctx.deps.length > 1) ctx.rewire([host.deps[first] as Node<unknown>]);
			}
			const selected = ctx.deps.find((d) => d.id === winner) as CtxDep;
			if (selected.invalidated) ctx.down([["INVALIDATE"]]);
			const error = errorOf(selected.terminal);
			if (error !== undefined) {
				ctx.down([error]); // without that wave's DATA, as the auto policy
				return;
			}
			sendArrays(ctx, selected.waves);
			if (completed(selected)) ctx.down([["COMPLETE"]]);
		},
	};
}

// ── notifier ─────────────────────────────────────────────────────────────────────────────────────
// sample, takeUntil and buffer have two inputs of different roles: a source, whose DATA is
// collected or sent on, and a notifier, whose DATA is an action. Manual INVALIDATE: a source
// INVALIDATE retracts the output and a notifier's alone changes nothing. Manual COMPLETE: the
// source's COMPLETE ends the node and the notifier's alone does not. Manual ERROR: either input's
// ERROR ends it, but a notifier INVALIDATE in that wave still retracts nothing, and a takeUntil
// notifier DATA ends the branch with COMPLETE whatever ERROR the wave carries.
//
// What a notifier delivers in the run of activation is not an action, whatever it held or sent
// then; its DATA in any later wave is. The activation run is the first run of a lifetime: the one
// that finds no private state, or, in a restored node, the one handed the seed's note (ctx.seed,
// R-invocation), where the saved state stands. A notifier that had ended with ERROR at activation
// ends the operator, a terminal being no action.

const twoRoles = { complete: "manual", error: "manual", invalidate: "manual" } as const;
const activationRun = (ctx: Ctx): boolean =>
	ctx.state.get() === undefined || ctx.seed !== undefined;
const firstError = (...deps: CtxDep[]): Message | undefined =>
	errorOf(deps.find((d) => d.terminal?.kind === "error")?.terminal);

/**
 * sample(source, clock): send the source's pending value at a clock DATA (O-sample@1). A value is
 * sent once: further ticks, in the same wave or later, send nothing until the source delivers
 * again. The wave's source DATA is taken before the clock's, so a source that sends [1, 2] in the
 * wave of a tick gives 2. What the clock delivers in the run of activation is not a tick.
 *
 * The source's COMPLETE ends sample; a tick of that wave sends the pending value before the
 * COMPLETE, and a pending value no tick took is not sent. The clock's COMPLETE alone does not end
 * it. A source INVALIDATE retracts the output and discards the pending value; a clock INVALIDATE
 * retracts nothing and takes no tick.
 *
 * @returns An operator over `[source, clock]`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { sample } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const latest = g.initNode(sample<number>(), [g.state(0), g.state<number>()]);
 * ```
 */
export function sample<S>(): Operator<unknown, S> {
	return {
		factory: "sample",
		inputs: 2,
		recipe: { ref: "sample" },
		opts: twoRoles,
		body: (ctx) => {
			const [source, clock] = ctx.deps as [CtxDep, CtxDep];
			const activation = activationRun(ctx);
			// { pending: [value] } for a source value no tick has taken, { pending: [] } otherwise.
			let pending = ctx.state.get<{ pending: unknown[] }>()?.pending ?? [];
			if (source.invalidated) {
				pending = [];
				ctx.down([["INVALIDATE"]]);
			} else if (activation && !source.has) {
				// A restored sample whose source no longer holds a value had it invalidated meanwhile.
				pending = [];
			}
			const error = firstError(source, clock);
			if (error !== undefined) {
				ctx.down([error]);
				return;
			}
			const values = source.waves.flat();
			if (values.length > 0) pending = [values[values.length - 1]];
			const tick = !activation && delivered(clock);
			const sent = tick ? pending : [];
			if (tick) pending = [];
			ctx.state.set({ pending });
			if (sent.length > 0) ctx.down([["DATA", sent[0]]]);
			if (completed(source)) ctx.down([["COMPLETE"]]); // a pending value no tick took is not sent
		},
	};
}

/**
 * takeUntil(source, notifier): send the source's arrays, each as it came, until the notifier
 * delivers DATA, and then complete (O-takeUntil@1). What the notifier delivers in the run of
 * activation does not stop it. A notifier DATA in a wave completes the branch, and neither the
 * source's DATA of that wave nor any ERROR in it is sent.
 *
 * The source's COMPLETE ends the branch at once, as an array of its own after that wave's source
 * arrays; the notifier's COMPLETE alone does nothing. A source INVALIDATE retracts the output; a
 * notifier INVALIDATE retracts nothing and stops nothing. It is not resource cancellation, which
 * an AbortSignal handles.
 *
 * @returns An operator over `[source, notifier]`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { takeUntil } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const untilStop = g.initNode(takeUntil<number>(), [g.state(0), g.state<boolean>()]);
 * ```
 */
export function takeUntil<S>(): Operator<unknown, S> {
	return {
		factory: "takeUntil",
		inputs: 2,
		recipe: { ref: "takeUntil" },
		opts: twoRoles,
		body: (ctx) => {
			const [source, notifier] = ctx.deps as [CtxDep, CtxDep];
			const activation = activationRun(ctx);
			ctx.state.set({ started: true });
			if (source.invalidated) ctx.down([["INVALIDATE"]]);
			if (!activation && delivered(notifier)) {
				ctx.down([["COMPLETE"]]);
				return;
			}
			const error = firstError(source, notifier);
			if (error !== undefined) {
				ctx.down([error]);
				return;
			}
			sendArrays(ctx, source.waves);
			if (completed(source)) ctx.down([["COMPLETE"]]);
		},
	};
}

/**
 * buffer(source, flush): collect the source's DATA payloads, dropping only how they were grouped
 * into arrays, and at a flush DATA send what was collected as one DATA (O-buffer@1). An empty batch
 * is not sent: DATA([1,2]) then DATA(3) gives [[1,2],3]. The wave's source DATA is taken before
 * the flush. What the flush input delivers in the run of activation is not a flush.
 *
 * The source's normal COMPLETE sends a nonempty tail in the terminal's array, and with nothing
 * collected the COMPLETE alone; a flush in that wave sends its batch as an array of its own before
 * the COMPLETE. An ERROR of either input drops the tail. A source INVALIDATE retracts the output and
 * keeps what was collected; a flush INVALIDATE retracts nothing.
 *
 * @returns An operator over `[source, flush]`.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { buffer } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const batches = g.initNode(buffer<number>(), [g.state<number>(), g.state<boolean>()]);
 * ```
 */
export function buffer<S>(): Operator<unknown, S[]> {
	return {
		factory: "buffer",
		inputs: 2,
		recipe: { ref: "buffer" },
		opts: twoRoles,
		body: (ctx) => {
			const [source, flush] = ctx.deps as [CtxDep, CtxDep];
			const activation = activationRun(ctx);
			let items = [
				...(ctx.state.get<{ items: S[] }>()?.items ?? []),
				...(source.waves.flat() as S[]),
			];
			if (source.invalidated) ctx.down([["INVALIDATE"]]);
			const error = firstError(source, flush);
			if (error !== undefined) {
				ctx.down([error]);
				return;
			}
			const flushed = !activation && delivered(flush);
			const out: Message[] = [];
			if (items.length > 0 && (flushed || completed(source))) {
				out.push(["DATA", items]);
				items = [];
			}
			if (completed(source)) out.push(["COMPLETE"]);
			ctx.state.set({ items });
			// A batch sent for a flush is DATA buffer would have sent anyway: the COMPLETE follows it
			// as an array of its own (O-common@2).
			if (out.length === 2 && flushed) for (const message of out) ctx.down([message]);
			else if (out.length > 0) ctx.down(out);
		},
	};
}

/**
 * bufferCount: collect the source's DATA payloads, as {@link buffer} does, and send each `n` of
 * them as one DATA (O-bufferCount@1); batches do not overlap. Batches formed in one run go each as
 * its own array, so the snapshot is always one batch. The source's normal COMPLETE sends a
 * nonempty tail in the terminal's array, and otherwise is an array of its own after that run's
 * batches; a source ERROR drops the tail. A source INVALIDATE retracts the output and keeps what
 * was collected.
 *
 * @param n - The batch size, a positive integer.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { bufferCount } from "@graphrefly/ts/operators";
 *
 * const pairs = graph().initNode(bufferCount<number>(2), [source]);
 * ```
 */
export function bufferCount<S>(n: number): Operator<S, S[]> {
	if (!Number.isInteger(n) || n < 1)
		throw new RangeError(`bufferCount: n must be a positive integer (got ${n})`);
	return {
		factory: "bufferCount",
		inputs: 1,
		recipe: { ref: "bufferCount", config: { n } },
		opts: { complete: "manual" },
		body: (ctx) => {
			const source = ctx.deps[0] as CtxDep;
			const items = [
				...(ctx.state.get<{ items: S[] }>()?.items ?? []),
				...(source.waves.flat() as S[]),
			];
			let at = 0;
			for (; items.length - at >= n; at += n) ctx.down([["DATA", items.slice(at, at + n)]]);
			const tail = items.slice(at);
			ctx.state.set({ items: completed(source) ? [] : tail });
			if (completed(source))
				ctx.down(tail.length > 0 ? [["DATA", tail], ["COMPLETE"]] : [["COMPLETE"]]);
		},
	};
}
