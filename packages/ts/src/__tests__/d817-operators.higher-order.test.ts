/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4),
 * graphrefly-ts:D193 (1)): the higher-order family.
 *
 * TS harness for the active root contracts O-switchMap@1, O-mergeMap@1, O-concatMap@1 and
 * O-exhaustMap@1, read with O-common@2 (~/src/graphrefly/operators/contracts.jsonl at the pinned
 * root commit). The cases are written from the contract sentences; the canonical traces they echo
 * are named, and the trace report (traces:report) is the package's result against those traces.
 * A project must return a Node (O-common@2, graphrefly-ts:D191 (4)); the operator keeps each inner
 * at a fixed path `<id>/inner<N>`, replaced in place (graphrefly-ts:D193 (1)).
 */
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx/types.js";
import {
	concatMap,
	defaultRestoreRegistry,
	define,
	exhaustMap,
	type Graph,
	type GraphRestoreRegistry,
	graph,
	type Message,
	mergeMap,
	type Node,
	restoreGraph,
	restoreRegistry,
	type StateNode,
	switchMap,
} from "../index.js";
import type { Wave } from "../protocol/messages.js";

/** A state with no value yet (operators/README.md `state: []`). */
const none = <T>() => undefined as unknown as T;
const pending = (...msgs: Message[]): Wave => [["PENDING"], ...msgs];
const start = (...msgs: Message[]): Wave => [["START"], ...msgs];
const resolved = pending(["RESOLVED"]);

function record(n: Node<unknown>) {
	const arrays: Wave[] = [];
	const stop = n.subscribe((w) => arrays.push(w));
	return { arrays, stop };
}
function during(arrays: readonly Wave[], body: () => void): Wave[] {
	const at = arrays.length;
	body();
	return arrays.slice(at);
}
/** The first message of the last array, for an ERROR whose payload a throw gave. */
const lastKind = (arrays: readonly Wave[]) => (arrays.at(-1) as Wave).map((m) => m[0]);

/** The traces' `follow`: the node the outer value names in the graph it runs on. */
function follow(at: () => Graph, opts: { returnsOn?: [unknown, unknown]; log?: unknown[] } = {}) {
	return (v: string): Node<string> => {
		opts.log?.push(v);
		if (opts.returnsOn !== undefined && v === opts.returnsOn[0])
			return opts.returnsOn[1] as Node<string>;
		const node = at().find(v);
		if (node === undefined) throw new Error(`follow: no node ${v}`);
		return node as Node<string>;
	};
}

/** States A, B, C, N with a first value each, and an outer `o` with none. */
function letters(g: Graph) {
	const s = (id: string, v: string) => g.state<string>(v, { name: id });
	return {
		A: s("A", "a1"),
		B: s("B", "b1"),
		C: s("C", "c1"),
		N: s("N", "n1"),
		o: g.state<string>(none<string>(), { name: "o" }),
	};
}

/** The traces' `arrays` helper: each element of its state's list is one array of one wave. */
function arrays(g: Graph, name: string) {
	const s = g.state<readonly unknown[]>(none<readonly unknown[]>(), { name: `${name}.raw` });
	const node = g.node(
		[s],
		(ctx: Ctx) => {
			for (const wave of ctx.deps[0].waves)
				for (const value of wave)
					for (const element of value as readonly unknown[])
						ctx.down((element as unknown[]).map((v) => ["DATA", v] as Message));
		},
		{ name },
	);
	return { s, node };
}

function restored(g: Graph, registry: GraphRestoreRegistry = defaultRestoreRegistry): Graph {
	return restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), { registry });
}
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

describe("O-common@2: a project must return a Node", () => {
	it("a switchMap whose project gives null, a number or a plain object ends with ERROR, without that wave's DATA (OT-705)", () => {
		for (const bad of [null, 5, { deps: ["A"] }]) {
			const g = graph();
			const { A, o } = letters(g);
			const x = g.initNode(switchMap(follow(() => g, { returnsOn: ["bad", bad] })), [o]);
			const r = record(x);
			o.set("A");
			expect(r.arrays.at(-1)).toEqual(pending(["DATA", "a1"]));
			const wave = during(r.arrays, () =>
				g.batch(() => {
					A.set("a2");
					o.set("bad");
				}),
			);
			expect(wave).toHaveLength(1);
			expect(lastKind(wave)).toEqual(["PENDING", "ERROR"]);
		}
	});

	it("a mergeMap whose project gives a string ends with ERROR (OT-706)", () => {
		const g = graph();
		const { o } = letters(g);
		const x = g.initNode(mergeMap(follow(() => g, { returnsOn: ["bad", "text"] })), [o]);
		const r = record(x);
		o.set("bad");
		expect(lastKind(r.arrays)).toEqual(["PENDING", "ERROR"]);
	});

	it("a waiting concatMap value is projected only when admitted, and then its non-Node result ends it without that wave's DATA (OT-707)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const log: unknown[] = [];
		const x = g.initNode(concatMap(follow(() => g, { returnsOn: ["bad", { deps: ["B"] }], log })), [
			o,
		]);
		const r = record(x);
		o.set("A");
		o.set("bad");
		expect(log).toEqual(["A"]);
		const wave = during(r.arrays, () =>
			g.batch(() => {
				A.set("a2");
				A.complete();
			}),
		);
		expect(log).toEqual(["A", "bad"]);
		expect(wave).toHaveLength(1);
		expect(lastKind(wave)).toEqual(["PENDING", "ERROR"]);
	});

	it("an exhaustMap does not call project while it holds an inner, and ends with ERROR when project then gives no Node (OT-708)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const log: unknown[] = [];
		const x = g.initNode(
			exhaustMap(follow(() => g, { returnsOn: ["bad", { deps: ["A"] }], log })),
			[o],
		);
		const r = record(x);
		o.set("A");
		o.set("B");
		A.complete();
		expect(log).toEqual(["A"]);
		o.set("bad");
		expect(lastKind(r.arrays)).toEqual(["PENDING", "ERROR"]);
	});

	it("an operator's input is one node: none, two, or one given twice is refused when it is built (O-common@2)", () => {
		const g = graph();
		const { o, A } = letters(g);
		const p = follow(() => g);
		expect(() => g.initNode(switchMap(p), [])).toThrow();
		expect(() => g.initNode(mergeMap(p), [o, A])).toThrow();
		expect(() => g.initNode(concatMap(p), [o, o])).toThrow();
	});
});

describe("O-switchMap@1", () => {
	it("follows the inner of the latest outer value, releasing the one before it; after the outer's COMPLETE it ends when the selected inner ends (OT-215)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o], { name: "x" });
		const r = record(x);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a1"])]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([pending(["DATA", "a2"])]);
		expect(during(r.arrays, () => o.set("B"))).toEqual([resolved, pending(["DATA", "b1"])]);
		expect(during(r.arrays, () => A.set("a3"))).toEqual([]);
		expect(during(r.arrays, () => o.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => B.set("b3"))).toEqual([pending(["DATA", "b3"])]);
		expect(during(r.arrays, () => B.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("ends at once when the outer completes while it selects nothing (OT-216)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		A.complete();
		expect(during(r.arrays, () => o.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("the selected inner's ERROR and the outer's ERROR end it without that wave's DATA (OT-219)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					A.set("a2");
					A.error("inner");
				}),
			),
		).toEqual([pending(["ERROR", "inner"])]);
	});

	it("same wave: the new selection is applied first, so the superseded inner's DATA of that wave is not sent (OT-222)", () => {
		const g = graph();
		const { A, N, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					A.set("a2");
					o.set("N");
				}),
			),
		).toEqual([resolved, pending(["DATA", "n1"])]);
		expect(during(r.arrays, () => N.set("n2"))).toEqual([pending(["DATA", "n2"])]);
	});

	it("an outer value that projects to the node already followed supersedes nothing (OT-221)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([pending(["DATA", "a2"])]);
	});

	it("an outer INVALIDATE retracts and releases the selection; the next outer value selects anew (OT-226, OT-229)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		expect(during(r.arrays, () => o.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([]);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a2"])]);
		o.set("B");
		expect(during(r.arrays, () => A.invalidate())).toEqual([]);
		expect(during(r.arrays, () => B.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => B.set("b2"))).toEqual([pending(["DATA", "b2"])]);
	});

	it("recovery: a restore keeps the selected inner without calling project, and an unchanged value is no new occurrence (OT-230)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const calls: unknown[] = [];
		let current = g;
		const project = define(
			"trace.follow",
			follow(() => current, { log: calls }),
		);
		const registry = restoreRegistry([project], defaultRestoreRegistry);
		const x = g.initNode(switchMap(project), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		A.set("a2");
		// The checkpoint is taken while the operator is active, as a trace's restore step does.
		const h = restored(g, registry);
		r.stop();
		current = h;
		expect(calls).toEqual(["A"]);
		const r2 = record(h.find("x") as Node<unknown>);
		expect(r2.arrays).toEqual([start(["DATA", "a2"])]);
		expect(during(r2.arrays, () => stateIn<string>(h, "A").set("a3"))).toEqual([
			pending(["DATA", "a3"]),
		]);
		expect(calls).toEqual(["A"]);
	});

	it("recovery: a restored switchMap whose outer no longer holds a value releases its selection and keeps its output (OT-335)", () => {
		const g = graph();
		const { o } = letters(g);
		let current = g;
		const project = define(
			"trace.follow",
			follow(() => current),
		);
		const registry = restoreRegistry([project], defaultRestoreRegistry);
		const x = g.initNode(switchMap(project), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		// The checkpoint is taken while the operator is active, as a trace's restore step does.
		const h = restored(g, registry);
		r.stop();
		current = h;
		stateIn<string>(h, "o").invalidate();
		const r2 = record(h.find("x") as Node<unknown>);
		expect(r2.arrays).toEqual([start(["DATA", "a1"])]);
		expect(during(r2.arrays, () => stateIn<string>(h, "A").set("a2"))).toEqual([]);
	});
});

describe("O-mergeMap@1", () => {
	it("projects every outer value and sends the DATA of every inner it holds; after the outer's COMPLETE it ends when the work is done (OT-235)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const x = g.initNode(mergeMap(follow(() => g)), [o]);
		const r = record(x);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a1"])]);
		expect(during(r.arrays, () => o.set("B"))).toEqual([resolved, pending(["DATA", "b1"])]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([pending(["DATA", "a2"])]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => o.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => B.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("an outer value that projects to a node it already holds adds no inner and takes no slot (OT-239)", () => {
		const g = graph();
		const { A, B, C, o } = letters(g);
		const x = g.initNode(
			mergeMap(
				follow(() => g),
				{ concurrent: 2 },
			),
			[o],
		);
		const r = record(x);
		o.set("A");
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([pending(["DATA", "a2"])]);
		expect(during(r.arrays, () => o.set("B"))).toEqual([resolved, pending(["DATA", "b1"])]);
		expect(during(r.arrays, () => o.set("C"))).toEqual([resolved]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved, pending(["DATA", "c1"])]);
		expect(during(r.arrays, () => C.set("c2"))).toEqual([pending(["DATA", "c2"])]);
		expect(during(r.arrays, () => B.set("b2"))).toEqual([pending(["DATA", "b2"])]);
	});

	it("capacity is a positive integer, refused otherwise when the operator is built (O-mergeMap@1)", () => {
		const p = (v: string) => v as unknown as Node<string>;
		for (const bad of [0, -1, 1.5, Number.NaN])
			expect(() => mergeMap(p, { concurrent: bad })).toThrow(RangeError);
		expect(() => mergeMap(p, { concurrent: Number.POSITIVE_INFINITY })).not.toThrow();
	});

	it("an inner's ERROR ends it without another inner's DATA of that wave (OT-240)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const x = g.initNode(mergeMap(follow(() => g)), [o]);
		const r = record(x);
		o.set("A");
		o.set("B");
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					A.set("a2");
					B.error("b");
				}),
			),
		).toEqual([pending(["ERROR", "b"])]);
	});

	it("same wave: an idle one that receives [A, B] and [C] accepts all three in order (OT-242)", () => {
		const g = graph();
		letters(g);
		const outer = arrays(g, "raw");
		const x = g.initNode(mergeMap(follow(() => g)), [outer.node as Node<string>]);
		const r = record(x);
		expect(during(r.arrays, () => outer.s.set([["A", "B"], ["C"]]))).toEqual([
			resolved,
			pending(["DATA", "a1"]),
			pending(["DATA", "b1"]),
			pending(["DATA", "c1"]),
		]);
	});

	it("invalidation: an outer INVALIDATE retracts; held inners keep running and waiting values stay in order (OT-244)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const x = g.initNode(
			mergeMap(
				follow(() => g),
				{ concurrent: 1 },
			),
			[o],
		);
		const r = record(x);
		o.set("A");
		o.set("B");
		expect(during(r.arrays, () => o.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => A.set("a2"))).toEqual([pending(["DATA", "a2"])]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved, pending(["DATA", "b1"])]);
		expect(during(r.arrays, () => B.invalidate())).toEqual([pending(["INVALIDATE"])]);
	});

	it("recovery: a restore keeps the accepted inners and the waiting values in order, without calling project for them (OT-246)", () => {
		const g = graph();
		const { o } = letters(g);
		const calls: unknown[] = [];
		let current = g;
		const project = define(
			"trace.follow",
			follow(() => current, { log: calls }),
		);
		const registry = restoreRegistry([project], defaultRestoreRegistry);
		const x = g.initNode(mergeMap(project, { concurrent: 2 }), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		o.set("B");
		o.set("C");
		// The checkpoint is taken while the operator is active, as a trace's restore step does.
		const h = restored(g, registry);
		r.stop();
		current = h;
		const r2 = record(h.find("x") as Node<unknown>);
		expect(r2.arrays).toEqual([start(["DATA", "b1"])]);
		expect(calls).toEqual(["A", "B"]);
		expect(during(r2.arrays, () => stateIn<string>(h, "A").complete())).toEqual([
			resolved,
			pending(["DATA", "c1"]),
		]);
		expect(calls).toEqual(["A", "B", "C"]);
	});
});

describe("O-concatMap@1", () => {
	it("holds one inner at a time; later outer values wait in order, unprojected (OT-250)", () => {
		const g = graph();
		const { A, B, o } = letters(g);
		const log: unknown[] = [];
		const x = g.initNode(concatMap(follow(() => g, { log })), [o]);
		const r = record(x);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a1"])]);
		expect(during(r.arrays, () => o.set("B"))).toEqual([resolved]);
		expect(during(r.arrays, () => o.set("C"))).toEqual([resolved]);
		expect(log).toEqual(["A"]);
		expect(during(r.arrays, () => B.set("b2"))).toEqual([]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved, pending(["DATA", "b2"])]);
		expect(during(r.arrays, () => o.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => B.complete())).toEqual([resolved, pending(["DATA", "c1"])]);
	});

	it("same wave: an idle concatMap that receives [A, B] and [C] starts A and keeps B and C waiting (OT-18)", () => {
		const g = graph();
		const { A, B } = letters(g);
		const outer = arrays(g, "raw");
		const x = g.initNode(concatMap(follow(() => g)), [outer.node as Node<string>]);
		const r = record(x);
		expect(during(r.arrays, () => outer.s.set([["A", "B"], ["C"]]))).toEqual([
			resolved,
			pending(["DATA", "a1"]),
		]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved, pending(["DATA", "b1"])]);
		expect(during(r.arrays, () => B.complete())).toEqual([resolved, pending(["DATA", "c1"])]);
	});

	it("recovery: a restore keeps the held inner and the waiting values (OT-257)", () => {
		const g = graph();
		const { o } = letters(g);
		let current = g;
		const project = define(
			"trace.follow",
			follow(() => current),
		);
		const registry = restoreRegistry([project], defaultRestoreRegistry);
		const x = g.initNode(concatMap(project), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		o.set("B");
		// The checkpoint is taken while the operator is active, as a trace's restore step does.
		const h = restored(g, registry);
		r.stop();
		current = h;
		const r2 = record(h.find("x") as Node<unknown>);
		expect(r2.arrays).toEqual([start(["DATA", "a1"])]);
		expect(during(r2.arrays, () => stateIn<string>(h, "A").complete())).toEqual([
			resolved,
			pending(["DATA", "b1"]),
		]);
	});
});

describe("O-exhaustMap@1", () => {
	it("projects an outer value only when it holds no inner and ignores those that arrive meanwhile (OT-260)", () => {
		const g = graph();
		const { A, C, o } = letters(g);
		const x = g.initNode(exhaustMap(follow(() => g)), [o]);
		const r = record(x);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a1"])]);
		expect(during(r.arrays, () => o.set("B"))).toEqual([resolved]);
		expect(during(r.arrays, () => A.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => o.set("C"))).toEqual([resolved, pending(["DATA", "c1"])]);
		expect(during(r.arrays, () => o.complete())).toEqual([resolved]);
		expect(during(r.arrays, () => C.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("same wave: an idle one that receives [A, B] and [C] accepts A and ignores B and C, also when A had ended (OT-264)", () => {
		const g = graph();
		const { A, B } = letters(g);
		A.complete();
		const outer = arrays(g, "raw");
		const x = g.initNode(exhaustMap(follow(() => g)), [outer.node as Node<string>]);
		const r = record(x);
		expect(during(r.arrays, () => outer.s.set([["A", "B"], ["C"]]))).toEqual([
			resolved,
			pending(["DATA", "a1"]),
		]);
		expect(during(r.arrays, () => B.set("b2"))).toEqual([]);
	});

	it("recovery: a restore keeps the held inner and still ignores outer values (OT-267)", () => {
		const g = graph();
		const { o } = letters(g);
		let current = g;
		const project = define(
			"trace.follow",
			follow(() => current),
		);
		const registry = restoreRegistry([project], defaultRestoreRegistry);
		const x = g.initNode(exhaustMap(project), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		// The checkpoint is taken while the operator is active, as a trace's restore step does.
		const h = restored(g, registry);
		r.stop();
		current = h;
		const r2 = record(h.find("x") as Node<unknown>);
		expect(r2.arrays).toEqual([start(["DATA", "a1"])]);
		expect(during(r2.arrays, () => stateIn<string>(h, "o").set("B"))).toEqual([resolved]);
		expect(during(r2.arrays, () => stateIn<string>(h, "A").set("a2"))).toEqual([
			pending(["DATA", "a2"]),
		]);
	});
});

describe("fixed inner slots (graphrefly-ts:D193 (1))", () => {
	it("an inner sits at <id>/inner<N>, and a switch replaces it in place: no other node is made and none is released", () => {
		const g = graph();
		const { o } = letters(g);
		const x = g.initNode(switchMap(follow(() => g)), [o], { name: "x" });
		const r = record(x);
		o.set("A");
		o.set("B");
		o.set("C");
		const ids = g.describe().map((n) => n.id);
		expect(ids.filter((id) => id.startsWith("x/"))).toEqual(["x/inner"]);
		expect(g.describe().find((n) => n.id === "x")?.deps).toEqual(["o", "x/inner"]);
		expect(g.describe().find((n) => n.id === "x/inner")?.deps).toEqual(["C"]);
		r.stop();
		expect(g.find("x/inner")).toBeDefined();
	});

	it("a mergeMap's inners take the first free slot: inner, inner1, and a freed one is reused (OT-242)", () => {
		const g = graph();
		const { A, o } = letters(g);
		const x = g.initNode(mergeMap(follow(() => g)), [o], { name: "x" });
		record(x);
		o.set("A");
		o.set("B");
		expect(g.describe().find((n) => n.id === "x")?.deps).toEqual(["o", "x/inner", "x/inner1"]);
		A.complete();
		o.set("C");
		expect(g.describe().find((n) => n.id === "x")?.deps).toEqual(["o", "x/inner1", "x/inner"]);
		expect(g.describe().find((n) => n.id === "x/inner")?.deps).toEqual(["C"]);
	});

	it("an operator given a project definition carries a recipe, so a graph that requires recipes accepts it (O-common@2)", () => {
		const g = graph({ requireRecipe: true });
		const o = g.state<string>(none<string>(), { name: "o" });
		g.state<string>("a1", { name: "A" });
		const project = define(
			"trace.follow",
			follow(() => g),
		);
		const x = g.initNode(mergeMap(project, { concurrent: 2 }), [o], { name: "x" });
		expect(g.definition("x").recipe).toEqual({
			ref: "mergeMap",
			config: { project: "trace.follow", concurrent: 2 },
		});
		const r = record(x);
		expect(during(r.arrays, () => o.set("A"))).toEqual([resolved, pending(["DATA", "a1"])]);
		expect(() => g.initNode(switchMap(follow(() => g)), [o])).toThrow(/recipe/);
	});
});
