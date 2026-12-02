/**
 * The time family: debounce, throttle, auditTime, delay, bufferTime and timeout (graphrefly-ts:D191
 * (4)), written from the active root contracts O-debounce@1, O-throttle@1, O-auditTime@1,
 * O-delay@1, O-bufferTime@1 and O-timeout@1 read with O-common@2, and following graphrefly
 * reference/operators/time.mjs. There is no generic audit (O-auditTime@1, DS-20).
 *
 * Each is one operator node over its source, built with `g.initNode(op, [source])`, with its recipe
 * `{ ref, config: { ms } }`. It builds no node besides its own: its timers are its setup's.
 *
 * Time. An operator runs on the timers of the graph it is built in, { set(fn, ms), clear(handle) },
 * given by `graph({ timers })` or the host's, and never reads the time: it starts a timer and
 * cancels it (graphrefly-ts:D197). It takes no timers of its own, so its recipe is all a restore
 * needs: the restored graph's timers are those `restoreGraph` is given. A timer's firing
 * sends through the ctx of the run that started it, after that run returned, so each firing is a
 * wave of its own (O-common@2), and belongs to the lifetime: the cleanup clears what is still
 * running, and what a closed lifetime's ctx sends is dropped (R-lifetime).
 *
 * What is pending is private state, as JSON, and a checkpoint saves it; a running timer is not,
 * and a setup starts it again in full at a restored operator's first activation (R-checkpoint):
 *   debounce    { candidate }: the latest DATA, sent once `ms` passed without another.
 *   auditTime   { candidate }: the latest DATA, sent when the window that an input opened ends.
 *   delay       { queue }: one item per source wave, { invalidate, arrays, complete }.
 *   bufferTime  { items }: the payloads of the window that is open.
 *   throttle and timeout keep nothing: a deadline is not kept.
 * Which timers run is kept per lifetime, under the lifetime's signal.
 *
 * Policies. Manual INVALIDATE: a function is told of an INVALIDATE only under it (R-invalidation),
 * and debounce and auditTime drop their candidate then, while delay sends it on later; the other
 * three do under it what the auto policy would. Manual COMPLETE: delay sends the COMPLETE later;
 * the others end their own output in the function. Manual ERROR: the source's ERROR ends the
 * operator in the function, which drops what is pending.
 *
 * A restored debounce or auditTime whose source no longer holds a value had its source invalidated
 * while the graph was saved, and drops its candidate; a timeout ends with the ERROR "timeout"; and
 * ms is a positive integer, any other being refused when the operator is built or its recipe is.
 */

import type { Ctx, CtxDep } from "../ctx/types.js";
import type { OperatorHost } from "../node/node.js";
import type { Message } from "../protocol/messages.js";
import type { GraphCheckpointJson } from "./checkpoint.js";
import { checkOperatorInputs, type Operator, operatorNodeFn, operatorSetup } from "./operators.js";
import type { GraphRecipeBuild, GraphRecipeFactory } from "./restore.js";
import type { Timers } from "./timers.js";

const occurrences = (d: CtxDep): unknown[] => d.waves.flat();
const completed = (d: CtxDep): boolean => d.terminal?.kind === "complete";
const errorOf = (d: CtxDep): Message | undefined =>
	d.terminal?.kind === "error" ? ["ERROR", d.terminal.error] : undefined;
const data = (values: readonly unknown[]): Message[] => values.map((v) => ["DATA", v] as Message);

const timePolicies = Object.freeze({
	complete: "manual",
	error: "manual",
	invalidate: "manual",
} as const);

function checked(name: string, ms: number): number {
	if (!Number.isInteger(ms) || ms < 1)
		throw new RangeError(`${name}: ms must be a positive integer (got ${ms})`);
	return ms;
}

// The timers one lifetime runs, under its signal, which every ctx of the lifetime shares, and the
// timers of the graph it runs in, which its setup and every run are given by their host.
interface Lifetime {
	readonly timers: Timers;
	readonly handles: Set<unknown>;
}
const lifetimes = new WeakMap<AbortSignal, Lifetime>();
/** Binds the lifetime of `ctx` to its graph's timers, at its setup and each run. */
function bind(ctx: Ctx, host: OperatorHost): void {
	if (!lifetimes.has(ctx.signal))
		lifetimes.set(ctx.signal, { timers: host.timers, handles: new Set() });
}
function lifetime(ctx: Ctx): Lifetime {
	const found = lifetimes.get(ctx.signal);
	if (found === undefined) throw new Error("a time operator ran outside its lifetime");
	return found;
}
function running(ctx: Ctx): Set<unknown> {
	return lifetime(ctx).handles;
}
/** Starts a timer of the lifetime and gives its handle. */
function start(ctx: Ctx, ms: number, fn: () => void): unknown {
	const { timers, handles } = lifetime(ctx);
	const handle = timers.set(() => {
		handles.delete(handle);
		fn();
	}, ms);
	handles.add(handle);
	return handle;
}
/** Cancels every timer of the lifetime: each operator's cleanup. */
function stopAll(ctx: Ctx): void {
	const { timers, handles } = lifetime(ctx);
	for (const handle of handles) timers.clear(handle);
	handles.clear();
}
const cleanup = (ctx: Ctx) => () => stopAll(ctx);
/** A restored operator's first run (ctx.seed), whose source no longer holds a value. */
const lostItsValue = (ctx: Ctx, source: CtxDep): boolean => ctx.seed !== undefined && !source.has;

interface Built {
	readonly body: (ctx: Ctx) => void;
	readonly setup: (ctx: Ctx) => () => void;
}

interface Candidate {
	candidate: unknown[];
}

function debounceOf(ms: number): Built {
	const wait = (ctx: Ctx) => {
		stopAll(ctx);
		start(ctx, ms, () => {
			const candidate = ctx.state.get<Candidate>()?.candidate ?? [];
			ctx.state.set({ candidate: [] });
			ctx.down(data(candidate));
		});
	};
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		let candidate = ctx.state.get<Candidate>()?.candidate ?? [];
		if (source.invalidated || lostItsValue(ctx, source)) {
			candidate = [];
			stopAll(ctx);
		}
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		const error = errorOf(source);
		if (error) {
			ctx.state.set({ candidate: [] });
			ctx.down([error]);
			return;
		}
		const values = occurrences(source);
		if (values.length > 0) candidate = [values[values.length - 1]];
		if (completed(source)) {
			ctx.state.set({ candidate: [] });
			ctx.down([...data(candidate), ["COMPLETE"]]);
			return;
		}
		ctx.state.set({ candidate });
		if (values.length > 0) wait(ctx);
	};
	// A restored debounce that holds a candidate waits a full interval again.
	const setup = (ctx: Ctx) => {
		if ((ctx.state.get<Candidate>()?.candidate.length ?? 0) > 0) wait(ctx);
		return cleanup(ctx);
	};
	return { body, setup };
}

function throttleOf(ms: number): Built {
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		const error = errorOf(source);
		if (error) {
			ctx.down([error]);
			return;
		}
		const values = occurrences(source);
		if (values.length > 0 && running(ctx).size === 0) {
			ctx.down([["DATA", values[0]]]);
			start(ctx, ms, () => {});
		}
		if (completed(source)) ctx.down([["COMPLETE"]]);
	};
	return { body, setup: (ctx) => cleanup(ctx) };
}

function auditTimeOf(ms: number): Built {
	const open = (ctx: Ctx) =>
		start(ctx, ms, () => {
			const candidate = ctx.state.get<Candidate>()?.candidate ?? [];
			if (candidate.length === 0) return;
			ctx.state.set({ candidate: [] });
			ctx.down(data(candidate));
		});
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		let candidate = ctx.state.get<Candidate>()?.candidate ?? [];
		if (source.invalidated || lostItsValue(ctx, source)) candidate = [];
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		const error = errorOf(source);
		if (error) {
			ctx.state.set({ candidate: [] });
			ctx.down([error]);
			return;
		}
		const values = occurrences(source);
		if (values.length > 0) candidate = [values[values.length - 1]];
		if (completed(source)) {
			ctx.state.set({ candidate: [] });
			ctx.down([...data(candidate), ["COMPLETE"]]);
			return;
		}
		ctx.state.set({ candidate });
		if (values.length > 0 && running(ctx).size === 0) open(ctx);
	};
	// A restored auditTime that holds a candidate opens a full window again.
	const setup = (ctx: Ctx) => {
		if ((ctx.state.get<Candidate>()?.candidate.length ?? 0) > 0) open(ctx);
		return cleanup(ctx);
	};
	return { body, setup };
}

interface DelayItem {
	invalidate: boolean;
	arrays: unknown[][];
	complete: boolean;
}

function delayOf(ms: number): Built {
	// The delays are equal, so the items come due in queue order, and a firing sends the head of
	// the queue, whichever timer it is: source order does not rest on which of two timers due
	// together fires first.
	const later = (ctx: Ctx) =>
		start(ctx, ms, () => {
			const [item, ...queue] = ctx.state.get<{ queue: DelayItem[] }>()?.queue ?? [];
			if (item === undefined) return;
			ctx.state.set({ queue });
			if (item.invalidate) ctx.down([["INVALIDATE"]]);
			for (const values of item.arrays) ctx.down(data(values));
			if (item.complete) ctx.down([["COMPLETE"]]);
		});
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		const queue = ctx.state.get<{ queue: DelayItem[] }>()?.queue ?? [];
		const error = errorOf(source);
		if (error) {
			stopAll(ctx);
			ctx.state.set({ queue: [] });
			ctx.down([error]);
			return;
		}
		const item: DelayItem = {
			invalidate: source.invalidated === true,
			arrays: source.waves.filter((values) => values.length > 0).map((values) => [...values]),
			complete: completed(source),
		};
		if (!item.invalidate && item.arrays.length === 0 && !item.complete) {
			ctx.state.set({ queue });
			return;
		}
		ctx.state.set({ queue: [...queue, item] });
		later(ctx);
	};
	// A restored delay starts a full delay again for every item it holds.
	const setup = (ctx: Ctx) => {
		for (const _ of ctx.state.get<{ queue: DelayItem[] }>()?.queue ?? []) later(ctx);
		return cleanup(ctx);
	};
	return { body, setup };
}

function bufferTimeOf(ms: number): Built {
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		const items = [...(ctx.state.get<{ items: unknown[] }>()?.items ?? []), ...occurrences(source)];
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		const error = errorOf(source);
		if (error) {
			ctx.state.set({ items: [] });
			ctx.down([error]);
			return;
		}
		if (completed(source)) {
			ctx.state.set({ items: [] });
			ctx.down(items.length > 0 ? [["DATA", items], ["COMPLETE"]] : [["COMPLETE"]]);
			return;
		}
		ctx.state.set({ items });
	};
	// Windows follow one another from the activation, whatever the source does.
	const setup = (ctx: Ctx) => {
		const window = (): void => {
			start(ctx, ms, () => {
				window();
				const items = ctx.state.get<{ items: unknown[] }>()?.items ?? [];
				if (items.length === 0) return;
				ctx.state.set({ items: [] });
				ctx.down([["DATA", items]]);
			});
		};
		window();
		return cleanup(ctx);
	};
	return { body, setup };
}

function timeoutOf(ms: number): Built {
	const watch = (ctx: Ctx) => {
		stopAll(ctx);
		start(ctx, ms, () => ctx.down([["ERROR", "timeout"]]));
	};
	const body = (ctx: Ctx) => {
		const source = ctx.deps[0] as CtxDep;
		if (source.invalidated) ctx.down([["INVALIDATE"]]);
		const error = errorOf(source);
		if (error) {
			ctx.down([error]);
			return;
		}
		for (const values of source.waves) if (values.length > 0) ctx.down(data(values));
		if (occurrences(source).length > 0) watch(ctx);
		if (completed(source)) ctx.down([["COMPLETE"]]);
	};
	// The deadline runs from the activation.
	const setup = (ctx: Ctx) => {
		watch(ctx);
		return cleanup(ctx);
	};
	return { body, setup };
}

const FACTORIES = {
	debounce: debounceOf,
	throttle: throttleOf,
	auditTime: auditTimeOf,
	delay: delayOf,
	bufferTime: bufferTimeOf,
	timeout: timeoutOf,
} as const;

type TimeRef = keyof typeof FACTORIES;

function timeOperator<S, T>(name: TimeRef, ms: number): Operator<S, T> {
	checked(name, ms);
	const { body, setup } = FACTORIES[name](ms);
	return {
		factory: name,
		inputs: 1,
		recipe: { ref: name, config: { ms } },
		opts: timePolicies,
		body: (ctx, host) => {
			bind(ctx, host);
			body(ctx);
		},
		setup: (ctx, host) => {
			bind(ctx, host);
			return setup(ctx);
		},
	};
}

/**
 * debounce: send the latest DATA once a full quiet interval of `ms` has passed since the last
 * occurrence (O-debounce@1). Every wave with DATA makes its last value the candidate and starts
 * the interval again. The source's normal COMPLETE sends a pending candidate at once, with the
 * terminal; a source ERROR discards it. A source INVALIDATE retracts the output and drops the
 * candidate and its timer.
 *
 * @param ms - The quiet interval, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { debounce } from "@graphrefly/ts/operators";
 *
 * const settled = graph().initNode(debounce<string>(300), [query]);
 * ```
 */
export function debounce<S>(ms: number): Operator<S, S> {
	return timeOperator("debounce", ms);
}

/**
 * throttle: send a DATA, then drop DATA for `ms`; there is no trailing emission (O-throttle@1).
 * Of a wave with several DATA and no interval running, the first is sent. A source INVALIDATE
 * retracts the output and keeps the running interval. Nothing is pending, so a restored throttle
 * keeps no interval.
 *
 * @param ms - The interval, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { throttle } from "@graphrefly/ts/operators";
 *
 * const sampled = graph().initNode(throttle<number>(100), [pointer]);
 * ```
 */
export function throttle<S>(ms: number): Operator<S, S> {
	return timeOperator("throttle", ms);
}

/**
 * auditTime: an input opens a fixed window of `ms`, and its end sends the latest candidate; later
 * inputs in the window do not move it (O-auditTime@1). The source's normal COMPLETE sends a
 * pending candidate at once, with the terminal; a source ERROR discards it. A source INVALIDATE
 * retracts the output, drops the candidate and keeps the window's end.
 *
 * @param ms - The window, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { auditTime } from "@graphrefly/ts/operators";
 *
 * const latest = graph().initNode(auditTime<number>(100), [pointer]);
 * ```
 */
export function auditTime<S>(ms: number): Operator<S, S> {
	return timeOperator("auditTime", ms);
}

/**
 * delay: send the source's DATA, in the arrays they came in, and its normal COMPLETE `ms` later,
 * in source order (O-delay@1). Each array is a wave of its own when its time has passed. A source
 * INVALIDATE is delayed beside DATA; a source ERROR ends delay at once, and what is queued is not
 * sent.
 *
 * @param ms - The delay, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { delay } from "@graphrefly/ts/operators";
 *
 * const later = graph().initNode(delay<number>(100), [source]);
 * ```
 */
export function delay<S>(ms: number): Operator<S, S> {
	return timeOperator("delay", ms);
}

/**
 * bufferTime: collect the source's DATA payloads in fixed windows of `ms` that start at
 * activation, and send each window's payloads as one DATA; an empty window sends nothing
 * (O-bufferTime@1). The source's normal COMPLETE sends a nonempty tail with the terminal. A source
 * INVALIDATE retracts the output and keeps the collected payloads and the window's end.
 *
 * @param ms - The window, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { bufferTime } from "@graphrefly/ts/operators";
 *
 * const batches = graph().initNode(bufferTime<number>(1000), [source]);
 * ```
 */
export function bufferTime<S>(ms: number): Operator<S, S[]> {
	return timeOperator("bufferTime", ms);
}

/**
 * timeout: send the source's arrays, and end with an ERROR whose payload is "timeout" when the
 * source stays silent for `ms`, measured from activation and from each DATA (O-timeout@1). Only
 * DATA resets it; a source INVALIDATE retracts the output and keeps the running deadline. A
 * restored timeout measures again from its first activation.
 *
 * @param ms - The deadline, a positive integer of milliseconds.
 * @returns An operator over one source.
 * @category operators
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { timeout } from "@graphrefly/ts/operators";
 *
 * const guarded = graph().initNode(timeout<string>(5000), [reply]);
 * ```
 */
export function timeout<S>(ms: number): Operator<S, S> {
	return timeOperator("timeout", ms);
}

function msConfig(ref: string, config: GraphCheckpointJson | undefined): { ms: number } {
	const ms =
		config !== null && typeof config === "object" && !Array.isArray(config)
			? (config as Record<string, GraphCheckpointJson>).ms
			: undefined;
	if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 1)
		throw new Error(`restoreGraph: '${ref}' config.ms must be a positive integer`);
	return { ms };
}

/**
 * The registry of a restore for the time operators; the default registry holds it. A restored
 * operator runs on the restored graph's timers (graphrefly-ts:D197).
 *
 * @returns The recipe factories of the six time operators, keyed by ref.
 * @category operators
 * @example
 * ```ts
 * import { graph, hostTimers, restoreGraph } from "@graphrefly/ts/graph";
 * import { debounce, timeRecipes } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * g.initNode(debounce<number>(100), [g.state<number>(0, { name: "s" })], { name: "x" });
 * const restored = restoreGraph(g.checkpoint(), { registry: timeRecipes(), timers: hostTimers });
 * ```
 */
export function timeRecipes(): Readonly<Record<string, GraphRecipeFactory<{ ms: number }>>> {
	const entry = (ref: TimeRef): GraphRecipeFactory<{ ms: number }> => ({
		ref,
		validateConfig: (config) => msConfig(ref, config),
		build(config, ctx): GraphRecipeBuild {
			const op = timeOperator(ref, config.ms);
			const host: OperatorHost = ctx.host;
			checkOperatorInputs(op, host.deps);
			const setup = operatorSetup(op, host);
			return setup === undefined
				? { fn: operatorNodeFn(op, host) }
				: { fn: operatorNodeFn(op, host), setup };
		},
	});
	return Object.freeze(
		Object.fromEntries((Object.keys(FACTORIES) as TimeRef[]).map((ref) => [ref, entry(ref)])),
	);
}
