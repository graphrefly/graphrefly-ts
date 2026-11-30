/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * combine family.
 *
 * TS harness for the active root contracts O-merge@1, O-withLatestFrom@1, O-zip@2, O-concat@1 and
 * O-race@1, read with O-common@2 (~/src/graphrefly/operators/contracts.jsonl at the pinned root
 * commit). The cases are written from the contract sentences; the canonical traces they echo are
 * named, and the trace report (traces:report) is the package's result against those traces.
 * DS-20 dropped combine; derived is the one latest-value combinator (operators/README.md).
 */
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx/types.js";
import * as operators from "../index.js";
import {
	concat,
	defaultRestoreRegistry,
	type Graph,
	graph,
	type Message,
	merge,
	type Node,
	race,
	restoreGraph,
	type StateNode,
	withLatestFrom,
	zip,
} from "../index.js";
import type { Wave } from "../protocol/messages.js";

/** A state with no value yet (operators/README.md `state: []`). */
const none = <T>() => undefined as unknown as T;
const pending = (...msgs: Message[]): Wave => [["PENDING"], ...msgs];
const start = (...msgs: Message[]): Wave => [["START"], ...msgs];

function record(n: Node<unknown>) {
	const arrays: Wave[] = [];
	const stop = n.subscribe((w) => arrays.push(w));
	return { arrays, stop };
}
function during(arrays: readonly Wave[], body: () => void): Wave[] {
	const start = arrays.length;
	body();
	return arrays.slice(start);
}

/**
 * A source that sends each element of its state's list as one array in one wave: a list is that
 * list as DATA, "INVALIDATE" and "COMPLETE" those messages, { error } an ERROR (the traces'
 * `arrays` helper, operators/README.md).
 */
function arrays(g: Graph, name?: string) {
	const s = g.state<readonly unknown[]>(none<readonly unknown[]>());
	const node = g.node(
		[s],
		(ctx: Ctx) => {
			for (const wave of ctx.deps[0].waves)
				for (const value of wave)
					for (const element of value as readonly unknown[]) {
						if (Array.isArray(element)) ctx.down(element.map((v) => ["DATA", v] as Message));
						else if (element === "INVALIDATE") ctx.down([["INVALIDATE"]]);
						else if (element === "COMPLETE") ctx.down([["COMPLETE"]]);
						else ctx.down([["ERROR", (element as { error: unknown }).error]]);
					}
		},
		name === undefined ? {} : { name },
	);
	return { s, node };
}

function restored(g: Graph): Graph {
	return restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), {
		registry: defaultRestoreRegistry,
	});
}
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

describe("combine is not in the set (DS-20; operators/README.md)", () => {
	it("the package exports no combine operator: derived is the latest-value combinator", () => {
		expect("combine" in operators).toBe(false);
	});
});

describe("O-merge@1", () => {
	it("at activation each input's held value is its own array, so the snapshot is the last one that carried DATA (OT-90)", () => {
		const g = graph();
		const a = g.state(1);
		const b = g.state(2);
		const m = g.initNode(merge<number>(), [a, b]);
		const r = record(m);
		expect(r.arrays).toEqual([start(["DATA", 2])]);
	});

	it("an INVALIDATE of one input and DATA of another in one wave: the retraction goes out first (OT-90, OT-13)", () => {
		const g = graph();
		const a = g.state(1);
		const b = g.state(2);
		const m = g.initNode(merge<number>(), [a, b]);
		const r = record(m);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					b.set(3);
					a.invalidate();
				}),
			),
		).toEqual([pending(["INVALIDATE"]), pending(["DATA", 3])]);
	});

	it("inputs go in declared order within a wave, each input's arrays as they came (OT-12, OT-136)", () => {
		const g = graph();
		const x = arrays(g);
		const y = g.state<number>(none<number>());
		const m = g.initNode(merge<number>(), [x.node, y]);
		const r = record(m);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					y.set(9);
					x.s.set([[1, 2], [3]]);
				}),
			),
		).toEqual([pending(["DATA", 1], ["DATA", 2]), pending(["DATA", 3]), pending(["DATA", 9])]);
	});

	it("merge, zip, concat and race take at least one input; withLatestFrom a primary and a secondary", () => {
		const g = graph();
		const a = g.state(1);
		for (const op of [merge(), zip(), concat(), race()])
			expect(() => g.initNode(op as never, [])).toThrow(/input/);
		expect(() => g.initNode(withLatestFrom(), [a])).toThrow(/input/);
	});
});

describe("O-withLatestFrom@1", () => {
	it("with two secondaries: a primary DATA is dropped while one has no value, and sent with both once they have (OT-91)", () => {
		const g = graph();
		const p = g.state<number>(none<number>());
		const s1 = g.state(10);
		const s2 = g.state<string>(none<string>());
		const w = g.initNode(withLatestFrom(), [p, s1, s2]);
		const r = record(w);
		expect(during(r.arrays, () => p.set(1))).toEqual([pending(["RESOLVED"])]);
		expect(during(r.arrays, () => s2.set("x"))).toEqual([pending(["RESOLVED"])]);
		expect(during(r.arrays, () => p.set(2))).toEqual([pending(["DATA", [2, 10, "x"]])]);
	});

	it("a secondary's INVALIDATE retracts and clears it; a primary's retracts and keeps the secondaries (OT-91)", () => {
		const g = graph();
		const p = g.state<number>(none<number>());
		const s1 = g.state(10);
		const w = g.initNode(withLatestFrom(), [p, s1]);
		const r = record(w);
		p.set(2);
		expect(during(r.arrays, () => s1.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => p.set(3))).toEqual([pending(["RESOLVED"])]);
		s1.set(11);
		p.set(4);
		expect(during(r.arrays, () => p.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => p.set(5))).toEqual([pending(["DATA", [5, 11]])]);
	});

	it("a secondary that completed keeps its value; the primary's COMPLETE ends it, after that wave's DATA (OT-91)", () => {
		const g = graph();
		const p = g.state<number>(none<number>());
		const s1 = g.state(11);
		const w = g.initNode(withLatestFrom(), [p, s1]);
		const r = record(w);
		expect(during(r.arrays, () => s1.complete())).toEqual([pending(["RESOLVED"])]);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					p.set(6);
					p.complete();
				}),
			),
		).toEqual([pending(["DATA", [6, 11]]), pending(["COMPLETE"])]);
	});

	it("one output array for each primary array (OT-91)", () => {
		const g = graph();
		const pa = arrays(g);
		const s = g.state(7);
		const w = g.initNode(withLatestFrom(), [pa.node, s]);
		const r = record(w);
		expect(during(r.arrays, () => pa.s.set([[1], [2, 3]]))).toEqual([
			pending(["DATA", [1, 7]]),
			pending(["DATA", [2, 7]], ["DATA", [3, 7]]),
		]);
	});

	it("a primary value held at activation is an occurrence, at every activation (OT-103)", () => {
		const g = graph();
		const p = g.state(1);
		const s = g.state(10);
		const w = g.initNode(withLatestFrom(), [p, s]);
		const r = record(w);
		expect(r.arrays).toEqual([start(["DATA", [1, 10]])]);
		r.stop();
		const again = record(w);
		expect(again.arrays).toEqual([start(["DATA", [1, 10]])]);
	});
});

describe("O-zip@2", () => {
	it("activated on a completed input and one ended with ERROR, the last tuple ends zip and the ERROR is not sent (OT-111)", () => {
		const g = graph();
		const a = g.state(1);
		const b = g.state(2);
		const z = g.initNode(zip(), [a, b]);
		a.complete();
		b.error("boom");
		expect(record(z).arrays).toEqual([start(["DATA", [1, 2]], ["COMPLETE"])]);
	});

	it("an input that ended with ERROR does not end zip as a completed one does: its ERROR ends it without the run's tuple (OT-111)", () => {
		const g = graph();
		const a = g.state(1);
		const b = g.state(2);
		const z = g.initNode(zip(), [a, b]);
		b.error("boom");
		expect(record(z).arrays).toEqual([start(["ERROR", "boom"])]);
		const a4 = g.state<number>(none<number>());
		const b4 = g.state<number>(none<number>());
		const z4 = g.initNode(zip(), [a4, b4]);
		const r = record(z4);
		a4.set(1);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					b4.set(2);
					b4.error("boom");
				}),
			),
		).toEqual([pending(["ERROR", "boom"])]);
	});

	it("a run's tuples go in one array, with the COMPLETE when an input that completed has nothing queued (OT-15, OT-92)", () => {
		const g = graph();
		const a = arrays(g);
		const b = g.state<number>(none<number>());
		const z = g.initNode(zip(), [a.node, b]);
		const r = record(z);
		a.s.set([[1, 2], "COMPLETE"]);
		expect(during(r.arrays, () => b.set(10))).toEqual([pending(["DATA", [1, 10]])]);
		expect(during(r.arrays, () => b.set(20))).toEqual([pending(["DATA", [2, 20]], ["COMPLETE"])]);
	});

	it("an INVALIDATE retracts the output and keeps the queues (OT-92)", () => {
		const g = graph();
		const a = g.state<number>(none<number>());
		const b = g.state<number>(none<number>());
		const z = g.initNode(zip(), [a, b]);
		const r = record(z);
		a.set(1);
		b.set(10);
		a.set(2);
		expect(during(r.arrays, () => a.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => b.set(20))).toEqual([pending(["DATA", [2, 20]])]);
	});

	it("an input replaced by a new instance is no longer counted as completed; what was queued from it stays (OT-138)", () => {
		const g = graph();
		const sa = g.state(1);
		const e = g.state<number>(none<number>());
		const b = g.state<number>(none<number>());
		const a = g.initNode(merge<number>(), [sa], { name: "a" });
		const z = g.initNode(zip(), [a, b]);
		const r = record(z);
		expect(during(r.arrays, () => sa.complete())).toEqual([pending(["RESOLVED"])]);
		g.replace(a, [e], (ctx) => {
			for (const w of ctx.deps[0].waves)
				if (w.length > 0) ctx.down(w.map((v): Message => ["DATA", v]));
		});
		expect(during(r.arrays, () => b.set(10))).toEqual([pending(["DATA", [1, 10]])]);
		expect(during(r.arrays, () => e.set(7))).toEqual([pending(["RESOLVED"])]);
		expect(during(r.arrays, () => b.set(20))).toEqual([pending(["DATA", [7, 20]])]);
		expect(during(r.arrays, () => b.complete())).toEqual([pending(["COMPLETE"])]);
	});
});

describe("O-concat@1", () => {
	it("concat depends on one source at a time, from the first (R-request-order)", () => {
		const g = graph();
		const a = g.state<number>(none<number>(), { name: "a" });
		const b = g.state("b0", { name: "b" });
		const c = g.state<number>(none<number>(), { name: "c" });
		const x = g.initNode(concat(), [a, b, c], { name: "x" });
		record(x);
		expect(g.describe().find((n) => n.id === "x")?.deps).toEqual(["a"]);
		a.complete();
		expect(g.describe().find((n) => n.id === "x")?.deps).toEqual(["b"]);
	});

	it("what a later source sent before its turn is not replayed, only what it holds then (OT-93)", () => {
		const g = graph();
		const a = g.state<number>(none<number>());
		const b = g.state("b0");
		const c = g.state<number>(none<number>());
		const x = g.initNode(concat(), [a, b, c]);
		const r = record(x);
		expect(during(r.arrays, () => a.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(r.arrays, () => b.set("b1"))).toEqual([]);
		expect(during(r.arrays, () => a.invalidate())).toEqual([pending(["INVALIDATE"])]);
		a.set(2);
		expect(during(r.arrays, () => a.complete())).toEqual([
			pending(["RESOLVED"]),
			pending(["DATA", "b1"]),
		]);
		expect(during(r.arrays, () => b.complete())).toEqual([pending(["RESOLVED"])]);
		expect(during(r.arrays, () => c.set(9))).toEqual([pending(["DATA", 9])]);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					c.set(10);
					c.complete();
				}),
			),
		).toEqual([pending(["DATA", 10]), pending(["COMPLETE"])]);
	});

	it("a source that completed before its turn gives what it holds and is passed (OT-103)", () => {
		const g = graph();
		const e = g.state<number>(none<number>());
		const f = g.state<string>(none<string>());
		const h = g.state<number>(none<number>());
		const x = g.initNode(concat(), [e, f, h]);
		const r = record(x);
		expect(during(r.arrays, () => f.set("f1"))).toEqual([]);
		expect(during(r.arrays, () => f.complete())).toEqual([]);
		e.set(1);
		expect(during(r.arrays, () => e.complete())).toEqual([
			pending(["RESOLVED"]),
			pending(["DATA", "f1"]),
		]);
		expect(during(r.arrays, () => h.set(3))).toEqual([pending(["DATA", 3])]);
	});

	it("the current source's ERROR ends concat (OT-93)", () => {
		const g = graph();
		const a = g.state<number>(none<number>());
		const b = g.state<number>(none<number>());
		const x = g.initNode(concat(), [a, b]);
		const r = record(x);
		a.set(1);
		expect(during(r.arrays, () => a.error("boom"))).toEqual([pending(["ERROR", "boom"])]);
	});

	it("a checkpoint keeps the source concat is at: restored, it follows that one and goes on (OT-95)", () => {
		const g = graph();
		const c1 = g.state<number>(none<number>(), { name: "c1" });
		g.state<number>(none<number>(), { name: "c2" });
		g.state<number>(none<number>(), { name: "c3" });
		const x = g.initNode(
			concat(),
			[c1, g.find("c2") as Node<number>, g.find("c3") as Node<number>],
			{ name: "x" },
		);
		record(x);
		c1.set(1);
		c1.complete();
		const g2 = restored(g);
		const r = record(g2.find("x") as Node<unknown>);
		expect(r.arrays).toEqual([start(["DATA", 1])]);
		expect(during(r.arrays, () => stateIn<number>(g2, "c2").set(5))).toEqual([
			pending(["DATA", 5]),
		]);
		expect(during(r.arrays, () => stateIn<number>(g2, "c2").complete())).toEqual([
			pending(["RESOLVED"]),
		]);
		expect(during(r.arrays, () => stateIn<number>(g2, "c3").set(7))).toEqual([
			pending(["DATA", 7]),
		]);
	});
});

describe("O-race@1", () => {
	it("selects the first input to deliver, by declared order within a wave, and follows it alone (OT-94)", () => {
		const g = graph();
		const a = g.state<string>(none<string>());
		const b = g.state<string>(none<string>());
		const c = g.state<string>(none<string>());
		const r = g.initNode(race<string>(), [a, b, c]);
		const k = record(r);
		expect(
			during(k.arrays, () =>
				g.batch(() => {
					c.set("c1");
					b.set("b1");
				}),
			),
		).toEqual([pending(["DATA", "b1"])]);
		expect(during(k.arrays, () => c.set("c2"))).toEqual([]);
		expect(during(k.arrays, () => a.set("a1"))).toEqual([]);
		expect(during(k.arrays, () => b.invalidate())).toEqual([pending(["INVALIDATE"])]);
		b.set("b3");
		expect(during(k.arrays, () => b.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("a terminal selects its input; an input that has only ended can be selected (OT-94)", () => {
		const g = graph();
		const a3 = g.state<number>(none<number>());
		const b3 = g.state<number>(none<number>());
		const r3 = g.initNode(race<number>(), [a3, b3]);
		const k = record(r3);
		expect(during(k.arrays, () => a3.complete())).toEqual([pending(["COMPLETE"])]);
		expect(during(k.arrays, () => b3.set(1))).toEqual([]);
	});

	it("a loser's ERROR in the selecting wave is not sent; the selected input's ERROR ends race (OT-94)", () => {
		const g = graph();
		const a4 = g.state<number>(none<number>());
		const b4 = g.state<number>(none<number>());
		const k4 = record(g.initNode(race<number>(), [a4, b4]));
		expect(
			during(k4.arrays, () =>
				g.batch(() => {
					a4.set(1);
					b4.error("boom");
				}),
			),
		).toEqual([pending(["DATA", 1])]);
		const a5 = g.state<number>(none<number>());
		const b5 = g.state<number>(none<number>());
		const k5 = record(g.initNode(race<number>(), [a5, b5]));
		expect(
			during(k5.arrays, () =>
				g.batch(() => {
					a5.error("boom");
					b5.set(1);
				}),
			),
		).toEqual([pending(["ERROR", "boom"])]);
	});

	it("an input invalidated before activation that holds no DATA does not win (OT-94)", () => {
		const g = graph();
		const a6 = g.state("v");
		const b6 = g.state("w");
		const r6 = g.initNode(race<string>(), [a6, b6]);
		a6.invalidate();
		expect(record(r6).arrays).toEqual([start(["DATA", "w"])]);
	});

	it("a loser's INVALIDATE that arrives before it is released does not retract what the selected input supplied (OT-106)", () => {
		const g = graph();
		const a = g.state<number>(none<number>());
		const b = g.state<number>(none<number>());
		const tp = g.initNode(
			operators.tap(() => b.invalidate()),
			[a],
		);
		record(tp);
		const r = g.initNode(race<number>(), [a, b]);
		const k = record(r);
		expect(
			during(k.arrays, () =>
				g.batch(() => {
					a.set(1);
					b.set(2);
				}),
			),
		).toEqual([pending(["DATA", 1]), pending(["RESOLVED"])]);
		expect(record(r).arrays).toEqual([start(["DATA", 1])]);
	});

	it("a checkpoint keeps the selection: restored, race follows the selected input alone (OT-95)", () => {
		const g = graph();
		const d = g.state<string>(none<string>(), { name: "d" });
		const e = g.state<string>(none<string>(), { name: "e" });
		const r = g.initNode(race<string>(), [d, e], { name: "r" });
		record(r);
		e.set("e1");
		const g2 = restored(g);
		const k = record(g2.find("r") as Node<unknown>);
		expect(k.arrays).toEqual([start(["DATA", "e1"])]);
		expect(during(k.arrays, () => stateIn<string>(g2, "d").set("d1"))).toEqual([]);
		expect(during(k.arrays, () => stateIn<string>(g2, "e").set("e2"))).toEqual([
			pending(["DATA", "e2"]),
		]);
	});
});
