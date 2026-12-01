/**
 * graphrefly-ts:D817-KERNEL-REPORT-TS phase 3, the user's decisions of 2026-11-30: releasing a node
 * group ends its states with COMPLETE and is otherwise graph-layer bookkeeping. The graph removes
 * the nodes from its index, keeps their ids retired and sends node-released topology events; the kernel and the node handle hold no released
 * state (graphrefly-ts:D193 (1), (6), (7b)). The guards: the graph's kernel is between waves, no
 * member is active, and no registered node outside the group depends on a member.
 */
import { describe, expect, it } from "vitest";
import { ColdConstructionError, prepareConstruction } from "../graph/construction-scope.js";
import { releaseGraphNodes } from "../graph/graph.js";
import { observeTopology } from "../graph/inspect.js";
import * as topology from "../graph/topology.js";
import { graph, Node, type TopologyEvent } from "../index.js";
import { kernelOfNode } from "../node/node.js";
import { collect, collectData } from "./helpers/collect.js";
import { relayFirst } from "./helpers/relay.js";

describe("D817 release: graph-layer bookkeeping only", () => {
	it("removes the group from the index, keeps its ids retired and sends node-released", () => {
		const g = graph();
		const source = g.state(1, { name: "source" });
		const group = topology.group(g, { name: "view" });
		const a = group.state(5, { name: "view/a" });
		const d = group.derived([source, a], (x, y) => x! + y!, { name: "view/d" });
		const events: TopologyEvent[] = [];
		const stop = observeTopology(g).subscribe((e) => events.push(e));

		group.release();
		stop();

		expect(events).toEqual([
			{ kind: "node-released", path: "view/a", deps: [], factory: "state", seq: 0 },
			{
				kind: "node-released",
				path: "view/d",
				deps: ["source", "view/a"],
				factory: "derived",
				seq: 1,
			},
		]);
		expect(g.find("view/a")).toBeUndefined();
		expect(g.find("view/d")).toBeUndefined();
		expect(g.describe().map((n) => n.id)).toEqual(["source"]);
		expect(g.checkpoint().nodes.map((n) => n.id)).toEqual(["source"]);
		expect(() => g.state(0, { name: "view/a" })).toThrow(/cannot be reused/);
		expect(() => g.state(0, { name: "view/d" })).toThrow(/cannot be reused/);
		expect(group.released).toBe(true);
		expect(() => group.state(0, { name: "late" })).toThrow(/has been released/);
		// The handles stay ordinary nodes of the graph's kernel.
		expect(a.status.lifecycle).toBe("inactive");
		expect(d.deps).toEqual([source, a]);
	});

	it("a released node is an unregistered node: group.add refuses it, a second release skips it", () => {
		const g = graph();
		const group = topology.group(g, { name: "view" });
		const a = group.state(1, { name: "view/a" });
		group.release();

		const other = topology.group(g, { name: "other" });
		expect(() => other.add(a)).toThrow(/not a registered graph node/);
		const events: TopologyEvent[] = [];
		const stop = observeTopology(g).subscribe((e) => events.push(e));
		releaseGraphNodes(g, [a]);
		stop();
		expect(events).toEqual([]);
	});
});

describe("D817 release: what a holder of a released handle gets (condition 5)", () => {
	function released() {
		const g = graph();
		const source = g.state(1, { name: "source" });
		const group = topology.group(g, { name: "view" });
		const s = group.state(10, { name: "view/s" });
		const d = group.derived([source, s], (x, y) => x! + y!, { name: "view/d" });
		group.release();
		return { g, source, s, d };
	}

	it("subscribe activates the released node in its kernel and delivers as before, unregistered", () => {
		const { g, source, d } = released();
		const seen = collect(d);
		expect(seen.msgs).toEqual([["START"], ["DATA", 11]]);
		expect(d.status.lifecycle).toBe("active");
		source.set(2);
		expect(seen.msgs.at(-1)).toEqual(["DATA", 12]);
		// Still not in the index, describe or a capture while active.
		expect(g.find("view/d")).toBeUndefined();
		expect(g.describe().map((n) => n.id)).toEqual(["source"]);
		seen.stop();
		expect(g.checkpoint().nodes.map((n) => n.id)).toEqual(["source"]);
	});

	it("the release ended a released StateNode: set, invalidate, complete and error are refused", () => {
		// The user's decision of 2026-11-30 ("end every state of the group"): the refusal is the
		// state's own terminal (R-terminals), not a released state.
		const { s, d } = released();
		expect(s.status.output).toBe("completed");
		const values = collectData(s);
		expect(values).toEqual([10]);
		for (const write of [
			() => s.set(20),
			() => s.invalidate(),
			() => s.complete(),
			() => s.error("boom"),
		])
			expect(write).toThrow(/this node has ended \(R-terminals\)/);
		expect(s.cache).toBe(10);
		const sums = collectData(d);
		expect(sums).toEqual([11]);
	});

	it("a released node is refused as a dependency of a later node (the user's decision, 2026-11-30)", () => {
		// The review repairs: the graph keeps the released node's retired id (graph bookkeeping,
		// not node state) and refuses it as a dependency, so it never re-enters the topology.
		const { g, s } = released();
		expect(() => g.derived([s], (x) => x! + 1, { name: "after" })).toThrow(
			/'view\/s' was released from this graph/,
		);
		expect(g.describe().map((n) => n.id)).toEqual(["source"]);
		expect(g.find("view/s")).toBeUndefined();
	});
});

describe("D817 release guards", () => {
	it("refuses while a member is active, naming the member held from outside the group", () => {
		const g = graph();
		const group = topology.group(g, { name: "diamond" });
		const a = group.state(2, { name: "a" });
		const left = group.derived([a], (x) => x! + 1, { name: "left" });
		const right = group.derived([a], (x) => x! * 2, { name: "right" });
		const join = group.derived([left, right], (x, y) => x! + y!, { name: "join" });
		const stop = join.subscribe(() => {});
		const before = g.describe();

		// a, left and right are active only through join, the one member held from outside.
		expect(() => group.release()).toThrow(/'join' still has live subscribers/);
		expect(group.released).toBe(false);
		expect(g.describe()).toEqual(before);
		expect(g.find("a")).toBe(a);

		stop();
		// Unsubscribing the outside holder leaves every member inactive (R-lifetime).
		for (const n of [a, left, right, join]) expect(n.status.lifecycle).toBe("inactive");
		group.release();
		expect(g.find("join")).toBeUndefined();
	});

	it("refuses while a registered node outside the group declares a dependency on a member", () => {
		const g = graph();
		const group = topology.group(g, { name: "view" });
		const m = group.state(1, { name: "view/m" });
		g.derived([m], (x) => x, { name: "outside" });
		const events: TopologyEvent[] = [];
		const stop = observeTopology(g).subscribe((e) => events.push(e));

		expect(() => group.release()).toThrow(/'outside' still depends on 'view\/m'/);
		stop();
		expect(events).toEqual([]);
		expect(g.find("view/m")).toBe(m);
		expect(group.released).toBe(false);
	});

	it("does not refuse when only an inactive unregistered helper outside the group declares one", () => {
		const g = graph();
		const group = topology.group(g, { name: "view" });
		const m = group.state(1, { name: "view/m" });
		const helper = new Node(kernelOfNode(m), [m], relayFirst);

		group.release();
		expect(g.find("view/m")).toBeUndefined();
		// The helper still follows the released node, which the release ended.
		const seen = collect(helper);
		expect(seen.msgs).toEqual([["START"], ["DATA", 1], ["COMPLETE"]]);
		expect(() => m.set(2)).toThrow(/this node has ended \(R-terminals\)/);
	});

	it("refuses while an active unregistered helper outside the group holds a member", () => {
		const g = graph();
		const group = topology.group(g, { name: "view" });
		const m = group.state(1, { name: "view/m" });
		const helper = new Node(kernelOfNode(m), [m], relayFirst);
		const stop = helper.subscribe(() => {});

		expect(() => group.release()).toThrow(/'view\/m' still has live subscribers/);
		stop();
		group.release();
		expect(g.find("view/m")).toBeUndefined();
	});

	it("refuses mid-wave: inside a running node function and inside a batch body", () => {
		const g = graph();
		const src = g.state(1, { name: "src" });
		const victim = g.state(0, { name: "victim" });
		const refusals: unknown[] = [];
		const effect = g.effect(
			[src],
			() => {
				try {
					releaseGraphNodes(g, [victim]);
				} catch (error) {
					refusals.push(error);
				}
			},
			{ name: "effect" },
		);
		const stop = effect.subscribe(() => {});
		expect(refusals).toHaveLength(1);
		expect(String(refusals[0])).toMatch(/mid-wave/);
		expect(() => g.batch(() => releaseGraphNodes(g, [victim]))).toThrow(/mid-wave/);
		expect(g.find("victim")).toBe(victim);
		stop();
		releaseGraphNodes(g, [victim]);
		expect(g.find("victim")).toBeUndefined();
	});
});

describe("D817 release: cold construction cleanup unregisters through the graph", () => {
	it("an abort unregisters the registered cold nodes and retires their names", () => {
		const g = graph();
		const scope = prepareConstruction(g, {
			name: "c",
			epoch: 1,
			inputs: [],
			names: ["c/startup", "c/a", "c/b"],
		});
		scope.startupSource();
		const a = scope.node([], null, { name: "c/a", initial: 1 });
		let caught: unknown;
		try {
			scope.abort(new Error("seal failed"));
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(ColdConstructionError);
		expect((caught as ColdConstructionError).cleanupErrors).toEqual([]);
		expect(g.describe()).toEqual([]);
		expect(() => g.state(0, { name: "c/a" })).toThrow(/cannot be reused/);
		expect(a.status.lifecycle).toBe("inactive");
	});

	it("a refused graph release is the abort's residual, under the construction's name", () => {
		const g = graph();
		const scope = prepareConstruction(g, {
			name: "c",
			epoch: 1,
			inputs: [],
			names: ["c/startup", "c/a"],
		});
		scope.startupSource();
		const a = scope.node([], null, { name: "c/a", initial: 1 });
		const stop = a.subscribe(() => {});
		let caught: unknown;
		try {
			scope.abort(new Error("seal failed"));
		} catch (error) {
			caught = error;
		}
		const errors = (caught as ColdConstructionError).cleanupErrors;
		expect(errors).toHaveLength(1);
		expect(errors[0]?.resource).toBe("c");
		expect(String(errors[0]?.cause)).toMatch(/'c\/a' still has live subscribers/);
		expect(g.find("c/a")).toBe(a);
		stop();
	});
});
