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
	/** Optional diagnostic reason. No protocol/control messages are synthesized. */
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
	 * Unregister every member from the graph: find, describe and checkpoint no longer give them,
	 * their ids are never reused, and observeTopology sends node-released for each. Refused, with
	 * nothing changed, mid-wave, while a member is active (held from outside the group) and while
	 * a registered node outside the group depends on a member through its declared, current or
	 * seed dependencies. The inner slots a member operator keeps for itself go with it. A member's
	 * handle holds no released state: it stays an ordinary, now unregistered, node of the graph,
	 * which a holder may subscribe to and write; the graph refuses it as a dependency of a new node
	 * and as a retain target. A module whose callers write an input through its handle ends that
	 * input with COMPLETE in the same release (wireBridgeProtobuf's inboundBytes, a collection
	 * view's request), so a write to it after the release is refused because it has ended.
	 */
	release(opts?: TopologyGroupReleaseOptions): void;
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
		lifecycle.assertRegisteredNode(node, `topology group '${this.name ?? "group"}' member`);
		if (!this._members.includes(node)) this._members.push(node);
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
		this.releaseEnding([], opts);
	}

	/**
	 * @internal {@link release}, ending the state members `end` with COMPLETE in the same release
	 * (see {@link releaseTopologyGroupEnding}).
	 */
	releaseEnding(end: readonly Node<unknown>[], opts: TopologyGroupReleaseOptions = {}): void {
		if (this._released) return;
		const lifecycle = graphRegistrations.get(this._graph);
		if (lifecycle === undefined) throw new Error("topology.group: graph lifecycle unavailable");
		lifecycle.releaseNodes([...this._members], {
			reason: opts.reason ?? this.name,
			end,
		});
		this._members.length = 0;
		this._released = true;
	}

	private _assertLive(): void {
		if (this._released) {
			throw new Error(`topology group '${this.name ?? "group"}' has been released (D152)`);
		}
	}
}

/**
 * @internal The user's decision of 2026-11-30: a module whose input its callers write through the
 * input's StateNode handle releases its group with this, so the release ends that input with
 * COMPLETE in the same release operation: after every refusal (a refused release ends nothing) and
 * before the node-released events (no write lands between the release and the end). A later write
 * is refused by the input's own terminal (R-terminals: "this node has ended"); no released state
 * is added anywhere. An input already ended is left as it is.
 */
export function releaseTopologyGroupEnding(
	group: TopologyGroup,
	end: readonly Node<unknown>[],
	opts: TopologyGroupReleaseOptions = {},
): void {
	if (!(group instanceof GraphTopologyGroup))
		throw new Error("topology.group: releaseTopologyGroupEnding needs a graph topology group");
	group.releaseEnding(end, opts);
}
