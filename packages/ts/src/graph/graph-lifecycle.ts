import type { NodeFn } from "../ctx/types.js";
import type { Node, OperatorHost } from "../node/node.js";
import type { NodeAcquisition } from "../node/owned-acquisition.js";
import type { OwnedConstruction } from "./construction-scope.js";
import type { RenderSnapshot } from "./describe.js";
import type { Graph, StateNode } from "./graph.js";
import type { SugarOpts } from "./graph-types.js";
import type { Profile, TopologyStream } from "./inspect.js";

export interface GraphRestoreRegistrar {
	stateNode<T>(id: string, opts?: SugarOpts<T>): StateNode<T>;
	node<T>(
		id: string,
		factory: string,
		deps: readonly Node<unknown>[],
		fn: NodeFn | null,
		opts?: SugarOpts<T>,
	): Node<T>;
}

export interface GraphLifecycleRegistrar extends GraphRestoreRegistrar {
	readonly name?: string;
	mount(child: Graph, opts: { at: string }): void;
	metadata(
		node: Node<unknown>,
	): { name?: string; factory: string; meta?: Record<string, unknown> } | undefined;
	mounts(): readonly { at: string; graph: Graph }[];
	/**
	 * The graph's operator host over `deps` (graphrefly-ts:D193), whose node's graph id `id` gives
	 * once it has one.
	 */
	operatorHost(deps: readonly Node<unknown>[], id?: () => string | undefined): OperatorHost;
	profile(): Profile;
	observeTopology(path?: string): TopologyStream;
	assertRegisteredNode(node: Node<unknown>, label: string): void;
	/**
	 * The registered id of `node` and the operator whose inner slot it is, or undefined for a node
	 * no operator keeps (graphrefly-ts:D193 (1)).
	 */
	slotOwner(node: Node<unknown>): { id: string; owner: string } | undefined;
	/** R-graph-domain@3: this graph is between waves and has no open batch body. */
	atWaveBoundary(): boolean;
	/** Run `run`, observing the failures this graph reports meanwhile (graphrefly-ts:D181). */
	observeFailures<R>(observer: (source: string, error: unknown) => void, run: () => R): R;
	readIncoming(nodes: ReadonlySet<Node<unknown>>): Pick<RenderSnapshot, "edges">;
	/**
	 * Release a node group (D122/D152): ends its states with COMPLETE after every refusal and before
	 * the node-released events, then unregisters it (the user's decisions of 2026-11-30).
	 */
	releaseNodes(nodes: readonly Node<unknown>[], opts?: { reason?: string }): void;
	assertAvailableName(name: string): void;
	/**
	 * Refuse, before a module builds anything, ids it will register that are taken or retired, and
	 * dependencies of another graph or released by this one.
	 */
	assertModuleBuild(ids: readonly string[], deps: readonly Node<unknown>[], label: string): void;
	allocateModuleName(prefix: string): string;
	createOwned<T>(
		deps: readonly Node<unknown>[],
		fn: NodeFn | null,
		opts: SugarOpts<T>,
		acquired: NodeAcquisition,
	): Node<T>;
	readonly constructions: Map<string, OwnedConstruction>;
	readonly existingConstructions: Map<string, OwnedConstruction> | undefined;
}

export const graphRegistrations = new WeakMap<Graph, GraphLifecycleRegistrar>();
