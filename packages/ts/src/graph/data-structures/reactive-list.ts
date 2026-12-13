import { moduleName } from "../module-naming.js";
/**
 * Reactive positional list (CSP-2.8, D54/D60) — the two-port collection template.
 *
 * Shape (D60 + review #2): a mutable array BACKEND (the single materialized state) + the shared
 * {@link collectionCore} two ports — a DELTA stream ({@link ReactiveList.delta}, one event per
 * mutation, O(1)) and a lazy SNAPSHOT ({@link ReactiveList.snapshot}, materialized only when
 * {@link ReactiveList.request} is written). Mutation input is D54 A3 hybrid: ergonomic imperative methods (the
 * external boundary, state-verb-legitimate, D4) + `appendFrom(src)` widening (an in-graph producer
 * drives the list with zero imperative glue). Synchronous quick-reads (`at`/`size`/`toArray`) are
 * the deliberately-non-reactive peek for cold/imperative reads (D60).
 *
 * Per-language (D6/D24, never in parity, no conformance).
 */

import type { Ctx } from "../../ctx/types.js";
import { attachableInput } from "../../node/attachable-input.js";
import { Node } from "../../node/node.js";
import { errorPayload, type Message } from "../../protocol/messages.js";
import type { Graph } from "../graph.js";
import type { Operator } from "../operators.js";
import { trimHeadOverflow } from "../policies/collection.js";
import type { ReactiveOpt } from "../policies/types.js";
import { registerCollectionHold, restoredCollectionHandle } from "../restored-modules.js";
import type { ListChange } from "./change.js";
import {
	type CollectionCore,
	type CollectionCoreOptions,
	collectionCore,
	type PlaceMember,
} from "./core.js";

export type ReactiveListOpt<T> = ReactiveOpt<T>;

export interface ReactiveListOptions extends CollectionCoreOptions {
	/**
	 * Head-trim capacity policy (D72). A static number becomes a constant policy node; a Node-valued
	 * maxSize (a node of the same graph) becomes a declared policy dep that trims on policy changes.
	 */
	maxSize?: ReactiveListOpt<number>;
}

export interface ReactiveList<T> {
	/** DELTA stream: one {@link ListChange} per mutation (O(1)). Subscribe to observe events. */
	readonly delta: Node<ListChange<T>>;
	/** SNAPSHOT quiet node: a write to `request` → one `readonly T[]` (lazy O(n)). */
	readonly snapshot: Node<readonly T[]>;
	/** REQUEST state: each live write asks {@link snapshot} for one materialization. */
	readonly request: Node<true>;
	/** Current entry count (O(1), synchronous non-reactive read). */
	readonly size: number;
	/** Positional access (O(1)); negative indices Python-style; `undefined` out of range. Sync read. */
	at(index: number): T | undefined;
	/** Full current contents (O(n), fresh defensive copy). Sync non-reactive read (cold-start peek). */
	toArray(): readonly T[];
	append(value: T): void;
	/** Append all values; one delta event + one snapshot-arm. No-op if `values` is empty. */
	appendMany(values: readonly T[]): void;
	/** Insert at `index` (0..size). Throws `RangeError` out of range. */
	insert(index: number, value: T): void;
	/** Insert all at `index` as one op. No-op if `values` is empty. Throws out of range. */
	insertMany(index: number, values: readonly T[]): void;
	/** Remove and return the value at `index` (default last; negative Python-style). Throws if empty/out of range. */
	pop(index?: number): T;
	clear(): void;
	/** D54 widening: every value from `src` is appended. Returns a disposer. */
	appendFrom(src: Node<T>): () => void;
	/** Release the widening subscriptions (idempotent). */
	dispose(): void;
}

/** Default mutable-array backend (D60 first-cut; pluggable persistent/immutable backend deferred). */
class ListBackend<T> {
	private _version = 0;
	private readonly buf: T[];

	constructor(initial?: readonly T[], maxSize?: number) {
		this.buf = initial ? [...initial] : [];
		trimHeadOverflow(this.buf, { maxSize });
	}

	get version(): number {
		return this._version;
	}

	get size(): number {
		return this.buf.length;
	}

	at(index: number): T | undefined {
		if (!Number.isInteger(index)) return undefined;
		const i = index >= 0 ? index : this.buf.length + index;
		return i < 0 || i >= this.buf.length ? undefined : this.buf[i];
	}

	snapshot(): readonly T[] {
		return [...this.buf];
	}

	append(value: T): void {
		this.buf.push(value);
		this._version += 1;
	}

	appendMany(values: readonly T[]): void {
		if (values.length === 0) return;
		for (const v of values) this.buf.push(v);
		this._version += 1;
	}

	insert(index: number, value: T): void {
		if (!Number.isInteger(index) || index < 0 || index > this.buf.length)
			throw new RangeError(`insert: index ${index} out of range [0, ${this.buf.length}]`);
		this.buf.splice(index, 0, value);
		this._version += 1;
	}

	insertMany(index: number, values: readonly T[]): void {
		if (!Number.isInteger(index) || index < 0 || index > this.buf.length)
			throw new RangeError(`insertMany: index ${index} out of range [0, ${this.buf.length}]`);
		if (values.length === 0) return;
		this.buf.splice(index, 0, ...values);
		this._version += 1;
	}

	pop(index: number): T {
		if (this.buf.length === 0) throw new RangeError("pop from empty list");
		if (!Number.isInteger(index)) throw new RangeError(`pop: index ${index} must be an integer`);
		const i = index >= 0 ? index : this.buf.length + index;
		if (i < 0 || i >= this.buf.length) throw new RangeError(`pop: index ${index} out of range`);
		const [v] = this.buf.splice(i, 1);
		this._version += 1;
		return v as T;
	}

	clear(): number {
		const n = this.buf.length;
		if (n === 0) return 0;
		this.buf.length = 0;
		this._version += 1;
		return n;
	}

	enforceMaxSize(maxSize?: number): number {
		const removed = trimHeadOverflow(this.buf, { maxSize }).length;
		if (removed > 0) this._version += 1;
		return removed;
	}
}

/**
 * Create a reactive list (D54/D60) in `graph`. The DELTA + SNAPSHOT ports + REQUEST state come from
 * the shared {@link collectionCore}; this layer adds the typed list method surface + backend.
 *
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { reactiveList } from "@graphrefly/ts/data-structures";
 *
 * const g = graph();
 * const list = reactiveList<number>(g, [1]);
 * // observe events:
 * list.delta.subscribe((msgs) => {
 *   for (const [type, change] of msgs) if (type === "DATA") console.log("Δ", change);
 * });
 * list.append(2);                 // delta: {kind:"append", value:2}
 * // request the snapshot: write `true` to the `list.request` state node; a subscriber of
 * // `list.snapshot` then receives [1, 2].
 * list.toArray();                 // [1, 2]   (synchronous non-reactive read)
 * ```
 * @param graph - The graph that builds the list's nodes.
 * @param initial - Optional initial list contents.
 * @param options - Optional name and capacity policy.
 * @returns A reactive list with DELTA and lazy SNAPSHOT ports plus imperative mutation helpers.
 * @category data-structures
 */
export function reactiveList<T>(
	graph: Graph,
	initial?: readonly T[],
	options: ReactiveListOptions = {},
): ReactiveList<T> {
	return createReactiveList(graph, initial, options);
}

/** @internal {@link reactiveList}; a restore gives `place`. */
export function createReactiveList<T>(
	graph: Graph,
	initial: readonly T[] | undefined,
	options: ReactiveListOptions,
	place?: PlaceMember,
): ReactiveList<T> {
	const { maxSize } = options;
	const name = moduleName(graph, options.name, "reactiveList");

	function isNodeOpt(x: ReactiveListOpt<number> | undefined): x is Node<number> {
		return x instanceof Node;
	}

	function validateMaxSize(v: number): number {
		if (!Number.isFinite(v) || !Number.isInteger(v) || v < 1)
			throw new RangeError(`reactiveList: maxSize must be a positive integer (got ${v})`);
		return v;
	}

	const initialMaxSize = isNodeOpt(maxSize) ? undefined : maxSize;
	const backend = new ListBackend<T>(
		initial,
		initialMaxSize === undefined ? undefined : validateMaxSize(initialMaxSize),
	);
	const restorable = options.name !== undefined && maxSize === undefined;
	const core: CollectionCore<readonly T[], ListChange<T>> = collectionCore(
		graph,
		backend,
		"reactiveList",
		{ ...options, name },
		restorable
			? {
					deltaRef: "reactiveList.delta",
					snapshotRef: "reactiveList.snapshot",
					requestRef: "reactiveList.request",
					backendState: () => backend.snapshot(),
				}
			: undefined,
		place,
	);
	const binds: Array<() => void> = [];
	const bindDeps = new WeakSet<Node<unknown>>();
	let capacityPolicy: Node<number> | undefined;
	let apply: Node<ListChange<T>> | undefined;
	let releaseApply = () => {};
	let currentMaxSize = initialMaxSize;

	function emitTrimmed(n: number): void {
		if (n > 0) core.emit({ kind: "trimHead", n });
	}

	function enforceCapacity(): void {
		emitTrimmed(backend.enforceMaxSize(currentMaxSize));
	}

	const applyBody = (ctx: Ctx): void => {
		const deps = apply?.deps ?? [];
		for (let i = 0; i < ctx.deps.length; i++) {
			const dep = deps[i];
			if (dep === capacityPolicy) {
				const latest = ctx.deps[i].value;
				if (latest !== undefined) currentMaxSize = validateMaxSize(latest as number);
				continue;
			}
			if (dep && bindDeps.has(dep)) {
				for (const value of ctx.deps[i].waves.flat() as readonly T[]) {
					backend.append(value);
					core.emit({ kind: "append", value });
					enforceCapacity();
				}
			}
		}
		enforceCapacity();
	};

	// The folders the collection binds attach to its apply node, which rewires itself to them.
	const folders = attachableInput();
	function ensureApply(): Node<ListChange<T>> {
		if (apply !== undefined) return apply;
		const op: Operator<unknown, ListChange<T>> = {
			factory: "reactiveList.capacityPolicy",
			body: applyBody,
			opts: { setup: folders.setup },
		};
		const deps = capacityPolicy ? [capacityPolicy as Node<unknown>] : [];
		apply = graph.initNode(op, deps, {
			name: name ? `${name}/capacityPolicy` : undefined,
			meta: { kind: "collection_policy_apply", collection: "reactiveList" },
		});
		folders.bind(apply as Node<unknown>);
		releaseApply = graph.retain(apply);
		return apply;
	}

	function constPolicyNode(value: number): Node<number> {
		const op: Operator<never, number> = {
			factory: "reactiveList.maxSizePolicy",
			body: () => {},
			opts: { initial: value },
		};
		return graph.initNode(op, [], {
			name: name ? `${name}/maxSizePolicy` : undefined,
			meta: { kind: "collection_policy", collection: "reactiveList", policy: "maxSize" },
		});
	}

	if (maxSize !== undefined) {
		capacityPolicy = isNodeOpt(maxSize) ? maxSize : constPolicyNode(validateMaxSize(maxSize));
		ensureApply();
	}

	let disposed = false;
	const handle: ReactiveList<T> = {
		delta: core.delta,
		get snapshot() {
			return core.snapshot;
		},
		get request() {
			return core.request;
		},

		get size(): number {
			return backend.size;
		},
		at(index: number): T | undefined {
			return backend.at(index);
		},
		toArray(): readonly T[] {
			return backend.snapshot();
		},

		append(value: T): void {
			backend.append(value);
			core.emit({ kind: "append", value });
			enforceCapacity();
		},
		appendMany(values: readonly T[]): void {
			if (values.length === 0) return;
			const copy = [...values];
			backend.appendMany(copy);
			core.emit({ kind: "appendMany", values: copy });
			enforceCapacity();
		},
		insert(index: number, value: T): void {
			backend.insert(index, value);
			core.emit({ kind: "insert", index, value });
			enforceCapacity();
		},
		insertMany(index: number, values: readonly T[]): void {
			if (values.length === 0) {
				// still validate the index (mirror backend) so an out-of-range empty insert throws
				backend.insertMany(index, values);
				return;
			}
			const copy = [...values];
			backend.insertMany(index, copy);
			core.emit({ kind: "insertMany", index, values: copy });
			enforceCapacity();
		},
		pop(index = -1): T {
			const resolved = index < 0 ? backend.size + index : index;
			const value = backend.pop(index);
			core.emit({ kind: "pop", index: resolved, value });
			return value;
		},
		clear(): void {
			const count = backend.clear();
			if (count > 0) core.emit({ kind: "clear", count });
		},

		appendFrom(src: Node<T>): () => void {
			const op: Operator<T, T> = {
				factory: "reactiveList.bindSource",
				body: (ctx: Ctx) => {
					const out: Message[] = [];
					try {
						for (const value of ctx.deps[0].waves.flat() as readonly T[]) {
							out.push(["DATA", value]);
						}
					} catch (e) {
						out.push(["ERROR", errorPayload(e, "reactiveList.bindSource failed")]);
					}
					ctx.down(out);
				},
			};
			const folder = graph.initNode(op, [src], {
				name: name ? moduleName(graph, undefined, `${name}/bind`) : undefined,
				meta: { kind: "collection_bind_source", collection: "reactiveList" },
			});
			bindDeps.add(folder as Node<unknown>);
			ensureApply();
			const detach = folders.attach(folder as Node<unknown>);
			let active = true;
			const dispose = () => {
				if (!active) return;
				active = false;
				detach();
			};
			binds.push(dispose);
			return dispose;
		},
		dispose(): void {
			disposed = true;
			for (const d of binds) d();
			binds.length = 0;
			releaseApply();
		},
	};
	// The collection holds nothing from construction; its apply is held when made.
	registerCollectionHold(handle, { hold: () => {}, disposed: () => disposed });
	return handle;
}

/**
 * The restored reactiveList named `name` in a graph restoreGraph built (graphrefly-ts:D215): the
 * handle its restore made, so the host writes through the collection's own API. The first call
 * gives the handle; a later call gives the same handle; a call after its `dispose()` is
 * refused. Write through the handle: a write that bypasses it before this call is not refused
 * but is not reliably seen (see restoreGraph).
 *
 * @param graph - A graph restoreGraph returned.
 * @param name - The collection's name.
 * @returns The collection's handle.
 * @category data-structures
 * @example
 * ```ts
 * import { reactiveList, reactiveListOf } from "@graphrefly/ts/data-structures";
 * import { defaultRestoreRegistry, graph, restoreGraph } from "@graphrefly/ts/graph";
 *
 * const original = graph();
 * reactiveList<number>(original, [1, 2], { name: "list" });
 * const restored = restoreGraph(original.checkpoint(), { registry: defaultRestoreRegistry });
 * const list = reactiveListOf<number>(restored, "list");
 * list.append(3);
 * ```
 */
export function reactiveListOf<T>(graph: Graph, name: string): ReactiveList<T> {
	return restoredCollectionHandle<ReactiveList<T>>("reactiveListOf", "reactiveList", graph, name);
}
