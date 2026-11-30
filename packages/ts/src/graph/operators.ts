import { constructionAcquisitions, type NodeAcquisition } from "../node/owned-acquisition.js";
/**
 * Operators as free-standing factory definitions (D43 / D6 / D40 Catalog-first).
 *
 * Operators are `node` sugar (D6), NOT verbs (D4) and NEVER in parity (D24). Each is a
 * pure {@link Operator} spec — `{factory, body, opts}` — built on the bare `node` primitive
 * (NOT the `derived` verb): `body` reads ctx dep slots positionally and emits via
 * `ctx.down`. Two ways to instantiate:
 *
 *   - {@link initNode}(op, deps, opts?) — bare, no Graph; returns a working `Node<T>`.
 *   - `g.initNode(op, deps, opts?)` — graph-bound; the SAME call, plus inspection registration
 *     (the real factory name lands in the graph's `_entries`, so describe/observe/profile
 *     show it — D6/inspect — while the node stays thin, R-node-thin).
 *
 * The D30 throw→ERROR boundary lives once, in the free {@link initNode} (which `g.initNode`
 * funnels through). The pure-ts `operatorOpts/partialOperatorOpts/gatedOperatorOpts` trio is
 * NOT ported: its sole job (`describeKind:"derived"`) is dead under D6/D39 (factory = the
 * REAL operator name); only the `partial`/the manual policy flags survive, carried
 * per-operator in `op.opts`.
 *
 * Config is folded into the factory (`map(fn)`, `scan(reducer, seed)`, `take(n)`, `merge()`),
 * so fn params are annotated where the source type can't be inferred (RxJS-pipe cost);
 * dep-type safety is recovered by the typed `g.initNode` overloads.
 */

import type { Ctx, NodeFn } from "../ctx/types.js";
import { type Kernel, registeredGraphIdOf } from "../node/kernel.js";
import {
	hostOf,
	hostOfKernel,
	hostWithDeps,
	type Node,
	type NodeOptions,
	type OperatorHost,
} from "../node/node.js";
import { errorPayload, type Message } from "../protocol/messages.js";
import { type GraphCheckpointJson, toCheckpointJson } from "./checkpoint.js";
import { eachInputArray } from "./each-input-array.js";
import type {
	DefinedFn,
	GraphRestoreDefinition,
	GraphRestoreEntry,
	GraphRestoreRegistry,
} from "./restore.js";

/**
 * A free-standing operator definition (D43). `TIn` = the element type each dep delivers
 * (the operator reads `ctx.deps[i].value as TIn`); `TOut` = the emitted value type.
 * `__in`/`__out` are phantom-only (never assigned) — they let `g.initNode` infer + check the
 * dep tuple against the operator without an explicit type argument.
 */
export interface Operator<TIn = unknown, TOut = unknown> {
	/** Real operator name shown in describe (D6/L1.5) — recorded at `_add` by `g.initNode`. */
	readonly factory: string;
	/**
	 * The ctx-body: reads ctx dep slots positionally, emits via `ctx.down`. It is given the host of
	 * the graph it is built in (graphrefly-ts:D193): that graph's environment drivers and a way to
	 * build its inner nodes.
	 */
	readonly body: (ctx: Ctx, host: OperatorHost) => void;
	/**
	 * R-lifetime: the operator's setup, run once per lifetime before its first run, with the host
	 * of its graph; what it returns is the lifetime's cleanup.
	 */
	// biome-ignore lint/suspicious/noConfusingVoidType: a setup returns its cleanup or nothing.
	readonly setup?: (ctx: Ctx, host: OperatorHost) => (() => void) | undefined | void;
	/** Behavioral node options the operator needs. */
	readonly opts?: Partial<NodeOptions<TOut>>;
	/** The number of inputs the operator reads, when it is fixed; initNode refuses any other. */
	readonly inputs?: number;
	/** The fewest inputs it reads, when their number is not fixed; initNode refuses fewer. */
	readonly minInputs?: number;
	/**
	 * For an operator that depends on fewer nodes than it is given (concat, O-concat@1): the node's
	 * declared dependencies and its recipe, from the inputs. The body's host holds every input.
	 */
	readonly declare?: (inputs: readonly Node<unknown>[]) => OperatorInstance;
	/**
	 * R-node / R-checkpoint: the recipe the operator's node instance carries, a registered factory
	 * reference and its JSON configuration. Without one the node is local-only in a checkpoint.
	 */
	readonly recipe?: {
		ref: string;
		config?: GraphCheckpointJson;
	};
	/** @internal phantom — never set; carries the dep element type for `g.initNode` inference. */
	readonly __in?: TIn;
	/** @internal phantom — never set; carries the output value type. */
	readonly __out?: TOut;
}

/** What an operator node is built with from its inputs: its declared dependencies and recipe. */
export interface OperatorInstance {
	readonly deps: readonly Node<unknown>[];
	readonly recipe?: Operator["recipe"];
}

/** @internal The declared dependencies and recipe of `op` over `inputs`. */
export function operatorInstance<TIn, TOut>(
	op: Operator<TIn, TOut>,
	inputs: readonly Node<unknown>[],
): OperatorInstance {
	if (op.declare !== undefined) return op.declare(inputs);
	return op.recipe === undefined ? { deps: inputs } : { deps: inputs, recipe: op.recipe };
}

/**
 * @internal Refuse, when the operator is built, a wrong number of inputs or a repeated one
 * (O-common@2).
 */
export function checkOperatorInputs<TIn, TOut>(
	op: Operator<TIn, TOut>,
	inputs: readonly Node<unknown>[],
): void {
	// A wrong input count is a programmer error: refuse it here rather than run and end in ERROR.
	if (op.inputs !== undefined && inputs.length !== op.inputs)
		throw new Error(`${op.factory} needs ${op.inputs} inputs, got ${inputs.length}`);
	if (op.minInputs !== undefined && inputs.length < op.minInputs)
		throw new Error(`${op.factory} needs at least ${op.minInputs} inputs, got ${inputs.length}`);
	// O-common@2: an operator's inputs are distinct nodes; one given twice is refused here.
	if (new Set(inputs).size !== inputs.length)
		throw new Error(`${op.factory}: its inputs are distinct nodes; one was given twice`);
}

type MutableRestoreRegistry = Map<string, GraphRestoreEntry> | Record<string, GraphRestoreEntry>;

export type RestoreRegistryEntry = GraphRestoreEntry;

/** A named callback (`define`): a built-in operator given one carries a recipe (O-common@2). */
export interface Definition<F extends DefinedFn = DefinedFn> extends GraphRestoreDefinition<F> {
	readonly ref: string;
	readonly fn: F;
}

export interface DefineOpts {
	registry?: MutableRestoreRegistry;
}

function registryHas(registry: MutableRestoreRegistry, ref: string): boolean {
	return registry instanceof Map ? registry.has(ref) : Object.hasOwn(registry, ref);
}

function registrySet(
	registry: MutableRestoreRegistry,
	ref: string,
	entry: GraphRestoreEntry,
): void {
	if (registryHas(registry, ref)) {
		throw new Error(`restoreRegistry: duplicate ref '${ref}'`);
	}
	if (registry instanceof Map) registry.set(ref, entry);
	else registry[ref] = entry;
}

export function addToRestoreRegistry(
	registry: MutableRestoreRegistry,
	entry: GraphRestoreEntry,
): void {
	registrySet(registry, entry.ref, entry);
}

/**
 * Merge restore registry entries into a duplicate-checking Map.
 *
 * @param entries - Additional restore entries to add.
 * @param base - Optional base registry to copy from.
 * @returns A Map keyed by restore ref.
 * @example
 * ```ts
 * restoreRegistry([define("trim", (value: string) => value.trim())]);
 * ```
 * @category operators
 */
export function restoreRegistry(
	entries: readonly GraphRestoreEntry[] = [],
	base?: GraphRestoreRegistry,
): Map<string, GraphRestoreEntry> {
	const out = new Map<string, GraphRestoreEntry>();
	if (base instanceof Map) {
		for (const [ref, entry] of base) registrySet(out, ref, entry);
	} else if (base !== undefined) {
		for (const [ref, entry] of Object.entries(base)) registrySet(out, ref, entry);
	}
	for (const entry of entries) addToRestoreRegistry(out, entry);
	return out;
}

function isDefinition<F extends DefinedFn>(fn: F | Definition<F>): fn is Definition<F> {
	return typeof fn === "object" && fn !== null && (fn as Definition<F>).kind === "definition";
}

/**
 * Register a named restore definition.
 *
 * @param ref - Stable restore reference name.
 * @param fn - The callback, rebuilt by this name at a restore.
 * @param opts - Optional registry to receive the new definition.
 * @returns A named definition record.
 * @example
 * ```ts
 * define("trim", (value: string) => value.trim());
 * ```
 * @category operators
 */
export function define<F extends DefinedFn>(
	ref: string,
	fn: F,
	opts: DefineOpts = {},
): Definition<F> {
	const jsonRef = toCheckpointJson(ref, "define.ref");
	if (typeof jsonRef !== "string") throw new TypeError("define: ref must be a string");
	const definition: Definition<F> = {
		kind: "definition",
		ref: jsonRef,
		fn,
	};
	if (opts.registry !== undefined) addToRestoreRegistry(opts.registry, definition);
	return definition;
}

/**
 * Instantiate an operator as a bare `Node<T>` — NO Graph required (D43 bare-node path).
 * Wraps `op.body` in the D30 value-throw→ERROR boundary; merges `op.opts` with caller `opts`
 * (caller wins, so `partial`/`dispatcher` overrides take effect). The
 * dispatcher defaults to the process-global (D26) unless `opts.dispatcher` is passed.
 *
 * `g.initNode` is the same call PLUS graph registration; graph inspection
 * (describe/observe/profile) requires that path — a node built bare here is not registered in
 * any graph's index.
 * @param op - op value used by the helper.
 * @param deps - Declared dependency node or nodes.
 * @param opts - Options that configure the helper.
 * @returns A `Node<TOut>` value.
 * @category operators
 * @example
 * ```ts
 * // internal: helpers call it inside a graph's construction scope; use `g.initNode(op, deps)`
 * ```
 */
export function initNode<TIn, TOut>(
	host: OperatorHost,
	op: Operator<TIn, TOut>,
	deps: readonly Node<unknown>[],
	opts: NodeOptions<TOut> = {},
): Node<TOut> {
	return makeInitNode(host, op, deps, opts);
}

/**
 * @internal An operator node built in its dependencies' graph (R-graph-domain@3), for helpers
 * that take nodes, not a graph. Every dependency must belong to the same graph.
 */
export function initNodeBeside<TIn, TOut>(
	op: Operator<TIn, TOut>,
	deps: readonly Node<unknown>[],
	opts: NodeOptions<TOut> = {},
): Node<TOut> {
	const first = deps[0];
	if (first === undefined)
		throw new Error("initNode: an operator built beside its inputs needs one");
	return makeInitNode(hostOf(first), op, deps, opts);
}

/** @internal Graph-bound operator instantiation into a graph's kernel. */
export function initNodeWithCore<TIn, TOut>(
	core: Kernel,
	op: Operator<TIn, TOut>,
	deps: readonly Node<unknown>[],
	opts: NodeOptions<TOut> = {},
	acquired?: NodeAcquisition,
): Node<TOut> {
	return makeInitNode(hostOfKernel(core), op, deps, opts, acquired);
}

function makeInitNode<TIn, TOut>(
	host: OperatorHost,
	op: Operator<TIn, TOut>,
	deps: readonly Node<unknown>[],
	opts: NodeOptions<TOut>,
	acquired?: NodeAcquisition,
): Node<TOut> {
	checkOperatorInputs(op, deps);
	const instance = operatorInstance(op, deps);
	// The node's graph id, once its graph has registered it (graphrefly-ts:D193 (1)).
	let made: Node<TOut> | undefined;
	const nodeHost = hostWithDeps(host, deps, () =>
		made === undefined ? undefined : registeredGraphIdOf(made as Node<unknown>),
	);
	const body = operatorNodeFn(op, nodeHost);
	const setup = operatorSetup(op, nodeHost);
	// D51: stamp the operator's real factory onto the node, so an inner the graph does not index is
	// named in describe's discovery. Caller opts win.
	const merged = {
		factory: op.factory,
		...op.opts,
		...(instance.recipe === undefined ? {} : { recipe: instance.recipe }),
		...(setup === undefined ? {} : { setup }),
		...opts,
	};
	if (acquired !== undefined) constructionAcquisitions.set(merged, acquired);
	try {
		made = host.node<TOut>([...instance.deps], body, merged);
		return made;
	} finally {
		constructionAcquisitions.delete(merged);
	}
}

/** @internal The node setup of an Operator built on `host`, or undefined when it has none. */
export function operatorSetup<TIn, TOut>(
	op: Operator<TIn, TOut>,
	host: OperatorHost,
): NodeOptions<TOut>["setup"] {
	const setup = op.setup;
	if (setup === undefined) return op.opts?.setup;
	return (ctx) => setup(ctx, host);
}

/**
 * @internal The node function of an Operator built on `host`. A throw from its body is the node's
 * ERROR, and what the run sent before it is dropped: the kernel does both (R-failure@5).
 */
export function operatorNodeFn<TIn, TOut>(op: Operator<TIn, TOut>, host: OperatorHost): NodeFn {
	return (ctx) => op.body(ctx, host);
}

// ── The single-input families: transform, accumulate, compare, select (graphrefly-ts:D191 (4)) ──
// Written from the active root contracts (O-map, O-filter, O-tap, O-scan, O-reduce,
// O-distinctUntilChanged, O-pairwise, O-take, O-skip, O-takeWhile, O-first, O-last) and the common
// reading O-common@2, following reference/operators/{transform,accumulate,compare,select}.mjs.
// Each is one node; what a contract leaves to O-common is what the kernel does under the node's
// policies: an INVALIDATE retracts the output and keeps private state, an ERROR ends the node
// without that wave's DATA, and a throw (or a DATA that is not a value) is the node's ERROR, the
// run's output dropped (R-failure, R-messages). Progress is private state, saved by a checkpoint.
//
// A callback is given as a function, or as a definition (`define`) whose ref gives the node a
// recipe; without one the node is local-only (O-common@2, R-checkpoint).

/** A callback, or a named definition of it that gives its operator a recipe (O-common@2). */
export type Callback<F extends DefinedFn> = F | Definition<F>;

/** @internal The function of a callback, and its definition's ref when it has one. */
export function callbackParts<F extends DefinedFn>(
	name: string,
	cb: Callback<F>,
): { fn: F; ref: string | undefined } {
	if (isDefinition(cb)) return { fn: cb.fn, ref: cb.ref };
	if (typeof cb !== "function")
		throw new TypeError(`${name}: its callback is a function or a definition`);
	return { fn: cb, ref: undefined };
}

/** The recipe of an operator whose callback has a definition: `{ ref, config: { [key]: ref } }`. */
function callbackRecipe(
	ref: string,
	key: string,
	cbRef: string | undefined,
	extra: Record<string, GraphCheckpointJson> = {},
): Pick<Operator, "recipe"> {
	return cbRef === undefined ? {} : { recipe: { ref, config: { [key]: cbRef, ...extra } } };
}

/** An optional callback's recipe: `{ [key]: null }` without one, its ref with a definition. */
function optionalRecipe(
	ref: string,
	key: string,
	cb: Callback<DefinedFn> | undefined,
): Pick<Operator, "recipe"> {
	if (cb === undefined) return { recipe: { ref, config: { [key]: null } } };
	return isDefinition(cb) ? { recipe: { ref, config: { [key]: cb.ref } } } : {};
}

/** n of take and skip: a nonnegative integer, refused when the operator is built. */
function count(name: string, n: number): number {
	if (!Number.isInteger(n) || n < 0)
		throw new RangeError(`${name}: n must be a nonnegative integer (got ${n})`);
	return n + 0; // -0 is 0, which JSON can save
}

/**
 * Transform each upstream DATA value with a synchronous mapping function (O-map@1): `f(v)` for
 * every DATA, in order, one output array for each input array.
 *
 * @param f - Mapping function, or a named `define()` definition for checkpoint restoration.
 * @returns An operator that emits `f(value)` for each upstream value.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { map } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const count = g.state(1);
 * const doubled = g.initNode(map((value: number) => value * 2), [count]);
 * ```
 * @remarks A result that is not a value (undefined) ends the node with ERROR (O-common@2).
 * Passing a named `define()` gives the node a recipe (R-checkpoint).
 * @category operators
 */
export function map<S, T>(f: Callback<(v: S) => T>): Operator<S, T> {
	const { fn, ref } = callbackParts("map", f);
	return {
		factory: "map",
		inputs: 1,
		...callbackRecipe("map", "f", ref),
		body: (ctx) => {
			for (const w of ctx.deps[0].waves)
				if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", fn(v as S)]));
		},
	};
}

/**
 * Pass through upstream values that satisfy a predicate (O-filter@1): each DATA for which `p`
 * holds, in the array it came in; an array left with no DATA is not sent.
 *
 * @param p - Predicate evaluated for each upstream DATA value, or a `define()` definition of one.
 * @returns An operator that emits matching values and stays quiet for non-matches.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { filter } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const count = g.state(0);
 * const even = g.initNode(filter((value: number) => value % 2 === 0), [count]);
 * ```
 * @category operators
 */
export function filter<S>(p: Callback<(v: S) => boolean>): Operator<S, S> {
	const { fn, ref } = callbackParts("filter", p);
	return {
		factory: "filter",
		inputs: 1,
		...callbackRecipe("filter", "p", ref),
		body: (ctx) => {
			for (const w of ctx.deps[0].waves) {
				const kept = w.filter((v) => fn(v as S));
				if (kept.length > 0) ctx.down(kept.map((v): Message => ["DATA", v]));
			}
		},
	};
}

/**
 * tap: call `f(v)` once for every DATA it is given, in order, and send that DATA on in the arrays it
 * came in (O-tap@1). What `f` returns is not read; `f` is not called for an INVALIDATE, a terminal,
 * or the DATA of the wave of its source's ERROR. A throw from `f` ends the branch with ERROR.
 * @param f - Side effect called for each DATA value, or a `define()` definition of one.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { tap } from "@graphrefly/ts/operators";
 * ```
 */
export function tap<S>(f: Callback<(v: S) => unknown>): Operator<S, S> {
	const { fn, ref } = callbackParts("tap", f);
	return {
		factory: "tap",
		inputs: 1,
		...callbackRecipe("tap", "f", ref),
		body: (ctx) => {
			for (const w of ctx.deps[0].waves) {
				if (w.length === 0) continue;
				for (const v of w) fn(v as S);
				ctx.down(w.map((v): Message => ["DATA", v]));
			}
		},
	};
}

/** A reducer's next accumulator: one that is not a value ends the operator (O-scan@1). */
function step<S, T>(f: (acc: T, v: S) => T, acc: T, v: S): T {
	const next = f(acc, v);
	if (next === undefined) throw new TypeError("the reducer returned no value");
	return next;
}

function seeded<T>(name: string, seed: T): void {
	if (seed === undefined) throw new TypeError(`${name}: a seed is required`);
}

/**
 * Accumulate upstream values and emit each intermediate accumulator (O-scan@1). The accumulator
 * starts at `seed`, which is required and not sent; each intermediate goes out in the array its
 * input came in. A source INVALIDATE keeps the accumulator.
 *
 * @param reducer - Reducer called with the previous accumulator and each upstream value, or a
 * `define()` definition of one; it returns the next accumulator and changes neither its argument
 * nor the seed.
 * @param seed - Initial accumulator value.
 * @returns An operator that emits the accumulator after every input value.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { scan } from "@graphrefly/ts/operators";
 *
 * const g = graph();
 * const values = g.state(1);
 * const total = g.initNode(scan((sum: number, value: number) => sum + value, 0), [values]);
 * ```
 * @category operators
 */
export function scan<S, T>(reducer: Callback<(acc: T, v: S) => T>, seed: T): Operator<S, T> {
	seeded("scan", seed);
	const { fn, ref } = callbackParts("scan", reducer);
	return {
		factory: "scan",
		inputs: 1,
		...callbackRecipe("scan", "f", ref, { seed: toCheckpointJson(seed, "scan.seed") }),
		body: (ctx) => {
			const saved = ctx.state.get<{ acc: T }>();
			let acc = saved === undefined ? seed : saved.acc;
			for (const w of ctx.deps[0].waves) {
				if (w.length === 0) continue;
				const out: Message[] = [];
				for (const v of w) {
					acc = step(fn, acc, v as S);
					out.push(["DATA", acc]);
				}
				ctx.down(out);
			}
			ctx.state.set({ acc });
		},
	};
}

/**
 * reduce: accumulate as {@link scan} does and send nothing until the source completes normally;
 * then send the result and COMPLETE in one array (O-reduce@1). An empty source gives the seed; a
 * source ERROR ends reduce with that ERROR and the pending result is not sent.
 *
 * @param reducer - Reducer called with the accumulator and each upstream DATA value, or a
 * `define()` definition of one.
 * @param seed - Initial accumulator value, required; sent if the source completes empty.
 * @returns An operator that emits one accumulated value when the source completes.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { reduce } from "@graphrefly/ts/operators";
 *
 * const total = graph().initNode(reduce((sum: number, value: number) => sum + value, 0), [source]);
 * ```
 * @category operators
 */
export function reduce<S, T>(reducer: Callback<(acc: T, v: S) => T>, seed: T): Operator<S, T> {
	seeded("reduce", seed);
	const { fn, ref } = callbackParts("reduce", reducer);
	return {
		factory: "reduce",
		inputs: 1,
		opts: { complete: "manual" },
		...callbackRecipe("reduce", "f", ref, { seed: toCheckpointJson(seed, "reduce.seed") }),
		body: (ctx) => {
			const source = ctx.deps[0];
			const saved = ctx.state.get<{ acc: T }>();
			let acc = saved === undefined ? seed : saved.acc;
			for (const v of source.waves.flat()) acc = step(fn, acc, v as S);
			ctx.state.set({ acc });
			if (source.terminal?.kind === "complete") ctx.down([["DATA", acc], ["COMPLETE"]]);
		},
	};
}

/**
 * Suppress consecutive duplicate values (O-distinctUntilChanged@1): a DATA is sent only when it
 * differs from the last DATA sent, each in the array it came in. A source INVALIDATE retracts the
 * output and clears what is compared against, so the next DATA passes.
 *
 * @param equal - Equality `(last sent, candidate)`, or a `define()` definition of one; without
 * one, `Object.is`.
 * @returns An operator that emits only when the next value differs from the previous emitted value.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { distinctUntilChanged } from "@graphrefly/ts/operators";
 *
 * const stable = graph().initNode(distinctUntilChanged<number>(), [source]);
 * ```
 * @remarks Without `equal`, a list or record read back from a checkpoint is not `Object.is` the
 * one saved, so a structured value needs an `equal` to be compared across a restore.
 * @category operators
 */
export function distinctUntilChanged<S>(
	equal?: Callback<(last: S, candidate: S) => boolean>,
): Operator<S, S> {
	const eq = equal === undefined ? Object.is : callbackParts("distinctUntilChanged", equal).fn;
	return {
		factory: "distinctUntilChanged",
		inputs: 1,
		opts: { invalidate: "manual" },
		...optionalRecipe("distinctUntilChanged", "equal", equal),
		body: (ctx) => {
			const source = ctx.deps[0];
			let last = ctx.state.get<{ last: readonly S[] }>()?.last ?? [];
			if (source.invalidated) {
				last = [];
				ctx.down([["INVALIDATE"]]);
			}
			for (const w of source.waves) {
				const kept: Message[] = [];
				for (const v of w as readonly S[]) {
					if (last.length > 0 && eq(last[0] as S, v)) continue;
					kept.push(["DATA", v]);
					last = [v];
				}
				if (kept.length > 0) ctx.down(kept);
			}
			ctx.state.set({ last });
		},
	};
}

/**
 * pairwise: send `[previous, current]` for every DATA from the second on (O-pairwise@1), each pair in
 * the array of its second value. A source INVALIDATE keeps the previous value.
 * @returns A `Operator<S, readonly [S, S]>` value.
 * @category operators
 * @example
 * ```ts
 * import { pairwise } from "@graphrefly/ts/operators";
 * ```
 */
export function pairwise<S>(): Operator<S, readonly [S, S]> {
	return {
		factory: "pairwise",
		inputs: 1,
		recipe: { ref: "pairwise" },
		body: (ctx) => {
			let prev = ctx.state.get<{ prev: readonly S[] }>()?.prev ?? [];
			for (const w of ctx.deps[0].waves) {
				const pairs: Message[] = [];
				for (const v of w as readonly S[]) {
					if (prev.length > 0) pairs.push(["DATA", [prev[0] as S, v]]);
					prev = [v];
				}
				if (pairs.length > 0) ctx.down(pairs);
			}
			ctx.state.set({ prev });
		},
	};
}

/**
 * A select operator that ends itself at a DATA (take, takeWhile, first; O-take@1's same-wave
 * exception): the COMPLETE goes in the array it was sending, and nothing after that DATA is read,
 * not an ERROR that follows it in the wave or in the snapshot it activates on. It needs the manual
 * ERROR policy, so it reads the DATA of a wave that carries an ERROR to see whether it ends first;
 * in a wave that does not end it, the ERROR ends it without that wave's DATA. `visit` adds what a
 * value sends to `out` and returns true when the operator ends at it.
 */
function ending(visit: (ctx: Ctx, v: unknown, out: Message[]) => boolean): (ctx: Ctx) => void {
	return (ctx) => {
		const source = ctx.deps[0];
		const arrays: Message[][] = [];
		let ended = false;
		for (const w of source.waves) {
			const out: Message[] = [];
			for (const v of w) {
				ended = visit(ctx, v, out);
				if (ended) break;
			}
			if (ended) {
				arrays.push([...out, ["COMPLETE"]]);
				break;
			}
			if (out.length > 0) arrays.push(out);
		}
		const terminal = source.terminal;
		if (!ended && terminal?.kind === "error") {
			ctx.down([["ERROR", terminal.error]]);
			return;
		}
		for (const array of arrays) ctx.down(array);
	};
}

/**
 * Emit the first `n` upstream values, then complete in the array of the nth (O-take@1). n is a
 * nonnegative integer; take(0) completes on activation, whatever its source holds or has ended with.
 *
 * @param n - Number of DATA values to pass before completion.
 * @returns An operator that forwards at most `n` values and then emits COMPLETE.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { take } from "@graphrefly/ts/operators";
 *
 * const firstThree = graph().initNode(take<number>(3), [source]);
 * ```
 * @category operators
 */
export function take<S>(n: number): Operator<S, S> {
	const limit = count("take", n);
	const counting = ending((ctx, v, out) => {
		const seen = (ctx.state.get<{ seen: number }>()?.seen ?? 0) + 1;
		ctx.state.set({ seen });
		out.push(["DATA", v]);
		return seen >= limit;
	});
	return {
		factory: "take",
		inputs: 1,
		opts: { error: "manual" },
		recipe: { ref: "take", config: { n: limit } },
		body: (ctx) => (limit === 0 ? ctx.down([["COMPLETE"]]) : counting(ctx)),
	};
}

/** skip: drop the first `n` DATA values and send the rest, each in the array it came in (O-skip@1).
 * @param n - A nonnegative integer.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { skip } from "@graphrefly/ts/operators";
 * ```
 */
export function skip<S>(n: number): Operator<S, S> {
	const limit = count("skip", n);
	return {
		factory: "skip",
		inputs: 1,
		recipe: { ref: "skip", config: { n: limit } },
		body: (ctx) => {
			let seen = ctx.state.get<{ seen: number }>()?.seen ?? 0;
			for (const w of ctx.deps[0].waves) {
				const kept = w.slice(Math.max(0, limit - seen));
				seen = Math.min(limit, seen + w.length);
				if (kept.length > 0) ctx.down(kept.map((v): Message => ["DATA", v]));
			}
			ctx.state.set({ seen });
		},
	};
}

/**
 * takeWhile: send DATA while `p` holds and complete at the first DATA for which it does not, without
 * sending that one (O-takeWhile@1); the COMPLETE goes in the array it was sending, or alone.
 * @param p - Predicate, or a `define()` definition of one.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { takeWhile } from "@graphrefly/ts/operators";
 * ```
 */
export function takeWhile<S>(p: Callback<(v: S) => boolean>): Operator<S, S> {
	const { fn, ref } = callbackParts("takeWhile", p);
	return {
		factory: "takeWhile",
		inputs: 1,
		opts: { error: "manual" },
		...callbackRecipe("takeWhile", "p", ref),
		body: ending((_ctx, v, out) => {
			if (!fn(v as S)) return true;
			out.push(["DATA", v]);
			return false;
		}),
	};
}

/**
 * first: send the first DATA, or the first for which `p` holds, and complete in the same array
 * (O-first@1). When the source completes without one, first completes without DATA.
 * @param p - Optional predicate, or a `define()` definition of one.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { first } from "@graphrefly/ts/operators";
 * ```
 */
export function first<S>(p?: Callback<(v: S) => boolean>): Operator<S, S> {
	const fn = p === undefined ? () => true : callbackParts("first", p).fn;
	return {
		factory: "first",
		inputs: 1,
		opts: { error: "manual" },
		...optionalRecipe("first", "p", p),
		body: ending((_ctx, v, out) => {
			if (!fn(v as S)) return false;
			out.push(["DATA", v]);
			return true;
		}),
	};
}

/**
 * last: send the last DATA, or the last for which `p` held, with COMPLETE in one array when its
 * source completes normally (O-last@1). An empty source, or one in which nothing matched, completes
 * without DATA; a source ERROR ends it and the candidate is not sent.
 * @param p - Optional predicate, called for every DATA as it comes, or a `define()` definition.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { last } from "@graphrefly/ts/operators";
 * ```
 */
export function last<S>(p?: Callback<(v: S) => boolean>): Operator<S, S> {
	const fn = p === undefined ? () => true : callbackParts("last", p).fn;
	return {
		factory: "last",
		inputs: 1,
		opts: { complete: "manual" },
		...optionalRecipe("last", "p", p),
		body: (ctx) => {
			const source = ctx.deps[0];
			let candidate = ctx.state.get<{ candidate: readonly S[] }>()?.candidate ?? [];
			for (const v of source.waves.flat() as readonly S[]) if (fn(v)) candidate = [v];
			ctx.state.set({ candidate });
			if (source.terminal?.kind === "complete")
				ctx.down([...candidate.map((v): Message => ["DATA", v]), ["COMPLETE"]]);
		},
	};
}

/**
 * merge: send every input's arrays as they came; within one wave, inputs go in declared order
 * (O-merge@1). Its snapshot is the last array it sent that carried DATA, not the latest value among
 * its inputs. It completes when every input has completed, and any input's ERROR ends it; any
 * input's INVALIDATE retracts the output, also when another input supplied it.
 *
 * @returns An operator that forwards the arrays of every dependency.
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { merge } from "@graphrefly/ts/operators";
 *
 * const merged = graph().initNode(merge<number>(), [left, right]);
 * ```
 * @category operators
 */
export function merge<T>(): Operator<T, T> {
	return {
		factory: "merge",
		minInputs: 1,
		recipe: { ref: "merge" },
		body: (ctx) => {
			for (const dep of ctx.deps) sendArrays(ctx, dep.waves);
		},
	};
}

/** @internal Send each nonempty input array as one output array of DATA (R-wave). */
export function sendArrays(ctx: Ctx, waves: readonly (readonly unknown[])[]): void {
	for (const w of waves) if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", v]));
}

/** Options for {@link settle}. */
export interface SettleOpts<S> {
	/** Consecutive no-change waves before declaring convergence + COMPLETE. */
	quietWaves: number;
	/** Optional hard cap on total waves before forced COMPLETE. */
	maxWaves?: number;
	/** Optional comparator; a DATA equal to the previous one does NOT reset the quiet counter. */
	equals?: (a: S, b: S) => boolean;
}

/** Internal settle accumulator state (per-node, R-invocation). */
interface SettleState<S> {
	last?: S;
	hasValue: boolean;
	quiet: number;
	waves: number;
	done: boolean;
}

/**
 * settle: forward each DATA unchanged, watch for convergence, COMPLETE once the source has been
 * quiet for `quietWaves` consecutive waves (or `maxWaves` elapsed). "Wave" = one fn invocation
 * (a DATA batch OR a bare undirty RESOLVED end-of-wave). No polling (R-no-polling) — the counter
 * advances only on real upstream waves. `settle`'s `equals` is an operator-level body comparator.
 * @param opts - Options that configure the helper.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { settle } from "@graphrefly/ts/operators";
 * ```
 */
export function settle<S>(opts: SettleOpts<S>): Operator<S, S> {
	const { quietWaves, maxWaves, equals } = opts;
	if (!Number.isInteger(quietWaves) || quietWaves < 1) {
		throw new RangeError(`settle: quietWaves must be a positive integer (got ${quietWaves})`);
	}
	if (maxWaves != null && (!Number.isInteger(maxWaves) || maxWaves < 1)) {
		throw new RangeError(`settle: maxWaves must be a positive integer when set (got ${maxWaves})`);
	}
	return {
		factory: "settle",
		body: (ctx) => {
			// No `last` key until a value arrives: private state is strict JSON (R-checkpoint@1).
			const st: SettleState<S> = ctx.state.get<SettleState<S>>() ?? {
				hasValue: false,
				quiet: 0,
				waves: 0,
				done: false,
			};
			if (st.done) return;
			st.waves++;
			let sawChange = false;
			eachInputArray<S>(ctx, 0, (next, out) => {
				const isChange = !st.hasValue || equals == null || !equals(st.last as S, next);
				if (isChange) sawChange = true;
				st.last = next;
				st.hasValue = true;
				out.push(["DATA", next]);
			});
			st.quiet = sawChange ? 0 : st.quiet + 1;
			const settled = st.hasValue && st.quiet >= quietWaves;
			const exhausted = maxWaves != null && st.waves >= maxWaves;
			if (settled || exhausted) {
				st.done = true;
				ctx.state.set(st);
				ctx.down([["COMPLETE"]]);
				return;
			}
			ctx.state.set(st);
			// A no-DATA wave that didn't converge → bare undirty RESOLVED is synthesized by the
			// substrate (D49); nothing to emit here.
		},
	};
}

// ── Slice 3 — error-handling control (CSP-2.7, D40) ──
// rescue ABSORBs the source ERROR (the manual ERROR policy) and read the error payload
// from `ctx.deps[0].terminal` (R-terminals). They set the manual COMPLETE policy so a
// normal source COMPLETE is forwarded explicitly — which ALSO sidesteps B40 (the
// completeWhenDepsComplete:true × absorbed-errored-dep auto-complete gap): there is no auto-complete
// to block. valve is a [source, control] gate (state-verb-legitimate control input).

/**
 * rescue: replace an upstream ERROR with a recovered value. On source DATA →
 * forward; on source ERROR → emit `recover(err)` as DATA (if `recover` throws, forward THAT as
 * ERROR); on source COMPLETE → COMPLETE. After recovery the source is terminal-errored (dead) so no
 * further values flow — the recovered value is the final cached value (matches the frozen pure-ts
 * reference; it does NOT auto-COMPLETE, RxJS-`catchError(()=>of(x))` divergence, flagged).
 * @param recover - recover value used by the helper.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { rescue } from "@graphrefly/ts/operators";
 * ```
 */
export function rescue<S>(recover: (err: unknown) => S): Operator<S, S> {
	return {
		factory: "rescue",
		opts: {
			complete: "manual",
			error: "manual",
		},
		body: (ctx) => {
			const terminal = ctx.deps[0].terminal;
			eachInputArray(ctx, 0, (v, out) => {
				out.push(["DATA", v]);
			});
			if (terminal?.kind === "complete") {
				ctx.down([["COMPLETE"]]);
			} else if (terminal?.kind === "error") {
				// ERROR payload absorbed → recover.
				try {
					ctx.down([["DATA", recover(terminal?.kind === "error" ? terminal.error : undefined)]]);
				} catch (e) {
					ctx.down([["ERROR", errorPayload(e, "rescue threw without a valid error payload")]]);
				}
			}
		},
	};
}

/** Options for {@link valve}. */
export interface ValveOpts {
	/**
	 * Optional AbortController (or a `() => AbortController | undefined` factory): on the control's
	 * truthy→falsy edge, `valve` calls `controller.abort()` — cancel an in-flight async boundary
	 * (LLM/fetch) the caller threaded `controller.signal` into. An external-resource cleanup (like
	 * a lifetime cleanup, R-lifetime), NOT an imperative reactive trigger (R-no-imperative).
	 */
	abortInFlight?: AbortController | (() => AbortController | undefined);
}

/**
 * valve: forward the source's DATA only while `control` (dep 1) is truthy; when closed, stay quiet
 * (undirty RESOLVED). `[source, control]` declared deps (the control wave can fire
 * before the source ever delivers). the manual COMPLETE policy — closing the gate (control
 * terminating) does NOT complete the valve; only the SOURCE's terminal (read via
 * the manual policy) is forwarded. The `state`-verb control input is a legitimate external
 * boundary (D4 / D54), not a forbidden imperative trigger.
 * @param opts - Options that configure the helper.
 * @returns A `Operator<S, S>` value.
 * @category operators
 * @example
 * ```ts
 * import { valve } from "@graphrefly/ts/operators";
 * ```
 */
export function valve<S>(opts?: ValveOpts): Operator<unknown, S> {
	const abortInFlight = opts?.abortInFlight;
	return {
		factory: "valve",
		inputs: 2,
		opts: { complete: "manual" },
		body: (ctx) => {
			const sourceArrived = ctx.deps[0].waves.flat().length > 0;
			const controlArrived = ctx.deps[1].waves.flat().length > 0;
			const srcTerminal = ctx.deps[0].terminal;
			const controlValue = ctx.deps[1].value as boolean | undefined;

			if (abortInFlight != null) {
				// Fire abort on the truthy→falsy edge only (never on activation / no prior state).
				const prev = ctx.state.get<{ ctl: boolean | undefined }>();
				if (prev?.ctl === true && !controlValue) {
					const c = typeof abortInFlight === "function" ? abortInFlight() : abortInFlight;
					c?.abort();
				}
				ctx.state.set({
					ctl: controlValue === true ? true : controlValue == null ? undefined : false,
				});
			}

			if (controlValue) {
				if (sourceArrived) {
					eachInputArray(ctx, 0, (v, out) => {
						out.push(["DATA", v]);
					});
				} else {
					// Gate just opened this wave (control fired, source didn't): re-emit the last source value.
					const srcLatest = ctx.deps[0].value;
					if (controlArrived && srcLatest !== undefined) ctx.down([["DATA", srcLatest as S]]);
				}
			}
			// Then the source's terminal, after values that came with it; a control terminal is
			// absorbed by the manual COMPLETE policy. A closed gate sends nothing (the kernel's RESOLVED).
			if (srcTerminal?.kind === "complete") ctx.down([["COMPLETE"]]);
			else if (srcTerminal?.kind === "error")
				ctx.down([["ERROR", srcTerminal?.kind === "error" ? srcTerminal.error : undefined]]);
		},
	};
}
