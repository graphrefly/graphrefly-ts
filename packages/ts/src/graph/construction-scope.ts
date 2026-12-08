import type { NodeFn } from "../ctx/types.js";
import { registeredGraphIdOf } from "../node/kernel.js";
import { assertLocalName } from "../node/naming.js";
import type { Node, StateNode } from "../node/node.js";
import { terminalOfNode } from "../node/node.js";
import type { NodeAcquisition } from "../node/owned-acquisition.js";
import { markNotRestorable } from "./checkpoint.js";
import type { RenderSnapshot } from "./describe.js";
import type { Graph } from "./graph.js";
import { type GraphLifecycleRegistrar, graphRegistrations } from "./graph-lifecycle.js";
import type { SugarOpts } from "./graph-types.js";
import {
	bindOperatorNode,
	checkOperatorInputs,
	type Operator,
	operatorInstance,
	operatorNodeFn,
	operatorSetup,
} from "./operators.js";

export interface StartupFact {
	readonly kind: "graph-startup";
	readonly instance: string;
	readonly epoch: number;
	readonly state: "starting" | "started" | "faulted";
	readonly code?: "activation-failed" | "protocol-error";
}

export interface ConstructionManifest {
	readonly name: string;
	readonly epoch: number;
	readonly names: readonly string[];
	readonly inputs: readonly Node<unknown>[];
}

export interface RootLease {
	readonly node: Node<unknown>;
	unsubscribe?: () => void;
}

/** Resource ownership only. Domain state remains in the original authority's ctx.state. */
export interface OwnedConstruction {
	readonly instance: string;
	readonly epoch: number;
	readonly nodes: readonly Node<unknown>[];
	readonly roots: readonly RootLease[];
	readonly startup: StateNode<StartupFact>;
	phase: "owned" | "starting" | "started" | "faulted";
	startupError?: unknown;
	deliveryError?: unknown;
}

export class ColdConstructionError extends Error {
	constructor(
		readonly instance: string,
		readonly originalCause: unknown,
		readonly cleanupErrors: readonly {
			readonly resource: string;
			readonly cause: unknown;
		}[],
	) {
		super(
			`construction ${instance} rejected; cleanup ${cleanupErrors.length === 0 ? "complete" : "incomplete"}${originalCause instanceof Error ? `: ${originalCause.message}` : ""}`,
		);
	}
}

function stableBoundary(registrar: GraphLifecycleRegistrar | undefined): void {
	if (registrar !== undefined && !registrar.atWaveBoundary())
		throw new Error("construction requires a stable wave/batch boundary");
}

function checkInputs(registrar: GraphLifecycleRegistrar, inputs: readonly Node<unknown>[]): void {
	const seen = new Set<Node<unknown>>();
	const pending = [...inputs];
	while (pending.length > 0) {
		const node = pending.pop()!;
		if (seen.has(node)) continue;
		seen.add(node);
		registrar.assertRegisteredNode(node, "construction input/dependency");
		// R-terminals: an ended input can be depended on; its snapshot carries its terminal.
		for (const entry of node.deps) pending.push(entry);
	}
}

/** D161 private construction mechanism. No public begin/commit verb or ambient scope. */
export function prepareConstruction(
	graph: Graph,
	manifest: ConstructionManifest,
): ConstructionScope {
	assertLocalName(manifest.name);
	const registrar = graphRegistrations.get(graph);
	stableBoundary(registrar);
	if (registrar === undefined) throw new Error("construction graph is not registered");
	if (
		!manifest.name ||
		manifest.name.length > 256 ||
		!Number.isSafeInteger(manifest.epoch) ||
		manifest.epoch < 1
	)
		throw new TypeError("construction needs a bounded name and positive epoch");
	if (
		manifest.names.length === 0 ||
		manifest.names.length > 4096 ||
		new Set(manifest.names).size !== manifest.names.length
	)
		throw new TypeError("construction needs a finite unique name manifest");
	for (const name of manifest.names) {
		if (!name || name.length > 512) throw new TypeError("invalid construction node name");
		registrar.assertAvailableName(name);
	}
	if (registrar.constructions.has(manifest.name))
		throw new Error("construction instance already owned");
	checkInputs(registrar, manifest.inputs);
	return new ConstructionScope(registrar, manifest);
}

export class ConstructionScope {
	private phase: "cold" | "sealed" | "transferred" | "aborted" = "cold";
	private readonly acquisitions: NodeAcquisition[] = [];
	private sealedOwner?: OwnedConstruction;
	private startupNode?: StateNode<StartupFact>;
	private readonly available: Set<string>;
	private readonly manifest: ConstructionManifest;
	constructor(
		private readonly registrar: GraphLifecycleRegistrar,
		manifest: ConstructionManifest,
	) {
		this.manifest = Object.freeze({
			...manifest,
			names: Object.freeze([...manifest.names]),
			inputs: Object.freeze([...manifest.inputs]),
		});
		this.available = new Set(manifest.names);
	}

	/** Private component seam: validate native construction identity without reading business DATA. */
	assertContext(graph: Graph, startup: Node<StartupFact>, epoch: number): void {
		if (
			this.phase !== "cold" ||
			graphRegistrations.get(graph) !== this.registrar ||
			startup !== this.startupNode ||
			epoch !== this.manifest.epoch
		)
			throw new TypeError("causal construction context mismatch");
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
		if (this.phase !== "cold") throw new Error("construction is sealed");
		const name = opts.name;
		if (name === undefined || !this.available.delete(name))
			throw new Error("node is outside construction manifest");
		const acquired: NodeAcquisition = {
			name,
			node: undefined,
			registered: false,
		};
		this.acquisitions.push(acquired);
		return this.registrar.createOwned(deps, fn, opts, acquired);
	}

	initNode<TIn, TOut>(
		op: Operator<TIn, TOut>,
		deps: readonly Node<TIn>[],
		opts: SugarOpts<TOut> = {},
	): Node<TOut> {
		// The node's graph id, once its graph has registered it, as makeInitNode gives it.
		let made: Node<TOut> | undefined;
		const host = this.registrar.operatorHost(deps, () =>
			made === undefined ? undefined : registeredGraphIdOf(made as Node<unknown>),
		);
		const setup = operatorSetup(op, host);
		checkOperatorInputs(op, deps);
		if (opts.name !== undefined) op.checkId?.(opts.name, host);
		const instance = operatorInstance(op, deps);
		const merged: SugarOpts<TOut> = {
			factory: op.factory,
			...op.opts,
			...(instance.recipe === undefined ? {} : { recipe: instance.recipe }),
			...(setup === undefined ? {} : { setup }),
			...opts,
		};
		made = this.node(instance.deps, operatorNodeFn(op, host), merged);
		bindOperatorNode(host, made as Node<unknown>);
		// As makeInitNode does (graphrefly-ts:D216 (2)): the reason holds only when no recipe was given.
		if (op.notRestorable !== undefined && merged.recipe === undefined)
			markNotRestorable(made as Node<unknown>, op.notRestorable);
		return made;
	}

	startupSource(): StateNode<StartupFact> {
		this.startupNode = this.node<StartupFact>([], null, {
			name: `${this.manifest.name}/startup`,
			factory: "graphConstructionStartup",
			initial: Object.freeze({
				kind: "graph-startup",
				instance: this.manifest.name,
				epoch: this.manifest.epoch,
				state: "starting",
			}),
		});
		return this.startupNode;
	}

	/** Cold inspection only: actual acquired members, never edges synthesized from the manifest. */
	readIncoming(): Pick<RenderSnapshot, "edges"> {
		stableBoundary(this.registrar);
		if (this.phase !== "cold") throw new Error("construction is sealed");
		const nodes = new Set<Node<unknown>>();
		for (const record of this.acquisitions) {
			if (record.node === undefined || !record.registered)
				throw new Error("construction resource not registered");
			this.registrar.assertRegisteredNode(record.node, "inspected construction member");
			nodes.add(record.node);
		}
		return this.registrar.readIncoming(nodes);
	}

	seal(startup: StateNode<StartupFact>, roots: readonly Node<unknown>[]): OwnedConstruction {
		stableBoundary(this.registrar);
		if (this.phase !== "cold" || this.available.size !== 0)
			throw new Error("construction topology is incomplete or sealed");
		checkInputs(this.registrar, this.manifest.inputs);
		const nodes = this.acquisitions.map((record) => {
			if (record.node === undefined || !record.registered)
				throw new Error("construction resource not registered");
			this.registrar.assertRegisteredNode(record.node, "sealed construction member");
			return record.node;
		});
		if (
			startup !== this.startupNode ||
			!nodes.includes(startup) ||
			new Set(roots).size !== roots.length ||
			roots.includes(startup) ||
			roots.some((root) => !nodes.includes(root))
		)
			throw new Error("invalid construction root plan");
		this.phase = "sealed";
		this.sealedOwner = {
			instance: this.manifest.name,
			epoch: this.manifest.epoch,
			nodes: Object.freeze(nodes),
			roots: Object.freeze([startup, ...roots].map((node) => ({ node }))),
			startup,
			phase: "owned",
		};
		return this.sealedOwner;
	}

	transferToGraph(owner: OwnedConstruction): void {
		if (
			this.phase !== "sealed" ||
			owner !== this.sealedOwner ||
			owner.instance !== this.manifest.name ||
			this.registrar.constructions.has(owner.instance)
		)
			throw new Error("invalid construction ownership transfer");
		this.registrar.constructions.set(owner.instance, owner);
		this.phase = "transferred";
		// Actual Node bookkeeping and root leases now own runtime resources; discard the cold journal.
		this.acquisitions.length = 0;
	}

	abort(cause: unknown): never {
		if (this.phase === "aborted") throw new Error("construction was already aborted");
		if (this.phase === "transferred")
			throw new Error("cannot cold-abort an owned running instance");
		this.phase = "aborted";
		// D161/D167: the registered cold nodes are unregistered through the graph's release, the
		// same path as topology.group (graphrefly-ts:D193 (1)), which also ends the cold states with
		// COMPLETE (the user's decision of 2026-11-30); its refusal (an outside
		// dependent or holder, or mid-wave) is the one residual, under the construction's name. An
		// acquired node never registered needs nothing: the graph never indexed it, nothing holds
		// it, and the kernel keeps no release state.
		const errors: Array<ColdConstructionError["cleanupErrors"][number]> = [];
		const registered = this.acquisitions.filter((a) => a.registered).map((a) => a.node!);
		try {
			this.registrar.releaseNodes(registered, { reason: "cold construction failure" });
		} catch (error) {
			errors.push({ resource: this.manifest.name, cause: error });
		}
		throw new ColdConstructionError(this.manifest.name, cause, Object.freeze(errors));
	}
}

/** The private native lifecycle driver reports resource facts; it never approves an effect. */
export function startConstruction(graph: Graph, owner: OwnedConstruction): void {
	stableBoundary(graphRegistrations.get(graph));
	if (
		graphRegistrations.get(graph)?.existingConstructions?.get(owner.instance) !== owner ||
		owner.phase !== "owned"
	)
		throw new Error("construction is not owned or was already started");
	owner.phase = "starting";
	let code: StartupFact["code"];
	// graphrefly-ts:D181: a request the startup caused that fails is reported, not thrown; the
	// startup observes it so it does not call itself started.
	let failed: { readonly error: unknown } | undefined;
	const registrar = graphRegistrations.get(graph) as GraphLifecycleRegistrar;
	try {
		registrar.observeFailures(
			(_source, error) => {
				failed ??= { error };
			},
			() => {
				for (const lease of owner.roots) {
					lease.unsubscribe = lease.node.subscribe(() => {});
					if (
						owner.nodes.some(
							(node) => terminalOfNode(node) !== undefined && terminalOfNode(node) !== true,
						)
					) {
						code = "protocol-error";
						throw new Error("construction startup encountered protocol ERROR");
					}
				}
			},
		);
		if (failed !== undefined) throw failed.error;
		owner.phase = "started";
	} catch (error) {
		owner.startupError = error;
		owner.phase = "faulted";
		code ??= "activation-failed";
	}
	const fact: StartupFact = Object.freeze({
		kind: "graph-startup",
		instance: owner.instance,
		epoch: owner.epoch,
		state: owner.phase,
		...(code === undefined ? {} : { code }),
	});
	try {
		owner.startup.set(fact);
	} catch (error) {
		owner.deliveryError = error;
	}
}

/** Read-only maintainer resource locator; not a policy or admission input. */
export function constructionOf(graph: Graph, name: string): OwnedConstruction | undefined {
	return graphRegistrations.get(graph)?.existingConstructions?.get(name);
}
