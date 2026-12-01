import type { Graph } from "./graph.js";
import { graphRegistrations } from "./graph-lifecycle.js";
/**
 * observe / topology-event / profile shapes.
 *
 * observe is R-graph-surface@2's: an ordinary subscriber handing on one event per array.
 * Topology events (D145) and profile, an opt-in accumulated-counter snapshot backed by the
 * dispatcher recorder, are this package's own.
 */

import type { Status } from "../node/node.js";
import type { Wave } from "../protocol/messages.js";

/** One event of observe() (R-graph-surface@2): one array a node delivered. */
export interface ObserveEvent {
	/** The id of the node that delivered it, as given to observe(). */
	id: string;
	/** The array, as the node delivered it. */
	msgs: Wave;
}

export type TopologyEventKind = "node-registered" | "node-released" | "mount-changed";

export interface TopologyEvent {
	/** D145 graph inspection/lifecycle event kind. Not a protocol message. */
	readonly kind: TopologyEventKind;
	/** Mount-aware `::` path of the affected registered node. */
	readonly path: string;
	/** Current dep ids after the event, matching describe() entries. */
	readonly deps: readonly string[];
	/** Factory name for node-registered and node-released events. */
	readonly factory?: string;
	/** Graph-local monotonic sequence of topology events. */
	readonly seq: number;
}

/** A read-only topology egress stream. It does not activate nodes or emit DATA. */
export interface TopologyStream {
	subscribe(sink: (e: TopologyEvent) => void): () => void;
}

/** Per-node profile counters (D39). invokes/duration are dispatcher-backed. */
export interface NodeProfile {
	invokes: number;
	totalDurationNs: number;
	lastDurationNs: number;
	status: Status;
}

/** Module profile snapshot, indexed by graph-local node ids. */
export interface Profile {
	totalInvokes: number;
	nodes: Record<string, NodeProfile>;
}

/** Read dispatcher-backed counters for this graph, without activating any node. */
export function graphProfile(graph: Graph): Profile {
	return graphRegistrations.get(graph)!.profile();
}

/**
 * Observe node registration and release and mounts without adding inspection methods to Graph. A
 * change of a node's dependencies (a replace or a ctx.rewire) sends no event; describe() gives the
 * current ones.
 */
export function observeTopology(graph: Graph, path?: string): TopologyStream {
	return graphRegistrations.get(graph)!.observeTopology(path);
}
