import { moduleName } from "../module-naming.js";
/**
 * Reactive key–value map (CSP-2.8, D54/D60/D68) — two-port collection with policy opts.
 *
 * Shape = the shared {@link collectionCore} two ports over a `Map` BACKEND (D60). Specializations
 * (D60 #3 / review #3):
 *   - TTL/LRU are node-as-opt policies (D68). Static `maxSize` / `defaultTtl` values become constant
 *     policy deps; Node-valued opts are declared deps. The graph-visible `reactiveMap.apply` node is
 *     the normal backend mutation path and emits the public delta payloads it materializes.
 *   - LAZY TTL (no background timer): expiry is checked at read (`get`/`has`) + at synchronous
 *     snapshot materialization (`toMap`/`pruneExpired`). A read/prune that deletes an expired key
 *     emits the normal delta `delete{reason:"expired"}` (D61). Snapshot demand uses an internal pull
 *     `snapshotPrep` node: it prunes expired entries and reads the backend once, then public
 *     `snapshot` and `delta` derive from that declared prep payload. No snapshot fn drives its own
 *     dep (D37).
 *   - delete-reason enum {expired|lru-evict|archived|explicit} on the delta (D60 #3c).
 *   - LRU `maxSize`: an over-cap `set` evicts the oldest, emitting a `delete{reason:"lru-evict"}`.
 *     A live-key `get`/`has` touches LRU order WITHOUT a version bump (internal, D60 #3d).
 *   - retention (score-archive, D72): `retention.maxSize` is a value-or-Node numeric policy and
 *     the static scorer selects archive victims through the normal `reactiveMap.apply` path.
 *
 * Per-language (D6/D24, never in parity, no conformance — the substrate pull is already C-16).
 */

import { type Ctx, markRequestFirstRun, type NodeFn, requestWrites } from "../../ctx/types.js";
import { strictCanonicalJsonBytes } from "../../json/codec.js";
import { attachableInput, rewireBy } from "../../node/attachable-input.js";
import { Node } from "../../node/node.js";
import { errorPayload, type Message } from "../../protocol/messages.js";
import { registerBackendStateContributor } from "../checkpoint.js";
import { type Graph, hostOfGraph } from "../graph.js";
import { initNode, type Operator } from "../operators.js";
import {
	deadlines,
	lruKeys,
	PolicyInputs,
	type PolicyOpt,
	type ScoredEntry,
	selectRetentionVictims,
	trimHeadOverflow,
} from "../policies/collection.js";
import type { ReactiveOpt, RetentionPolicy, ViewCachePolicy } from "../policies/types.js";
import { registerCollectionHold, restoredCollectionHandle } from "../restored-modules.js";
import { timer } from "../sources.js";
import type { MapChange } from "./change.js";
import {
	type CollectionCoreOptions,
	lightReactiveView,
	type PlaceMember,
	placeNow,
	type ReactiveView,
	ViewMemoCache,
} from "./core.js";

export type ReactiveMapOpt<T> = ReactiveOpt<T>;

export interface ReactiveMapRetentionEntry<K, V> {
	readonly key: K;
	readonly value: V;
}

export interface ReactiveMapRetentionPolicy<K, V>
	extends RetentionPolicy<ReactiveMapRetentionEntry<K, V>> {
	/** Archive capacity. Unlike LRU, zero is allowed and archives every live entry. */
	readonly maxSize?: ReactiveMapOpt<number>;
	/** Higher scores are retained; lowest finite scores are archived first. */
	score(entry: ReactiveMapRetentionEntry<K, V>): number;
}

interface ResolvedRetentionPolicy<K, V> {
	readonly maxSize?: number;
	score(entry: ReactiveMapRetentionEntry<K, V>): number;
}

export interface ReactiveMapOptions<K = unknown, V = unknown> extends CollectionCoreOptions {
	/**
	 * LRU cap as a node-as-opt policy (D68). A static number is a constant policy config; a Node (of
	 * the same graph) becomes a declared dep of `reactiveMap.apply`.
	 */
	maxSize?: ReactiveMapOpt<number>;
	/**
	 * Default TTL in milliseconds as a node-as-opt policy (D68). Per-call `set(...,{ttl})` overrides.
	 * Lazy expiry only; no active timer in this cut.
	 */
	defaultTtl?: ReactiveMapOpt<number>;
	/**
	 * Score-based retention/archive policy (D72). The scorer is static local code; only maxSize can be
	 * a Node-valued policy, keeping graph describe data serializable while apply owns the mutation.
	 */
	retention?: ReactiveMapRetentionPolicy<K, V>;
	/** Static D80 memo policy for D121 light views. Eviction does not dispose returned views. */
	viewCache?: ViewCachePolicy;
	/** Injectable monotonic-ish clock for TTL (default `Date.now`). Graph-local clock = follow-up (D26). */
	now?: () => number;
}

export interface ReactiveMap<K, V> {
	readonly delta: Node<MapChange<K, V>>;
	readonly snapshot: Node<ReadonlyMap<K, V>>;
	/** REQUEST state: each live write asks {@link snapshot} for one materialization. */
	readonly request: Node<true>;
	/** Raw entry count (O(1)); may include not-yet-pruned expired entries. Sync non-reactive read. */
	readonly size: number;
	/** Get a live value (prunes the key if expired). Sync read. */
	get(key: K): V | undefined;
	/** Live-key existence (prunes if expired). Sync read. */
	has(key: K): boolean;
	/** Current live (non-expired) entries (fresh copy). Sync non-reactive read (cold-start peek). */
	toMap(): ReadonlyMap<K, V>;
	/**
	 * D121 light selected-map view. `delta` forwards parent map mutations, and `snapshot` is a pull
	 * node that materializes the currently matching live entries on demand.

	 * `dispose()` ends the view's `request` (COMPLETE): a later write is refused as ended.
	 */
	select(
		predicate: (value: V, key: K) => boolean,
	): ReactiveView<MapChange<K, V>, ReadonlyMap<K, V>>;
	set(key: K, value: V, opts?: { ttl?: number }): void;
	/** Bulk set; one delta event per entry, one snapshot-arm. No-op if empty. */
	setMany(entries: Iterable<readonly [K, V]>, opts?: { ttl?: number }): void;
	delete(key: K): void;
	/** Bulk delete; one delta per removed key. No-op if none present. */
	deleteMany(keys: Iterable<K>): void;
	clear(): void;
	/** Explicitly prune expired entries; every removed key emits `delete{reason:"expired"}` (D61). */
	pruneExpired(): void;
	/** D54 widening: every `[key, value]` from `src` is set. Returns a disposer. */
	setFrom(src: Node<readonly [K, V]>): () => void;
	dispose(): void;
}

interface Entry<V> {
	value: V;
	expiresAt?: number;
}

function strictJsonIdentity(value: unknown): string {
	return Array.from(strictCanonicalJsonBytes(value)).join(",");
}

type Lookup<V> =
	| { found: true; value: V }
	| { found: false; expired?: false }
	| { found: false; expired: true; previous: V };

interface SnapshotPrep<K, V> {
	readonly snapshot: ReadonlyMap<K, V>;
	readonly expired: readonly MapChange<K, V>[];
}

type MapIntent<K, V> =
	| { kind: "set"; key: K; value: V; ttl?: number }
	| { kind: "delete"; key: K }
	| { kind: "clear" }
	| { kind: "pruneExpired" }
	| { kind: "pruneKey"; key: K };

/** Default `Map`-backed store. TTL/LRU policy lives in graph-visible policy/apply nodes (D68). */
class MapBackend<K, V> {
	private _version = 0;
	private readonly store = new Map<K, Entry<V>>();
	private readonly now: () => number;

	constructor(opts: { now?: () => number }) {
		this.now = opts.now ?? Date.now;
	}

	get version(): number {
		return this._version;
	}

	get size(): number {
		return this.store.size;
	}

	nowMs(): number {
		return this.now();
	}

	expiresAtOf(key: K): number | undefined {
		return this.store.get(key)?.expiresAt;
	}

	private isExpired(e: Entry<V>): boolean {
		return e.expiresAt !== undefined && this.now() >= e.expiresAt;
	}

	resolveExpiresAt(ttl?: number): number | undefined {
		if (ttl === undefined) return undefined;
		if (!Number.isFinite(ttl) || ttl <= 0)
			throw new RangeError(`reactiveMap: ttl must be a positive finite number (got ${ttl})`);
		return this.now() + ttl;
	}

	private deleteExpired(key: K, e: Entry<V>): Array<[K, V]> {
		this.store.delete(key);
		this._version += 1;
		return [[key, e.value]];
	}

	/** Read without materializing expiry. Caller routes expired deletes through the apply node (D68). */
	lookup(key: K): Lookup<V> {
		const e = this.store.get(key);
		if (e === undefined) return { found: false };
		if (this.isExpired(e)) return { found: false, expired: true, previous: e.value };
		// LRU touch (no version bump — internal, D60 #3d).
		this.store.delete(key);
		this.store.set(key, e);
		return { found: true, value: e.value };
	}

	/** Set; returns the entries evicted by LRU overflow (the caller emits their delete deltas). */
	set(key: K, value: V, expiresAt?: number): void {
		if (this.store.has(key)) this.store.delete(key); // re-insert at LRU end
		this.store.set(key, { value, expiresAt });
		this._version += 1;
	}

	enforceLru(maxSize?: number): Array<[K, V]> {
		const evicted: Array<[K, V]> = [];
		for (const oldest of trimHeadOverflow(lruKeys(this.store.keys()).keys(), {
			maxSize,
			size: this.store.size,
		})) {
			const e = this.store.get(oldest);
			if (e !== undefined) evicted.push([oldest, e.value]);
			this.store.delete(oldest);
		}
		if (evicted.length > 0) this._version += 1;
		return evicted;
	}

	enforceRetention(policy?: ResolvedRetentionPolicy<K, V>): Array<[K, V]> {
		if (policy === undefined || policy.maxSize === undefined) return [];
		const scored: ScoredEntry<readonly [K, V]>[] = [];
		for (const [key, entry] of this.store) {
			if (!this.isExpired(entry)) {
				scored.push({
					entry: [key, entry.value] as const,
					score: policy.score({ key, value: entry.value }),
				});
			}
		}
		const archived = selectRetentionVictims(scored, { maxSize: policy.maxSize });
		for (const [key] of archived) this.store.delete(key);
		if (archived.length > 0) this._version += 1;
		return archived.map(([key, value]) => [key, value]);
	}

	delete(key: K): Lookup<V> {
		const e = this.store.get(key);
		if (e === undefined) return { found: false };
		this.store.delete(key);
		this._version += 1;
		return { found: true, value: e.value };
	}

	clear(): number {
		const n = this.store.size;
		if (n === 0) return 0;
		this.store.clear();
		this._version += 1;
		return n;
	}

	pruneExpired(): Array<[K, V]> {
		const removed: Array<[K, V]> = [];
		for (const [k, e] of this.store) {
			if (this.isExpired(e)) {
				this.store.delete(k);
				removed.push([k, e.value]);
			}
		}
		if (removed.length > 0) this._version += 1;
		return removed;
	}

	pruneKeyIfExpired(key: K): Array<[K, V]> {
		const e = this.store.get(key);
		if (e === undefined || !this.isExpired(e)) return [];
		return this.deleteExpired(key, e);
	}

	/** Fresh snapshot of live entries. Does not prune; callers choose whether to materialize expiry. */
	snapshot(): ReadonlyMap<K, V> {
		const out = new Map<K, V>();
		for (const [k, e] of this.store) if (!this.isExpired(e)) out.set(k, e.value);
		return out;
	}

	/** D160 checkpoint payload: exact restorable map entries, excluding TTL-bearing state. */
	checkpointEntries(): readonly (readonly [K, V])[] {
		const out: Array<readonly [K, V]> = [];
		const seen = new Set<string>();
		for (const [key, entry] of this.store) {
			if (entry.expiresAt !== undefined) {
				throw new TypeError(
					"reactiveMap checkpoint backendState cannot preserve per-entry TTL; persist the map externally or clear TTL state before graph checkpoint (D160)",
				);
			}
			const stableKey = strictJsonIdentity(key);
			if (seen.has(stableKey)) {
				throw new TypeError(
					"reactiveMap checkpoint backendState contains duplicate strict-JSON keys (D160)",
				);
			}
			seen.add(stableKey);
			out.push([key, entry.value] as const);
		}
		return out;
	}
}

/**
 * Create a reactive map (D54/D60) in `graph`. DELTA stream of {@link MapChange} + lazy pull
 * SNAPSHOT (a `ReadonlyMap`) + request; this layer adds the typed map surface.
 * A `select` view's `dispose()` ends its `request` with COMPLETE in the same release: afterwards a
 * write to that `request` is refused because the node has ended ("this node has ended
 * (R-terminals)"), and a subscriber gets its last value and the COMPLETE.
 * @param graph - The graph that builds the map's nodes.
 * @param options - Optional name, LRU/TTL/retention policies, view memo policy, and clock.
 * @returns A `ReactiveMap<K, V>` value.
 * @category data-structures
 * @example
 * ```ts
 * import { graph } from "@graphrefly/ts/graph";
 * import { reactiveMap } from "@graphrefly/ts/data-structures";
 *
 * const sessions = reactiveMap<string, number>(graph(), { maxSize: 1000 });
 * sessions.set("alice", 1);
 * ```
 */
export function reactiveMap<K, V>(
	graph: Graph,
	options: ReactiveMapOptions<K, V> = {},
): ReactiveMap<K, V> {
	return createReactiveMap(graph, options);
}

/** @internal D161 restore path: seed the backend without replaying public deltas. */
export function restoreReactiveMapFromBackendState<K, V>(
	graph: Graph,
	initialEntries: readonly (readonly [K, V])[],
	options: ReactiveMapOptions<K, V> = {},
	place?: PlaceMember,
): ReactiveMap<K, V> {
	return createReactiveMap(graph, options, initialEntries, place);
}

function createReactiveMap<K, V>(
	graph: Graph,
	options: ReactiveMapOptions<K, V>,
	initialEntries: readonly (readonly [K, V])[] = [],
	place: PlaceMember = placeNow,
): ReactiveMap<K, V> {
	const { maxSize, defaultTtl, retention, viewCache, now } = options;
	const name = moduleName(graph, options.name, "reactiveMap");
	const idOf = (member: string) => (name ? `${name}/${member}` : undefined);
	const backend = new MapBackend<K, V>({ now });
	for (const [key, value] of initialEntries) backend.set(key, value);
	const restorable =
		options.name !== undefined &&
		maxSize === undefined &&
		defaultTtl === undefined &&
		retention === undefined;

	function isNodeOpt<T>(x: PolicyOpt<T> | undefined): x is Node<T> {
		return x instanceof Node;
	}

	function validateMaxSize(v: number): number {
		if (!Number.isFinite(v) || !Number.isInteger(v) || v < 1)
			throw new RangeError(`reactiveMap: maxSize must be a positive integer (got ${v})`);
		return v;
	}

	function validateTtl(v: number): number {
		if (!Number.isFinite(v) || v <= 0)
			throw new RangeError(`reactiveMap: defaultTtl must be a positive finite number (got ${v})`);
		return v;
	}

	function validateRetentionMaxSize(v: number): number {
		if (!Number.isFinite(v) || !Number.isInteger(v) || v < 0)
			throw new RangeError(
				`reactiveMap: retention.maxSize must be a non-negative integer (got ${v})`,
			);
		return v;
	}

	if (retention !== undefined && typeof retention.score !== "function")
		throw new TypeError("reactiveMap: retention.score must be a function");

	type PolicyLabel = "lruPolicy" | "ttlPolicy" | "retentionPolicy";

	function constPolicyNode(label: PolicyLabel, value: number): Node<number> {
		const op: Operator<never, number> = {
			factory: `reactiveMap.${label}`,
			body: () => {},
			opts: { initial: value },
		};
		return graph.initNode(op, [], {
			name: name ? `${name}/${label}` : undefined,
			meta: { kind: "collection_policy", collection: "reactiveMap", policy: label },
		});
	}

	function policyNode(
		label: PolicyLabel,
		opt: PolicyOpt<number> | undefined,
		validate: (v: number) => number,
	): Node<number> | undefined {
		if (opt === undefined) return undefined;
		return isNodeOpt(opt) ? opt : constPolicyNode(label, validate(opt));
	}

	// The map's host input: its methods write intents here (graphrefly-ts:D175).
	const intent = graph.node<MapIntent<K, V>>([], null, {
		factory: "reactiveMap.intent",
		name: idOf("intent"),
		meta: { kind: "collection_intent", collection: "reactiveMap" },
		...(restorable ? { recipe: { ref: "reactiveMap.intent" } } : {}),
	});
	const lruPolicy = policyNode("lruPolicy", maxSize, validateMaxSize);
	const ttlPolicy = policyNode("ttlPolicy", defaultTtl, validateTtl);
	const retentionPolicy = policyNode(
		"retentionPolicy",
		retention?.maxSize,
		validateRetentionMaxSize,
	);

	let currentMaxSize = isNodeOpt(maxSize) ? undefined : maxSize;
	let currentDefaultTtl = isNodeOpt(defaultTtl) ? undefined : defaultTtl;
	let currentRetentionMaxSize = isNodeOpt(retention?.maxSize)
		? undefined
		: retention?.maxSize === undefined
			? undefined
			: validateRetentionMaxSize(retention.maxSize);
	const ttlHeap = deadlines<K>();
	let ttlTimer: Node<unknown> | null = null;
	let ttlTimerDue: number | undefined;
	const bindDeps = new WeakSet<Node<unknown>>();
	const selectMemo = new ViewMemoCache<
		(value: V, key: K) => boolean,
		ReactiveView<MapChange<K, V>, ReadonlyMap<K, V>>
	>(viewCache);

	const policyInputs = new PolicyInputs([intent as Node<unknown>]);
	const lruReader = policyInputs.add(lruPolicy);
	const ttlReader = policyInputs.add(ttlPolicy);
	const retentionReader = policyInputs.add(retentionPolicy);

	function emitExpired(ctx: Ctx, entries: Array<[K, V]>): void {
		for (const [key, previous] of entries)
			ctx.down([["DATA", { kind: "delete", key, previous, reason: "expired" }]]);
	}

	function emitLruEvicted(ctx: Ctx, entries: Array<[K, V]>): void {
		for (const [key, previous] of entries)
			ctx.down([["DATA", { kind: "delete", key, previous, reason: "lru-evict" }]]);
	}

	function emitArchived(ctx: Ctx, entries: Array<[K, V]>): void {
		for (const [key, previous] of entries)
			ctx.down([["DATA", { kind: "delete", key, previous, reason: "archived" }]]);
	}

	function nextValidExpiry(): { readonly key: K; readonly expiresAt: number } | undefined {
		for (;;) {
			const top = ttlHeap.peek();
			if (top === undefined) return undefined;
			if (backend.expiresAtOf(top.key) === top.expiresAt) return top;
			ttlHeap.pop();
		}
	}

	// R-request-order: the apply node changes its own dependencies by difference, through the same
	// helper as its attachable input, so a TTL timer and an attach asked together keep both.
	function rewireApply(
		ctx: Ctx,
		add: readonly Node<unknown>[],
		remove: readonly (Node<unknown> | null)[],
	): void {
		rewireBy(ctx, apply() as Node<unknown>, add, remove);
	}

	function scheduleTtl(ctx: Ctx): void {
		for (;;) {
			const next = nextValidExpiry();
			if (next === undefined) {
				if (ttlTimer) rewireApply(ctx, [], [ttlTimer]);
				ttlTimer = null;
				ttlTimerDue = undefined;
				return;
			}
			if (next.expiresAt <= backend.nowMs()) {
				emitExpired(ctx, backend.pruneExpired());
				continue;
			}
			if (ttlTimerDue === next.expiresAt) return;
			if (ttlTimer) rewireApply(ctx, [], [ttlTimer]);
			ttlTimerDue = next.expiresAt;
			ttlTimer = initNode(
				hostOfGraph(graph),
				timer(Math.max(0, next.expiresAt - backend.nowMs())),
				[],
			);
			rewireApply(ctx, [ttlTimer], []);
			return;
		}
	}

	function applyIntent(ctx: Ctx, intentValue: MapIntent<K, V>): void {
		if (intentValue.kind === "set") {
			const ttl = intentValue.ttl ?? currentDefaultTtl;
			const expiresAt = backend.resolveExpiresAt(ttl);
			backend.set(intentValue.key, intentValue.value, expiresAt);
			if (expiresAt !== undefined) ttlHeap.push({ key: intentValue.key, expiresAt });
			ctx.down([["DATA", { kind: "set", key: intentValue.key, value: intentValue.value }]]);
			emitLruEvicted(ctx, backend.enforceLru(currentMaxSize));
			emitArchived(
				ctx,
				backend.enforceRetention(
					retention ? { maxSize: currentRetentionMaxSize, score: retention.score } : undefined,
				),
			);
			return;
		}
		if (intentValue.kind === "delete") {
			const previous = backend.delete(intentValue.key);
			if (previous.found)
				ctx.down([
					[
						"DATA",
						{ kind: "delete", key: intentValue.key, previous: previous.value, reason: "explicit" },
					],
				]);
			return;
		}
		if (intentValue.kind === "clear") {
			const count = backend.clear();
			if (count > 0) ctx.down([["DATA", { kind: "clear", count }]]);
			return;
		}
		if (intentValue.kind === "pruneExpired") {
			emitExpired(ctx, backend.pruneExpired());
			return;
		}
		emitExpired(ctx, backend.pruneKeyIfExpired(intentValue.key));
	}

	const applyBody: NodeFn = (ctx: Ctx) => {
		const nextMaxSize = lruReader.read(ctx, currentMaxSize);
		currentMaxSize = nextMaxSize === undefined ? undefined : validateMaxSize(nextMaxSize);
		const nextTtl = ttlReader.read(ctx, currentDefaultTtl);
		currentDefaultTtl = nextTtl === undefined ? undefined : validateTtl(nextTtl);
		const nextRetentionMaxSize = retentionReader.read(ctx, currentRetentionMaxSize);
		currentRetentionMaxSize =
			nextRetentionMaxSize === undefined
				? undefined
				: validateRetentionMaxSize(nextRetentionMaxSize);

		for (const item of ctx.deps[0].waves.flat() as readonly MapIntent<K, V>[]) {
			applyIntent(ctx, item);
		}
		const deps = apply().deps;
		for (let i = 1; i < ctx.deps.length; i++) {
			if (i === lruReader.index || i === ttlReader.index || i === retentionReader.index) continue;
			const dep = deps[i];
			if (dep && bindDeps.has(dep)) {
				for (const item of ctx.deps[i].waves.flat() as readonly MapIntent<K, V>[]) {
					applyIntent(ctx, item);
				}
				continue;
			}
			if (
				dep === ttlTimer &&
				(((ctx.deps[i].waves.length === 0 ? null : ctx.deps[i].waves.flat())?.length ?? 0) > 0 ||
					ctx.deps[i].terminal?.kind === "complete")
			) {
				if (ttlTimer) rewireApply(ctx, [], [ttlTimer]);
				ttlTimer = null;
				ttlTimerDue = undefined;
				emitExpired(ctx, backend.pruneExpired());
			}
		}
		// Lowering a reactive maxSize is itself a policy-driven backend mutation (D68).
		emitLruEvicted(ctx, backend.enforceLru(currentMaxSize));
		emitArchived(
			ctx,
			backend.enforceRetention(
				retention ? { maxSize: currentRetentionMaxSize, score: retention.score } : undefined,
			),
		);
		scheduleTtl(ctx);
	};

	// The folders the map binds attach to its apply node, which rewires itself to them.
	const folders = attachableInput();
	const applyOp: Operator<unknown, MapChange<K, V>> = {
		factory: "reactiveMap.apply",
		body: applyBody,
		opts: { setup: folders.setup },
	};
	const apply = place(idOf("apply"), () =>
		graph.initNode(applyOp, policyInputs.deps as readonly Node<unknown>[], {
			name: idOf("apply"),
			meta: { kind: "collection_policy_apply", collection: "reactiveMap" },
			...(restorable ? { recipe: { ref: "reactiveMap.apply" } } : {}),
		}),
	);

	// REQUEST state the quiet snapshotPrep declares as a dependency (graphrefly-ts:D172).
	const request = place(idOf("snapshotRequest"), () =>
		graph.node<true>([], null, {
			factory: "reactiveMap.request",
			name: idOf("snapshotRequest"),
			meta: { kind: "collection_request", collection: "reactiveMap" },
			...(restorable ? { recipe: { ref: "reactiveMap.request" } } : {}),
		}),
	);
	const snapshotPrepOp: Operator<unknown, SnapshotPrep<K, V>> = {
		factory: "reactiveMap.snapshotPrep",
		body: (ctx: Ctx) => {
			if (requestWrites(ctx, 1) === null) return;
			const expired = backend.pruneExpired().map(
				([key, previous]): MapChange<K, V> => ({
					kind: "delete",
					key,
					previous,
					reason: "expired",
				}),
			);
			ctx.down([["DATA", { snapshot: backend.snapshot(), expired }]]);
		},
		opts: {
			quiet: true,
			setup: markRequestFirstRun,
		},
	};
	const snapshotPrep = place(idOf("snapshotPrep"), () =>
		graph.initNode(snapshotPrepOp, [apply() as Node<unknown>, request() as Node<unknown>], {
			name: idOf("snapshotPrep"),
			meta: { kind: "collection_snapshot_prep", collection: "reactiveMap" },
			...(restorable ? { recipe: { ref: "reactiveMap.snapshotPrep" } } : {}),
		}),
	);
	const deltaOp: Operator<unknown, MapChange<K, V>> = {
		factory: "reactiveMap.delta",
		body: (ctx: Ctx) => {
			const changes: MapChange<K, V>[] = [];
			for (const change of ctx.deps[0].waves.flat()) changes.push(change as MapChange<K, V>);
			for (const prep of ctx.deps[1].waves.flat()) {
				for (const change of (prep as SnapshotPrep<K, V>).expired) changes.push(change);
			}
			ctx.down(changes.map((v) => ["DATA", v] as const));
		},
		opts: {},
	};
	const delta = place(idOf("delta"), () =>
		graph.initNode(deltaOp, [apply() as Node<unknown>, snapshotPrep() as Node<unknown>], {
			name: idOf("delta"),
			meta: { kind: "collection_delta", collection: "reactiveMap" },
			...(restorable ? { recipe: { ref: "reactiveMap.delta" } } : {}),
		}),
	);
	const snapshotOp: Operator<unknown, ReadonlyMap<K, V>> = {
		factory: "reactiveMap.snapshot",
		body: (ctx: Ctx) => {
			const preps = ctx.deps[0].waves.flat() as SnapshotPrep<K, V>[];
			ctx.down(preps.map((prep) => ["DATA", prep.snapshot] as const));
		},
		opts: {},
	};
	const snapshot = place(idOf("snapshot"), () =>
		graph.initNode(snapshotOp, [snapshotPrep() as Node<unknown>], {
			name: idOf("snapshot"),
			meta: { kind: "collection_snapshot", collection: "reactiveMap" },
			...(restorable ? { recipe: { ref: "reactiveMap.snapshot" } } : {}),
		}),
	);
	if (restorable) {
		registerBackendStateContributor(intent as Node<unknown>, () => backend.checkpointEntries());
	}
	let releaseApply = () => {};
	const hold = () => {
		folders.bind(apply() as Node<unknown>);
		releaseApply = graph.retain(apply());
	};
	// restoreGraph's construction takes no hold; the restored entry takes it.
	if (place === placeNow) hold();
	const binds: Array<() => void> = [];

	function doSet(key: K, value: V, ttl?: number): void {
		if (ttl !== undefined) validateTtl(ttl);
		intent.set(ttl === undefined ? { kind: "set", key, value } : { kind: "set", key, value, ttl });
	}

	function read(key: K): Lookup<V> {
		const r = backend.lookup(key);
		if (!r.found && r.expired) intent.set({ kind: "pruneKey", key });
		return r;
	}

	function selectedSnapshot(predicate: (value: V, key: K) => boolean): ReadonlyMap<K, V> {
		const out = new Map<K, V>();
		for (const [key, value] of backend.snapshot()) {
			if (predicate(value, key)) out.set(key, value);
		}
		return out;
	}

	function select(
		predicate: (value: V, key: K) => boolean,
	): ReactiveView<MapChange<K, V>, ReadonlyMap<K, V>> {
		if (typeof predicate !== "function")
			throw new TypeError("reactiveMap.select: predicate must be a function");
		const cached = selectMemo.get(predicate);
		if (cached !== undefined) return cached;
		let view: ReactiveView<MapChange<K, V>, ReadonlyMap<K, V>>;
		view = lightReactiveView<MapChange<K, V>, ReadonlyMap<K, V>>(graph, delta() as Node<unknown>, {
			factory: "reactiveMap.select",
			name: name ? moduleName(graph, undefined, `${name}/select`) : undefined,
			materializeSnapshot: () => selectedSnapshot(predicate),
			onDispose: () => {
				selectMemo.deleteValue(view);
			},
		});
		selectMemo.set(predicate, view);
		return view;
	}

	let disposed = false;
	const handle: ReactiveMap<K, V> = {
		get delta() {
			return delta();
		},
		get snapshot() {
			return snapshot();
		},
		get request() {
			return request();
		},

		get size(): number {
			return backend.size;
		},
		get(key: K): V | undefined {
			const r = read(key);
			return r.found ? r.value : undefined;
		},
		has(key: K): boolean {
			return read(key).found;
		},
		toMap(): ReadonlyMap<K, V> {
			intent.set({ kind: "pruneExpired" });
			return backend.snapshot();
		},
		select,

		set(key: K, value: V, opts?: { ttl?: number }): void {
			doSet(key, value, opts?.ttl);
		},
		setMany(entries: Iterable<readonly [K, V]>, opts?: { ttl?: number }): void {
			for (const [k, v] of entries) doSet(k, v, opts?.ttl);
		},
		delete(key: K): void {
			intent.set({ kind: "delete", key });
		},
		deleteMany(keys: Iterable<K>): void {
			for (const k of keys) {
				intent.set({ kind: "delete", key: k });
			}
		},
		clear(): void {
			intent.set({ kind: "clear" });
		},
		pruneExpired(): void {
			intent.set({ kind: "pruneExpired" });
		},

		setFrom(src: Node<readonly [K, V]>): () => void {
			const op: Operator<readonly [K, V], MapIntent<K, V>> = {
				factory: "reactiveMap.bindSource",
				body: (ctx: Ctx) => {
					const out: Message[] = [];
					try {
						for (const [k, v] of ctx.deps[0].waves.flat() as readonly (readonly [K, V])[]) {
							out.push(["DATA", { kind: "set", key: k, value: v }]);
						}
					} catch (e) {
						out.push(["ERROR", errorPayload(e, "reactiveMap.bindSource failed")]);
					}
					ctx.down(out);
				},
			};
			const folder = graph.initNode(op, [src], {
				name: name ? moduleName(graph, undefined, `${name}/bind`) : undefined,
				meta: { kind: "collection_bind_source", collection: "reactiveMap" },
			});
			bindDeps.add(folder as Node<unknown>);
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
			selectMemo.disposeAll();
			for (const d of binds) d();
			binds.length = 0;
			releaseApply();
		},
	};
	registerCollectionHold(handle, { hold, disposed: () => disposed });
	return handle;
}

/**
 * The restored reactiveMap named `name` in a graph restoreGraph built (graphrefly-ts:D215): the
 * handle its restore made, so the host writes through the collection's own API. The first call
 * takes the hold its constructor takes, its apply node, and gives the handle; a later call gives
 * the same handle; a call after its `dispose()` is refused. Write through the handle: a write
 * that bypasses it before this call is not refused but is not reliably seen (see restoreGraph).
 *
 * @param graph - A graph restoreGraph returned.
 * @param name - The collection's name.
 * @returns The collection's handle.
 * @category data-structures
 * @example
 * ```ts
 * import { reactiveMap, reactiveMapOf } from "@graphrefly/ts/data-structures";
 * import { defaultRestoreRegistry, graph, restoreGraph } from "@graphrefly/ts/graph";
 *
 * const original = graph();
 * reactiveMap<string, number>(original, { name: "map" }).set("a", 1);
 * const restored = restoreGraph(original.checkpoint(), { registry: defaultRestoreRegistry });
 * const map = reactiveMapOf<string, number>(restored, "map");
 * map.set("b", 2);
 * ```
 */
export function reactiveMapOf<K, V>(graph: Graph, name: string): ReactiveMap<K, V> {
	return restoredCollectionHandle<ReactiveMap<K, V>>("reactiveMapOf", "reactiveMap", graph, name);
}
