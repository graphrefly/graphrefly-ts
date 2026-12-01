import { kOf, terminalValue } from "./kernel.js";
import type { Node } from "./node.js";

import type { NodeCheckpointState } from "./types.js";

// D167: exact issued identity and optional attachments share one record. A node holds no
// released state (graphrefly-ts:D193 (1), the user's decision of 2026-11-30): releasing a node
// group is graph-layer bookkeeping, which removes the node's graph attachment.
interface NodeRegistration {
	graphAttachment?: { owner: unknown };
	backendContributor?: () => unknown;
}
const registrations = new WeakMap<Node<unknown>, NodeRegistration>();

/** Only called by the completed Node constructor; never exported through a public barrel. */
export function issueNodeRegistration(node: Node<unknown>): void {
	registrations.set(node, {});
}
export function setNodeBackendContributor(node: Node<unknown>, contributor: () => unknown): void {
	const record = registrations.get(node);
	if (record === undefined) throw new Error("checkpoint: unknown node state");
	record.backendContributor = contributor;
}
export function nodeBackendContributor(node: Node<unknown>): (() => unknown) | undefined {
	return registrations.get(node)?.backendContributor;
}

/** @internal Graph-domain ownership token for D22 intra-graph guards; undefined when unregistered. */
export function getNodeOwner(n: Node<unknown>): unknown {
	return registrations.get(n)?.graphAttachment?.owner;
}

/**
 * @internal Assign graph-domain ownership at graph registration; `undefined` removes it when the
 * graph unregisters the node (a release), so the node is again an unregistered node of its graph.
 */
export function setNodeOwner(n: Node<unknown>, owner: unknown): void {
	const record = registrations.get(n);
	if (record === undefined) throw new Error("graph: unknown node state");
	record.graphAttachment = owner === undefined ? undefined : { owner };
}

/** @internal Graph checkpoint inspection, kept as a module helper so Node stays method-thin. */
export function checkpointStateOfNode(n: Node<unknown>): NodeCheckpointState {
	if (!registrations.has(n)) throw new Error("checkpoint: unknown node state");
	const k = kOf(n);
	return {
		values: [...k.values],
		cache: k.cache,
		hasData: k.has,
		terminal: terminalValue(k.ended),
		activated: k.active,
		privateState: k.privateState,
		seedNote: k.seedNote,
	};
}

/** The graph layer's id for a node, registered by the graph module (R-invocation@3 ctx.deps[i].id). */
let graphNodeIdResolver: ((owner: unknown, node: Node<unknown>) => string | undefined) | undefined;

/** @internal The graph module registers how a node's id is read from its owning graph. */
export function setGraphNodeIdResolver(
	resolver: (owner: unknown, node: Node<unknown>) => string | undefined,
): void {
	graphNodeIdResolver = resolver;
}

/** @internal A node's id in its graph: its registered id, or the synthetic id describe() gives. */
export function graphNodeIdOf(node: Node<unknown>): string {
	const owner = registrations.get(node)?.graphAttachment?.owner;
	return (
		graphNodeIdResolver?.(owner ?? kOf(node).kernel, node) ?? node.name ?? node.factory ?? "node"
	);
}
