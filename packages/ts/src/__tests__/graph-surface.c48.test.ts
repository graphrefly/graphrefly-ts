import { hostOfGraph } from "../graph/graph.js";
import * as graphApi from "../graph/index.js";
import * as publicApi from "../index.js";
/**
 * C-48 (R-graph-surface@2, graphrefly:D805): the graph layer's find, describe, observe and retain,
 * with R-node, R-subscription and R-lifetime; and how each one's stop behaves within a wave.
 */

import { describe, expect, it } from "vitest";
import type { Ctx, ObserveEvent, Wave } from "../index.js";
import { graph, graphTopology, renderSnapshot } from "../index.js";

/**
 * A node the graph does not index, named `~timer#n` in describe, reachable only while `result`
 * holds it by a rewire. (A time operator no longer builds a helper timer: it starts its timers in
 * its setup, on its graph's timers, graphrefly-ts:D197.)
 */
function heldHelper(g: graphApi.Graph) {
	const source = g.state(1);
	const held = hostOfGraph(g).node<number>([source], () => {}, { factory: "timer" });
	const result = g.node([source], (ctx) => {
		if (ctx.state.get() !== undefined) return;
		ctx.state.set(true);
		ctx.rewire([source, held]);
	});
	return { held, result };
}

function c48() {
	const g = graph({ name: "c48" });
	const a = g.state(1, { name: "a" });
	const b = g.derived([a], (v) => (v as number) * 10, { name: "b" });
	const c = g.derived([a], (v) => v, { name: "c" });
	let kept: Ctx | undefined;
	const d = g.node<number>(
		[a],
		(ctx) => {
			kept = ctx;
			ctx.down([["DATA", ctx.deps[0].value as number]]);
		},
		{ name: "d" },
	);
	return { g, a, b, c, d, kept: () => kept };
}

describe("C-48: find, describe, observe and retain (R-graph-surface@2)", () => {
	it("does not let an explicit name steal a live helper's described id", () => {
		const g = graph();
		const { result } = heldHelper(g);
		const stop = result.subscribe(() => {});
		try {
			const helper = g.describe().find((entry) => entry.id.startsWith("~"))!;
			const original = g.find(helper.id);
			expect(original).toBeDefined();
			expect(() => g.state(99, { name: helper.id })).toThrow("claimed by a live helper");
			expect(g.describe().filter((entry) => entry.id === helper.id)).toHaveLength(1);
			expect(g.find(helper.id)).toBe(original);
		} finally {
			stop();
		}
	});

	it("allocates helper ids around names registered before activation", () => {
		const g = graph();
		// The id the helper would take first.
		const named = g.state(99, { name: "~timer#0" });
		const { result } = heldHelper(g);
		const stop = result.subscribe(() => {});
		try {
			const ids = g.describe().map((entry) => entry.id);
			expect(new Set(ids).size).toBe(ids.length);
			expect(ids).toContain("~timer#1");
			expect(g.find("~timer#0")).toBe(named);
		} finally {
			stop();
		}
	});

	it("keeps a detached helper's published id stable when it becomes reachable again", () => {
		const g = graph();
		const source = g.state(1);
		// A helper the graph does not index, reachable only while `result` holds it by a rewire. (A
		// debounce's inner no longer detaches: it is followed by the registered slot
		// `<id>/inner`, graphrefly-ts:D193 (1).)
		const held = hostOfGraph(g).node<number>([source], () => {});
		const result = g.node([source], (ctx) => {
			if (ctx.state.get() !== undefined) return;
			ctx.state.set(true);
			ctx.rewire([source, held]);
		});
		const stop = result.subscribe(() => {});
		const id = g.describe().find((entry) => entry.id.startsWith("~"))!.id;
		const helper = g.find(id)!;
		expect(helper).toBe(held);
		stop();
		expect(g.describe().some((entry) => entry.id === id)).toBe(false);
		expect(() => g.state(99, { name: id })).toThrow("claimed by a live helper");
		let receivedId: string | undefined;
		const observer = g.node([helper], (ctx) => {
			receivedId = ctx.deps[0].id;
		});
		const stopObserver = observer.subscribe(() => {});
		try {
			expect(receivedId).toBe(id);
			expect(g.describe().filter((entry) => entry.id === id)).toHaveLength(1);
			expect(g.find(receivedId!)).toBe(helper);
		} finally {
			stopObserver();
		}
	});

	it("keeps richer diagnostics in modules, with no Graph aliases", () => {
		const { g, b } = c48();
		for (const name of [
			"name",
			"mount",
			"inspect",
			"topology",
			"blueprint",
			"profile",
			"observeTopology",
			"topologyGroup",
		])
			expect(name in g, name).toBe(false);
		expect(graphTopology(g).edges).toContainEqual({ from: "a", to: "b" });
		expect(renderSnapshot(g).nodes.find((n) => n.id === "b")?.status).toEqual(b.status);
		expect(b.status.lifecycle).toBe("inactive");
	});

	it("find and describe give the nodes and activate nothing", () => {
		const { g, b } = c48();
		expect(g.find("b")).toBe(b);
		expect(g.find("missing")).toBeUndefined();
		expect(g.describe()).toEqual([
			{ id: "a", kind: "state", deps: [], quiet: false },
			{ id: "b", kind: "node", deps: ["a"], quiet: false },
			{ id: "c", kind: "node", deps: ["a"], quiet: false },
			{ id: "d", kind: "node", deps: ["a"], quiet: false },
		]);
		for (const node of g.describe())
			expect(Object.keys(node).sort()).toEqual(["deps", "id", "kind", "quiet"]);
		expect(b.status.lifecycle).toBe("inactive");
	});

	it("observe is an ordinary subscriber with one { id, msgs } event per array", () => {
		const { g, a, b } = c48();
		const first: ObserveEvent[] = [];
		const stopFirst = g.observe(["b"], (event) => first.push(event));
		expect(b.status.lifecycle).toBe("active");
		a.set(2);
		expect(first).toEqual([
			{ id: "b", msgs: [["START"], ["DATA", 10]] },
			{ id: "b", msgs: [["PENDING"], ["DATA", 20]] },
		]);

		const second: ObserveEvent[] = [];
		const stopSecond = g.observe(["b"], (event) => second.push(event));
		stopFirst();
		a.set(3);
		expect(first).toHaveLength(2);
		expect(second).toEqual([
			{ id: "b", msgs: [["START"], ["DATA", 20]] },
			{ id: "b", msgs: [["PENDING"], ["DATA", 30]] },
		]);
		stopSecond();
		expect(b.status.lifecycle).toBe("inactive");
	});

	it("each retain is its own subscription", () => {
		const { g, c } = c48();
		const releaseFirst = g.retain("c");
		expect(c.status.lifecycle).toBe("active");
		const releaseSecond = g.retain("c");
		releaseFirst();
		expect(c.status.lifecycle).toBe("active");
		releaseSecond();
		expect(c.status.lifecycle).toBe("inactive");
	});

	it("describe gives the current dependencies; definition gives the declared ones", () => {
		const { g, a, c, kept } = c48();
		const release = g.retain("d");
		kept()?.rewire([a, c]);
		expect(g.describe().find((n) => n.id === "d")?.deps).toEqual(["a", "c"]);
		expect(g.definition("d").deps).toEqual([a]);
		release();
	});
});

/** A node whose every run sends two arrays, for stopping between them. */
function twoArrays() {
	const g = graph();
	const a = g.state(0, { name: "a" });
	const n = g.node<number>(
		[a],
		(ctx) => {
			const v = ctx.deps[0].value as number;
			ctx.down([["DATA", v]]);
			ctx.down([["DATA", v + 100]]);
		},
		{ name: "n" },
	);
	return { g, a, n };
}

describe("stop within a wave (R-request-order, C-33, R-graph-surface@2)", () => {
	it("subscribe: an unsubscribe in the first array is a request; the run's second array still arrives", () => {
		const { a, n } = twoArrays();
		const seen: Wave[] = [];
		let armed = false;
		const unsubscribe = n.subscribe((msgs) => {
			seen.push(msgs);
			if (armed) {
				armed = false;
				unsubscribe();
			}
		});
		seen.length = 0;
		armed = true;
		a.set(1);
		expect(seen).toEqual([
			[["PENDING"], ["DATA", 1]],
			[["PENDING"], ["DATA", 101]],
		]);
		a.set(2);
		expect(seen).toHaveLength(2);
		expect(n.status.lifecycle).toBe("inactive");
	});

	it("observe: stop takes effect at once; the run's second array is not handed on", () => {
		const { g, a, n } = twoArrays();
		const seen: ObserveEvent[] = [];
		let armed = false;
		const stop = g.observe(["n"], (event) => {
			seen.push(event);
			if (armed) {
				armed = false;
				stop();
			}
		});
		seen.length = 0;
		armed = true;
		a.set(1);
		expect(seen).toEqual([{ id: "n", msgs: [["PENDING"], ["DATA", 1]] }]);
		expect(n.status.lifecycle).toBe("inactive");
	});

	it("retain: a release during a wave leaves no subscription by the wave's end", () => {
		const { g, a, n } = twoArrays();
		const release = g.retain("n");
		const trigger = g.derived([a], (v) => v, { name: "trigger" });
		let armed = false;
		const stopTrigger = trigger.subscribe(() => {
			if (armed) {
				armed = false;
				release();
			}
		});
		armed = true;
		a.set(1);
		expect(n.status.lifecycle).toBe("inactive");
		stopTrigger();
	});
});

// D190 keeps metadata/mount/group ownership in the existing registrar.
it.each([publicApi, graphApi])("exposes only the topology namespace without activation", (api) => {
	for (const oldName of ["graphName", "mountGraph", "topologyGroup", "topologyDiff"])
		expect(oldName in api, oldName).toBe(false);
	for (const member of ["name", "mount", "group", "diff"] as const)
		expect(typeof api.topology[member]).toBe("function");
	const topology = api.topology;
	const parent = graph({ name: "parent" }),
		child = graph({ name: "child" });
	let invocations = 0;
	const n = child.node(
		[],
		() => {
			invocations++;
			throw new Error("must stay cold");
		},
		{ recipe: { ref: "cold" } },
	);
	const members = topology.group(child, { name: "cold group" });
	members.add(n);
	const before = renderSnapshot(parent);
	topology.mount(parent, child, "child");
	expect(topology.diff(before, renderSnapshot(parent)).events).toContainEqual({
		type: "subgraph-mounted",
		path: "child",
	});
	expect(members.name).toBe("cold group");
	expect(members.released).toBe(false);
	expect(topology.name(parent)).toBe("parent");
	expect(topology.name(graph())).toBeUndefined();
	expect(graphTopology(parent).subgraphs?.[0]).toMatchObject({ name: "child", mountId: "child" });
	expect(invocations).toBe(0);
	expect(parent.checkpoint().mounts?.[0].checkpoint.name).toBe("child");
	expect(n.status.lifecycle).toBe("inactive");
});

// The approved API takes a path string, with no compatibility envelope.
it("refuses the removed mount options envelope", () => {
	expect(() => {
		// @ts-expect-error D190: the third argument is a path string.
		publicApi.topology.mount(graph(), graph(), { at: "child" });
	}).toThrow("non-empty string");
});
