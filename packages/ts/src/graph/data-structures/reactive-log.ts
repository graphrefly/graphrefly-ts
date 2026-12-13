import { moduleName } from "../module-naming.js";
/**
 * Reactive append-only log (CSP-2.8, D54/D60) — two-port collection with incremental views.
 *
 * Shape = the shared {@link collectionCore} two ports over an array (or ring-buffer if `maxSize`)
 * BACKEND (D60). Specializations (D60 #5 / review #5):
 *   - SNAPSHOT (the full `readonly T[]`) is the lazy request-served port like the others, BUT the log's main
 *     consumption is INCREMENTAL: `tail()` / `slice()` / `scan()` re-derive on the DELTA backbone
 *     (dep=[delta]), folding each appended value as it arrives — NOT re-scanning a pushed full array.
 *   - `append(undefined)` throws: `undefined` is the substrate SENTINEL (R-messages / R-sentinel),
 *     not a valid value.
 *   - empty log: the snapshot is `[]` (a real empty array); a never-appended `scan` seeds its initial.
 *   - `attach(upstream)` = the D54 widening (a declared input-fold dep), NOT an imperative subscribe.
 *   - {@link mergeReactiveLogs} is a DECLARED-DEP merge (deps=[...delta streams]).
 *   - storage persistence = D57 (binding-layer observe-sink), out of scope here.
 *
 * Per-language (D6/D24, never in parity, no conformance).
 */

import type { Ctx } from "../../ctx/types.js";
import { makeNodeBeside, type Node } from "../../node/node.js";
import type { GraphCheckpointJson } from "../checkpoint.js";
import type { Graph } from "../graph.js";
import { trimHeadOverflow } from "../policies/collection.js";
import type { ViewCachePolicy } from "../policies/types.js";
import { registerCollectionHold, restoredCollectionHandle } from "../restored-modules.js";
import type { LogChange } from "./change.js";
import {
	type CollectionCore,
	type CollectionCoreOptions,
	collectionCore,
	lightReactiveView,
	type PlaceMember,
	type ReactiveView,
	ViewMemoCache,
} from "./core.js";

export interface ReactiveLogOptions extends CollectionCoreOptions {
	/** Ring-buffer cap: appends past `maxSize` evict the oldest (head-trim, append-only-safe). */
	maxSize?: number;
	/** Static D80 memo policy for D121 light views. Eviction does not dispose returned views. */
	viewCache?: ViewCachePolicy;
}

export interface ReactiveLog<T> {
	readonly delta: Node<LogChange<T>>;
	/** SNAPSHOT quiet node: a write to `request` → full `readonly T[]` (lazy O(n)). For incremental use {@link tail}, {@link slice}, or {@link scan}. */
	readonly snapshot: Node<readonly T[]>;
	/** REQUEST state: each live write asks {@link snapshot} for one materialization. */
	readonly request: Node<true>;
	/** Entry count (O(1)). Sync non-reactive read. */
	readonly size: number;
	/** Positional access (O(1)); negative Python-style; `undefined` out of range. Sync read. */
	at(index: number): T | undefined;
	/** Full contents (O(n) fresh copy). Sync non-reactive read (cold-start peek). */
	toArray(): readonly T[];
	/** Append one value. Throws on `undefined` (substrate SENTINEL, R-messages). */
	append(value: T): void;
	/** Append many; one delta event. No-op if empty. Throws if any value is `undefined`. */
	appendMany(values: readonly T[]): void;
	clear(): void;
	/** Remove the first `n` entries (clamped to size). */
	trimHead(n: number): void;
	/**
	 * Incremental tail view: a derived node emitting the last `n` entries, recomputed on each delta
	 * (dep=[delta], D60 #5a). Memoized per `n` until {@link dispose}; use stable ranges for
	 * long-lived logs. Subscribe to keep it live.
	 */
	tail(n: number): Node<readonly T[]>;
	/**
	 * Incremental positional view: a derived node emitting `toArray().slice(start, stop)`,
	 * recomputed on each delta (dep=[delta], D60 #5a). Memoized per `[start, stop]` until
	 * {@link dispose}; use stable ranges for long-lived logs.
	 */
	slice(start: number, stop?: number): Node<readonly T[]>;
	/**
	 * D121 light page view: `delta` forwards parent log mutations, and `snapshot` is a quiet node served through `request`
	 * that materializes the current page on demand.

	 * `dispose()` ends the view's `request` (COMPLETE): a later write is refused as ended.
	 */
	page(offset: number, limit: number): ReactiveView<LogChange<T>, readonly T[]>;
	/**
	 * Incremental running aggregate over appended values (dep=[delta], D60 #5a). O(1) per append —
	 * folds only the new values each delta; resets on `clear`/`trimHead` (a non-append delta) via a
	 * full re-fold. Emits the current accumulator on every mutation; seeds `initial` on an empty log.
	 */
	scan<A>(initial: A, step: (acc: A, value: T) => A): Node<A>;
	/** D54 widening: every value from `src` is appended. Returns a disposer. */
	attach(src: Node<T>): () => void;
	dispose(): void;
}

/** Default array / ring-buffer backend (D60 first-cut; persistent backend deferred). */
class LogBackend<T> {
	private _version = 0;
	private buf: T[];
	private readonly maxSize?: number;

	constructor(initial?: readonly T[], maxSize?: number) {
		if (maxSize !== undefined && maxSize < 1)
			throw new RangeError("reactiveLog: maxSize must be >= 1");
		this.maxSize = maxSize;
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
		trimHeadOverflow(this.buf, { maxSize: this.maxSize });
		this._version += 1;
	}
	appendMany(values: readonly T[]): void {
		if (values.length === 0) return;
		for (const v of values) this.buf.push(v);
		trimHeadOverflow(this.buf, { maxSize: this.maxSize });
		this._version += 1;
	}
	clear(): number {
		const n = this.buf.length;
		if (n === 0) return 0;
		this.buf.length = 0;
		this._version += 1;
		return n;
	}
	trimHead(n: number): number {
		if (!Number.isInteger(n) || n < 0)
			throw new RangeError(`trimHead: n must be a non-negative integer (got ${n})`);
		if (n === 0 || this.buf.length === 0) return 0;
		const removed = Math.min(n, this.buf.length);
		this.buf.splice(0, removed);
		this._version += 1;
		return removed;
	}
}

function rejectUndefined<T>(value: T, ctx: string): void {
	// R-messages / R-sentinel (D60 #5): undefined is the substrate SENTINEL, not a valid value.
	if (value === undefined)
		throw new TypeError(
			`${ctx}: undefined is the substrate SENTINEL, not a valid value — use null`,
		);
}

/**
 * Create an append-only reactive log (D54/D60) in `graph`. DELTA + lazy SNAPSHOT + REQUEST via
 * {@link collectionCore}; this layer adds the typed append surface + incremental view/scan.
 * A `page` view's `dispose()` ends its `request` with COMPLETE in the same release: afterwards a
 * write to that `request` is refused because the node has ended ("this node has ended
 * (R-terminals)"), and a subscriber gets its last value and the COMPLETE.
 * @param graph - The graph that builds the log's nodes.
 * @param initial - Optional initial log contents.
 * @param options - Optional name, ring-buffer cap, and view memo policy.
 * @returns A `ReactiveLog<T>` value.
 * @category data-structures
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { reactiveLog } from "@graphrefly/ts/data-structures";
 *
 * const log = reactiveLog<string>(graph(), [], { maxSize: 100 });
 * log.append("started");
 * ```
 */
export function reactiveLog<T>(
	graph: Graph,
	initial?: readonly T[],
	options: ReactiveLogOptions = {},
): ReactiveLog<T> {
	return createReactiveLog(graph, initial, options);
}

/** @internal {@link reactiveLog}; a restore gives `place`. */
export function createReactiveLog<T>(
	graph: Graph,
	initial: readonly T[] | undefined,
	options: ReactiveLogOptions,
	place?: PlaceMember,
): ReactiveLog<T> {
	const { maxSize, viewCache, ...coreOpts } = options;
	const name = moduleName(graph, options.name, "reactiveLog");
	const backend = new LogBackend<T>(initial, maxSize);
	const restoreConfig =
		coreOpts.name !== undefined
			? ({
					...(maxSize !== undefined ? { maxSize } : {}),
				} as GraphCheckpointJson)
			: undefined;
	const core: CollectionCore<readonly T[], LogChange<T>> = collectionCore(
		graph,
		backend,
		"reactiveLog",
		{ ...coreOpts, name },
		restoreConfig !== undefined
			? {
					deltaRef: "reactiveLog.delta",
					snapshotRef: "reactiveLog.snapshot",
					requestRef: "reactiveLog.request",
					config: restoreConfig,
					backendState: () => backend.snapshot(),
				}
			: undefined,
		place,
	);
	const binds: Array<() => void> = [];
	const tailMemo = new Map<number, Node<readonly T[]>>();
	const sliceMemo = new Map<string, Node<readonly T[]>>();
	const pageMemo = new ViewMemoCache<string, ReactiveView<LogChange<T>, readonly T[]>>(viewCache);

	let disposed = false;
	const handle: ReactiveLog<T> = {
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
			rejectUndefined(value, "reactiveLog.append");
			backend.append(value);
			core.emit({ kind: "append", value });
		},
		appendMany(values: readonly T[]): void {
			if (values.length === 0) return;
			for (const v of values) rejectUndefined(v, "reactiveLog.appendMany");
			const copy = [...values];
			backend.appendMany(copy);
			core.emit({ kind: "appendMany", values: copy });
		},
		clear(): void {
			const count = backend.clear();
			if (count > 0) core.emit({ kind: "clear", count });
		},
		trimHead(n: number): void {
			const removed = backend.trimHead(n);
			if (removed > 0) core.emit({ kind: "trimHead", n: removed });
		},

		tail(n: number): Node<readonly T[]> {
			if (!Number.isInteger(n) || n < 0)
				throw new RangeError(`tail: n must be a non-negative integer (got ${n})`);
			const hit = tailMemo.get(n);
			if (hit !== undefined) return hit;
			// Incremental on the DELTA backbone (D60 #5a): each delta re-reads the backend's current
			// tail (the backend is this structure's own materialized state, D60 #1 — not a foreign
			// .cache peek). The tail does not consume the delta value, it fires on arm.
			const tnode = makeNodeBeside<readonly T[]>(
				[core.delta as Node<unknown>],
				(ctx: Ctx) => {
					const all = backend.snapshot();
					ctx.down([["DATA", n === 0 ? [] : all.slice(Math.max(0, all.length - n))]]);
				},
				{ factory: "reactiveLog.tail", name: moduleName(graph, undefined, `${name}/tail`) },
			);
			tailMemo.set(n, tnode);
			return tnode;
		},

		slice(start: number, stop?: number): Node<readonly T[]> {
			if (!Number.isInteger(start) || start < 0) {
				throw new RangeError(`slice: start must be a non-negative integer (got ${start})`);
			}
			if (stop !== undefined && (!Number.isInteger(stop) || stop < 0)) {
				throw new RangeError(`slice: stop must be a non-negative integer (got ${stop})`);
			}
			const key = `${start}:${stop ?? ""}`;
			const hit = sliceMemo.get(key);
			if (hit !== undefined) return hit;
			// Incremental on the DELTA backbone (D60 #5a): each delta re-reads this log's own
			// backend slice. The backend is the single materialized state (D60), not a dep cache.
			const snode = makeNodeBeside<readonly T[]>(
				[core.delta as Node<unknown>],
				(ctx: Ctx) => {
					ctx.down([["DATA", backend.snapshot().slice(start, stop)]]);
				},
				{ factory: "reactiveLog.slice", name: moduleName(graph, undefined, `${name}/slice`) },
			);
			sliceMemo.set(key, snode);
			return snode;
		},

		page(offset: number, limit: number): ReactiveView<LogChange<T>, readonly T[]> {
			if (!Number.isInteger(offset) || offset < 0) {
				throw new RangeError(`page: offset must be a non-negative integer (got ${offset})`);
			}
			if (!Number.isInteger(limit) || limit < 0) {
				throw new RangeError(`page: limit must be a non-negative integer (got ${limit})`);
			}
			const key = `${offset}:${limit}`;
			const hit = pageMemo.get(key);
			if (hit !== undefined) return hit;
			const materialize = (): readonly T[] => backend.snapshot().slice(offset, offset + limit);
			let view: ReactiveView<LogChange<T>, readonly T[]>;
			view = lightReactiveView<LogChange<T>, readonly T[]>(graph, core.delta as Node<unknown>, {
				...coreOpts,
				factory: "reactiveLog.page",
				name: name ? moduleName(graph, undefined, `${name}/page`) : undefined,
				materializeSnapshot: materialize,
				onDispose: () => {
					pageMemo.deleteValue(view);
				},
			});
			pageMemo.set(key, view);
			return view;
		},

		scan<A>(initial: A, step: (acc: A, value: T) => A): Node<A> {
			// Incremental fold on the delta backbone: keep the accumulator + processed-count in
			// ctx.state; fold only the new tail each append; full re-fold on a shrink (clear/trimHead).
			return makeNodeBeside<A>(
				[core.delta as Node<unknown>],
				(ctx: Ctx) => {
					const st = ctx.state.get<{ acc: A; processed: number }>() ?? {
						acc: initial,
						processed: 0,
					};
					const all = backend.snapshot();
					if (all.length < st.processed || (maxSize !== undefined && all.length <= st.processed)) {
						// Shrink or ring-buffer overwrite: re-fold from the current backend snapshot.
						let acc = initial;
						for (const v of all) acc = step(acc, v);
						st.acc = acc;
						st.processed = all.length;
					} else {
						for (let i = st.processed; i < all.length; i++) st.acc = step(st.acc, all[i] as T);
						st.processed = all.length;
					}
					ctx.state.set(st);
					ctx.down([["DATA", st.acc]]);
				},
				{ factory: "reactiveLog.scan", name: moduleName(graph, undefined, `${name}/scan`) },
			);
		},

		attach(src: Node<T>): () => void {
			const dispose = core.bindSource(src, (value: T) => {
				rejectUndefined(value, "reactiveLog.attach");
				backend.append(value);
				core.emit({ kind: "append", value });
			});
			binds.push(dispose);
			return dispose;
		},
		dispose(): void {
			disposed = true;
			for (const d of binds) d();
			binds.length = 0;
			tailMemo.clear();
			sliceMemo.clear();
			pageMemo.disposeAll();
		},
	};
	// The collection holds nothing from construction; its apply is held when made.
	registerCollectionHold(handle, { hold: () => {}, disposed: () => disposed });
	return handle;
}

/**
 * The restored reactiveLog named `name` in a graph restoreGraph built (graphrefly-ts:D215): the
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
 * import { reactiveLog, reactiveLogOf } from "@graphrefly/ts/data-structures";
 * import { defaultRestoreRegistry, graph, restoreGraph } from "@graphrefly/ts/graph";
 *
 * const original = graph();
 * reactiveLog<number>(original, [1], { name: "log" });
 * const restored = restoreGraph(original.checkpoint(), { registry: defaultRestoreRegistry });
 * const log = reactiveLogOf<number>(restored, "log");
 * log.append(2);
 * ```
 */
export function reactiveLogOf<T>(graph: Graph, name: string): ReactiveLog<T> {
	return restoredCollectionHandle<ReactiveLog<T>>("reactiveLogOf", "reactiveLog", graph, name);
}

/**
 * Fan-in N reactive logs into one merged DELTA stream (D60 #5e — a DECLARED-DEP merge, NOT the old
 * internal-subscribe island). The returned node declares each log's `delta` as a dep (`partial`)
 * and re-emits every change it sees — describe shows `log[i].delta → merged` truthfully (D45).
 * For the merged SNAPSHOT, fold the merged delta with {@link ReactiveLog.scan}-style logic, or
 * demand each source's snapshot independently.
 * @param logs - logs value used by the helper.
 * @returns A `Node<LogChange<T>>` value.
 * @category data-structures
 * @example
 * ```ts
 * import { mergeReactiveLogs } from "@graphrefly/ts/data-structures";
 * ```
 */
export function mergeReactiveLogs<T>(logs: readonly ReactiveLog<T>[]): Node<LogChange<T>> {
	const deps = logs.map((l) => l.delta as Node<unknown>);
	return makeNodeBeside<LogChange<T>>(
		deps,
		(ctx: Ctx) => {
			const changes: LogChange<T>[] = [];
			for (const dep of ctx.deps) {
				for (const c of dep.waves.flat()) changes.push(c as LogChange<T>);
			}
			ctx.down(changes.map((v) => ["DATA", v] as const));
		},
		{ factory: "mergeReactiveLogs" },
	);
}

/**
 * Standalone incremental scan over a reactive log. Equivalent to `log.scan(initial, step)`;
 * provided for pipe-builder and helper-composition call sites.
 * @param log - log value used by the helper.
 * @param initial - initial value used by the helper.
 * @param step - step value used by the helper.
 * @returns A `Node<A>` value.
 * @category data-structures
 * @example
 * ```ts
 * import { scanLog } from "@graphrefly/ts/data-structures";
 * ```
 */
export function scanLog<T, A>(
	log: ReactiveLog<T>,
	initial: A,
	step: (acc: A, value: T) => A,
): Node<A> {
	return log.scan(initial, step);
}
