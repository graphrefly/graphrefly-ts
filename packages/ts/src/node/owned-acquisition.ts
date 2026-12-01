import type { Node } from "./node.js";

/**
 * D161: explicit per-construction material; never a global current transaction. A kernel holds no
 * function table or slot (graphrefly-ts:D193), so what a cold construction acquires is its node.
 * A node built but never registered needs no cleanup: the kernel removes no node and holds no
 * release state, and nothing outside holds an unregistered node a failed construction built. A
 * registered one is unregistered through the graph's release, which also ends it if it is a state.
 */
export interface NodeAcquisition {
	readonly name: string;
	node?: Node<unknown>;
	registered?: boolean;
}

// Keyed by the exact private options object, consumed once by the constructor.
export const constructionAcquisitions = new WeakMap<object, NodeAcquisition>();
