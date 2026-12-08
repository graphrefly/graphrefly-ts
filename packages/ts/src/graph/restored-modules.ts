/**
 * @internal The record behind each module's restored-instance entry (graphrefly-ts:D215,
 * RESTORED-MODULE-HOLD-TS). restoreGraph marks each graph it builds with the ids it restored;
 * a module's `<module>Of(graph, name)` finds its instance among them, takes the hold its
 * constructor takes and keeps the handle, so a second call gives the same handle and a call after
 * the module's release is refused. A call made while the first is still taking the hold, as from
 * a handler that hold runs, is refused too (graphrefly-ts:D218 (1)).
 */
import type { Graph } from "./graph.js";

/**
 * The node ids restoreGraph built in each graph it built, mounted graphs included; a mounted
 * graph's modules are not reachable through an entry yet, since no public API gives that graph.
 */
const restoredIds = new WeakMap<Graph, ReadonlySet<string>>();

/** @internal Mark `graph` as built by restoreGraph, with the ids it restored. */
export function markRestoredGraph(graph: Graph, ids: Iterable<string>): void {
	restoredIds.set(graph, new Set(ids));
}

/**
 * One restored instance a module entry handed out: its handle, whether the first lookup is still
 * taking its hold, and whether it was released.
 */
interface RestoredModuleSlot {
	handle: unknown;
	taking: boolean;
	released: boolean;
}

const handedOut = new WeakMap<Graph, Map<string, RestoredModuleSlot>>();

/** What a module entry looks up: who asks, for which module, under which name. */
export interface RestoredModuleLookup {
	/** The entry's name, the prefix of each refusal, as `cqrsOf`. */
	readonly entry: string;
	/** The module's name in a refusal, as `cqrs`. */
	readonly module: string;
	readonly graph: Graph;
	readonly name: string;
	/** Whether `name` is a restored instance of the module, given the restored ids. */
	readonly found: (ids: ReadonlySet<string>) => boolean;
	/** Whether a handle handed out was released by a release of its own the slot does not see. */
	readonly disposed?: (handle: unknown) => boolean;
}

/**
 * @internal Give the restored instance's handle: the one handed out before, or a new one from
 * `take`, which takes the module's hold. `take` gets the callback the handle's release calls.
 * Refused for a graph restoreGraph did not build, a name that is not a restored instance of the
 * module, an instance whose handle was released, and an instance whose first lookup has not
 * returned: there is no handle to give before the hold is taken (graphrefly-ts:D218 (1)).
 */
export function restoredModuleHandle<H>(
	lookup: RestoredModuleLookup,
	take: (released: () => void) => H,
): H {
	const { entry, module, graph, name } = lookup;
	const ids = restoredIds.get(graph);
	if (ids === undefined) throw new Error(`${entry}: the graph was not built by restoreGraph`);
	let slots = handedOut.get(graph);
	if (slots === undefined) {
		slots = new Map();
		handedOut.set(graph, slots);
	}
	const key = `${module}\u0000${String(name)}`;
	const existing = slots.get(key);
	if (existing !== undefined) {
		if (existing.taking) throw new Error(`${entry}: the first lookup of '${name}' is in progress`);
		if (existing.released || lookup.disposed?.(existing.handle) === true)
			throw new Error(`${entry}: '${name}' was released`);
		return existing.handle as H;
	}
	if (typeof name !== "string" || !lookup.found(ids))
		throw new Error(`${entry}: no restored ${module} named '${String(name)}'`);
	const slot: RestoredModuleSlot = { handle: undefined, taking: true, released: false };
	slots.set(key, slot);
	try {
		slot.handle = take(() => {
			slot.released = true;
		});
	} catch (error) {
		// A first lookup that failed handed nothing out: the next one starts again.
		slots.delete(key);
		throw error;
	}
	slot.taking = false;
	return slot.handle as H;
}

/** @internal Whether `id` was restored and carries the recipe `ref`. */
export function restoredWithRecipe(
	graph: Graph,
	ids: ReadonlySet<string>,
	id: string,
	ref: string,
): boolean {
	if (!ids.has(id) || graph.find(id) === undefined) return false;
	const recipe = graph.definition(id).recipe as { readonly ref?: unknown } | undefined;
	return recipe?.ref === ref;
}

/** @internal Whether every id `name/<suffix>` was restored and is still in the graph. */
export function restoredAll(
	graph: Graph,
	ids: ReadonlySet<string>,
	name: string,
	suffixes: readonly string[],
): boolean {
	return suffixes.every((suffix) => {
		const id = `${name}/${suffix}`;
		return ids.has(id) && graph.find(id) !== undefined;
	});
}

/** @internal The node a restored module names, which `found` has checked was restored. */
export function restoredNode<N>(graph: Graph, id: string): N {
	const node = graph.find(id);
	if (node === undefined) throw new Error(`restoreGraph: '${id}' was not restored`);
	return node as unknown as N;
}

/** A restored collection's kind and handle, as restoreGraph built it. */
export interface RestoredCollection<K extends string = string, C = unknown> {
	readonly kind: K;
	readonly collection: C;
}

const restoredCollectionHandles = new WeakMap<Graph, Map<string, RestoredCollection>>();

/** @internal The collections restoreGraph built in `graph`, by name. */
export function keptCollections(graph: Graph): Map<string, RestoredCollection> {
	let map = restoredCollectionHandles.get(graph);
	if (map === undefined) {
		map = new Map();
		restoredCollectionHandles.set(graph, map);
	}
	return map;
}

/** @internal Forget the collections of a graph whose restore failed. */
export function forgetRestoredCollections(graph: Graph): void {
	restoredCollectionHandles.delete(graph);
}

/** A collection constructor's word to its restored entry: its hold, and whether it is disposed. */
export interface CollectionHold {
	/** Take the hold the constructor takes; restoreGraph's construction took none. */
	readonly hold: () => void;
	readonly disposed: () => boolean;
}

const collectionHolds = new WeakMap<object, CollectionHold>();

/** @internal Called by each collection's constructor with its handle. */
export function registerCollectionHold(handle: object, hold: CollectionHold): void {
	collectionHolds.set(handle, hold);
}

/**
 * @internal A collection entry (`reactiveListOf` and the others): the restored collection named
 * `name` of `kind`, with its constructor's hold taken once.
 */
export function restoredCollectionHandle<C extends object>(
	entry: string,
	kind: string,
	graph: Graph,
	name: string,
): C {
	return restoredModuleHandle(
		{
			entry,
			module: kind,
			graph,
			name,
			found: () => restoredCollectionHandles.get(graph)?.get(name)?.kind === kind,
			disposed: (handle) => collectionHolds.get(handle as object)?.disposed() === true,
		},
		() => {
			const collection = restoredCollectionHandles.get(graph)?.get(name)?.collection as C;
			const hold = collectionHolds.get(collection);
			if (hold === undefined) throw new Error(`${entry}: '${name}' registered no hold`);
			hold.hold();
			return collection;
		},
	);
}
