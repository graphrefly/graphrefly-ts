import type { NodeFn } from "../ctx/types.js";
import { assertLocalName } from "../node/naming.js";
import type { Node } from "../node/node.js";
import type { Graph, StateNode } from "./graph.js";
import { graphRegistrations } from "./graph-lifecycle.js";
import type { DerivedFn, EffectFn, SugarOpts } from "./graph-types.js";
import type { Operator } from "./operators.js";

export interface TopologyGroupOptions {
	/** Optional inspection/release reason label for this graph-owned topology group. */
	name?: string;
}

export interface TopologyGroupReleaseOptions {
	/**
	 * Optional diagnostic reason. The release's only protocol messages are the COMPLETE that ends
	 * each state of the group not already ended; no other message is synthesized.
	 */
	reason?: string;
}

/**
 * Graph-owned D152 release group: a label over ordinary graph-registered nodes.
 * The graph registry remains the source of truth; helper-local membership is only
 * a memo for atomic quiescent release.
 */
export interface TopologyGroup {
	readonly name?: string;
	readonly released: boolean;
	/**
	 * Hand a registered node to the group: the group's release unregisters it and, for a state,
	 * ends it with COMPLETE. A node belongs to at most one group (the user's decision of
	 * 2026-11-30): a node another group lists and has not released is refused, with nothing
	 * changed, and the error names that group. Adding a node this group already lists is a no-op
	 * that returns it. An operator's inner slot is refused, naming the operator: it goes with the
	 * operator, so the group that lists the operator releases it.
	 */
	add<T extends Node<unknown>>(node: T): T;
	node<T = unknown>(deps?: readonly [], fn?: null, opts?: SugarOpts<T>): StateNode<T>;
	node<T = unknown>(
		deps?: readonly Node<unknown>[],
		fn?: NodeFn | null,
		opts?: SugarOpts<T>,
	): Node<T>;
	state<T>(initial: T, opts?: SugarOpts<T>): StateNode<T>;
	producer<T = unknown>(fn: NodeFn, opts?: SugarOpts<T>): Node<T>;
	derived<const D extends readonly Node<unknown>[], T>(
		deps: D,
		fn: DerivedFn<D, T>,
		opts?: SugarOpts<T>,
	): Node<T>;
	effect<const D extends readonly Node<unknown>[]>(
		deps: D,
		fn: EffectFn<D>,
		opts?: SugarOpts<void>,
	): Node<void>;
	initNode<TIn, TOut>(
		op: Operator<TIn, TOut>,
		deps: readonly Node<TIn>[],
		opts?: SugarOpts<TOut>,
	): Node<TOut>;
	/**
	 * End every state of the group with COMPLETE and unregister every member from the graph: find,
	 * describe and checkpoint no longer give them, their ids are never reused, and observeTopology
	 * sends node-released for each. Refused, with nothing changed and nothing ended, mid-wave, while
	 * a member is active (held from outside the group) and while a registered node outside the
	 * group depends on a member through its declared, current or seed dependencies. The inner slots
	 * a member operator keeps for itself go with it.
	 *
	 * The states (those the group built and those handed to it with `add`) are ended inside the
	 * release, after every refusal and before node-released, so no write lands between the two; a
	 * state already ended is skipped. Afterwards set, invalidate, complete and error on a state's
	 * handle are refused because the node has ended ("this node has ended (R-terminals)"), and a
	 * later subscriber gets its last value and the COMPLETE. A handle holds no released state: it
	 * stays an ordinary, now unregistered, node of the graph. A holder may subscribe to a computed
	 * member, which runs: over ended states only it ends itself (COMPLETE policy "auto"), and while
	 * it depends on a node outside the group that has not ended it keeps running. The graph refuses
	 * a released node as a dependency of a new node and as a retain target. A node belongs to at
	 * most one group: once this group has released it, it is unregistered and no group can add it.
	 */
	release(opts?: TopologyGroupReleaseOptions): void;
}

/**
 * Which group lists each node (graph-layer bookkeeping, not node state): set when a group builds or
 * adds the node, cleared when that group releases it. A node belongs to at most one group.
 */
const groupOfNode = new WeakMap<Node<unknown>, GraphTopologyGroup>();

function groupLabel(group: GraphTopologyGroup): string {
	return group.name === undefined ? "an unnamed topology group" : `topology group '${group.name}'`;
}

export class GraphTopologyGroup implements TopologyGroup {
	readonly name?: string;
	private readonly _graph: Graph;
	private readonly _members: Node<unknown>[] = [];
	private _released = false;

	constructor(graph: Graph, opts: TopologyGroupOptions = {}) {
		assertLocalName(opts.name);
		this._graph = graph;
		this.name = opts.name;
	}

	get released(): boolean {
		return this._released;
	}

	add<T extends Node<unknown>>(node: T): T {
		this._assertLive();
		const lifecycle = graphRegistrations.get(this._graph);
		if (lifecycle === undefined) throw new Error("topology.group: graph lifecycle unavailable");
		lifecycle.assertRegisteredNode(node, `${groupLabel(this)} member`);
		const slot = lifecycle.slotOwner(node);
		if (slot !== undefined)
			throw new Error(
				`${groupLabel(this)}: '${slot.id}' is an inner slot of operator '${slot.owner}', which keeps it; it goes with the operator's group, and a group cannot add it`,
			);
		const owner = groupOfNode.get(node);
		if (owner === this) return node;
		if (owner !== undefined)
			throw new Error(
				`${groupLabel(this)}: the node is already a member of ${groupLabel(owner)}; a node belongs to at most one group`,
			);
		groupOfNode.set(node, this);
		this._members.push(node);
		return node;
	}

	node<T = unknown>(deps?: readonly [], fn?: null, opts?: SugarOpts<T>): StateNode<T>;
	node<T = unknown>(
		deps?: readonly Node<unknown>[],
		fn?: NodeFn | null,
		opts?: SugarOpts<T>,
	): Node<T>;
	node<T = unknown>(
		deps: readonly Node<unknown>[] = [],
		fn: NodeFn | null = null,
		opts: SugarOpts<T> = {},
	): Node<T> {
		this._assertLive();
		return this.add(this._graph.node(deps, fn, opts));
	}

	state<T>(initial: T, opts: SugarOpts<T> = {}): StateNode<T> {
		this._assertLive();
		return this.add(this._graph.state(initial, opts));
	}

	producer<T = unknown>(fn: NodeFn, opts: SugarOpts<T> = {}): Node<T> {
		this._assertLive();
		return this.add(this._graph.producer(fn, opts));
	}

	derived<const D extends readonly Node<unknown>[], T>(
		deps: D,
		fn: DerivedFn<D, T>,
		opts: SugarOpts<T> = {},
	): Node<T> {
		this._assertLive();
		return this.add(this._graph.derived(deps, fn, opts));
	}

	effect<const D extends readonly Node<unknown>[]>(
		deps: D,
		fn: EffectFn<D>,
		opts: SugarOpts<void> = {},
	): Node<void> {
		this._assertLive();
		return this.add(this._graph.effect(deps, fn, opts));
	}

	initNode<TIn, TOut>(
		op: Operator<TIn, TOut>,
		deps: readonly Node<TIn>[],
		opts: SugarOpts<TOut> = {},
	): Node<TOut> {
		this._assertLive();
		return this.add(this._graph.initNode(op, deps, opts));
	}

	release(opts: TopologyGroupReleaseOptions = {}): void {
		if (this._released) return;
		const lifecycle = graphRegistrations.get(this._graph);
		if (lifecycle === undefined) throw new Error("topology.group: graph lifecycle unavailable");
		lifecycle.releaseNodes([...this._members], {
			reason: opts.reason ?? this.name,
		});
		for (const member of this._members)
			if (groupOfNode.get(member) === this) groupOfNode.delete(member);
		this._members.length = 0;
		this._released = true;
	}

	private _assertLive(): void {
		if (this._released) {
			throw new Error(`${groupLabel(this)} has been released (D152)`);
		}
	}
}
