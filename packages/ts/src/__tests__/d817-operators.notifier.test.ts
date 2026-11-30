/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * notifier family.
 *
 * TS harness for the active root contracts O-sample@1, O-takeUntil@1, O-buffer@1 and
 * O-bufferCount@1, read with O-common@2 (~/src/graphrefly/operators/contracts.jsonl at the pinned
 * root commit). The cases are written from the contract sentences; the canonical traces they echo
 * are named, and the trace report (traces:report) is the package's result against those traces.
 */
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx/types.js";
import {
	buffer,
	bufferCount,
	defaultRestoreRegistry,
	type Graph,
	graph,
	type Message,
	type Node,
	restoreGraph,
	type StateNode,
	sample,
	takeUntil,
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

/** The traces' `arrays` helper (operators/README.md): each list element is one array. */
function arrays(g: Graph) {
	const s = g.state<readonly unknown[]>(none<readonly unknown[]>());
	const node = g.node([s], (ctx: Ctx) => {
		for (const wave of ctx.deps[0].waves)
			for (const value of wave)
				for (const element of value as readonly unknown[]) {
					if (Array.isArray(element)) ctx.down(element.map((v) => ["DATA", v] as Message));
					else if (element === "INVALIDATE") ctx.down([["INVALIDATE"]]);
					else if (element === "COMPLETE") ctx.down([["COMPLETE"]]);
					else ctx.down([["ERROR", (element as { error: unknown }).error]]);
				}
	});
	return { s, node };
}

function restored(g: Graph): Graph {
	return restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), {
		registry: defaultRestoreRegistry,
	});
}
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

describe("the notifier's DATA in the run of activation is not an action (O-sample@1, O-takeUntil@1, O-buffer@1)", () => {
	it("a clock, notifier or flush input that held a value is not a tick, a stop or a flush; its next DATA is (OT-36)", () => {
		const g = graph();
		const s = g.state("A");
		const t = g.state("old tick");
		const sa = g.initNode(sample<string>(), [s, t]);
		const u = g.initNode(takeUntil<string>(), [s, t]);
		const b = g.initNode(buffer<string>(), [s, t]);
		const k1 = record(sa);
		const k2 = record(u);
		const k3 = record(b);
		expect(k1.arrays).toEqual([start()]);
		expect(k2.arrays).toEqual([start(["DATA", "A"])]);
		expect(k3.arrays).toEqual([start()]);
		t.set("new tick");
		expect(k1.arrays.at(-1)).toEqual(pending(["DATA", "A"]));
		expect(k2.arrays.at(-1)).toEqual(pending(["COMPLETE"]));
		expect(k3.arrays.at(-1)).toEqual(pending(["DATA", ["A"]]));
	});

	it("a notifier that had ended with ERROR at activation ends the operator; one that completed leaves it open (OT-118)", () => {
		const g = graph();
		const s3 = g.state(1);
		const n2 = g.state(9);
		const n3 = g.state(9);
		const a3 = g.initNode(sample<number>(), [s3, n2]);
		const a4 = g.initNode(sample<number>(), [s3, n3]);
		const u3 = g.initNode(takeUntil<number>(), [s3, n2]);
		const u4 = g.initNode(takeUntil<number>(), [s3, n3]);
		const b3 = g.initNode(buffer<number>(), [s3, n2]);
		const b4 = g.initNode(buffer<number>(), [s3, n3]);
		n2.complete();
		n3.error("EN");
		expect(record(a3).arrays).toEqual([start()]);
		expect(record(a4).arrays).toEqual([start(["ERROR", "EN"])]);
		expect(record(u3).arrays).toEqual([start(["DATA", 1])]);
		expect(record(u4).arrays).toEqual([start(["ERROR", "EN"])]);
		expect(record(b3).arrays).toEqual([start()]);
		expect(record(b4).arrays).toEqual([start(["ERROR", "EN"])]);
	});

	it("a source that has completed at activation ends them: takeUntil sends what it holds, buffer its tail (OT-118)", () => {
		const g = graph();
		const s1 = g.state(1);
		const n1 = g.state<number>(none<number>());
		const a1 = g.initNode(sample<number>(), [s1, n1]);
		const u1 = g.initNode(takeUntil<number>(), [s1, n1]);
		const b1 = g.initNode(buffer<number>(), [s1, n1]);
		s1.complete();
		expect(record(a1).arrays).toEqual([start(["COMPLETE"])]);
		expect(record(u1).arrays).toEqual([start(["DATA", 1], ["COMPLETE"])]);
		expect(record(b1).arrays).toEqual([start(["DATA", [1]], ["COMPLETE"])]);
	});
});

describe("O-sample@1", () => {
	it("a value is sent once: a further tick sends nothing until the source delivers again (OT-28)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const t = g.state<number>(none<number>());
		const sa = g.initNode(sample<string>(), [s, t]);
		const r = record(sa);
		s.set("A");
		expect(during(r.arrays, () => t.set(1))).toEqual([pending(["DATA", "A"])]);
		expect(during(r.arrays, () => t.set(2))).toEqual([pending(["RESOLVED"])]);
	});

	it("a clock INVALIDATE retracts nothing and keeps the pending value (OT-10)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const t = g.state<number>(none<number>());
		const sa = g.initNode(sample<string>(), [s, t]);
		const r = record(sa);
		s.set("A");
		t.set(1);
		s.set("B");
		expect(during(r.arrays, () => t.invalidate())).toEqual([pending(["RESOLVED"])]);
		expect(record(sa).arrays).toEqual([start(["DATA", "A"])]);
		expect(during(r.arrays, () => t.set(2))).toEqual([pending(["DATA", "B"])]);
	});

	it("a clock INVALIDATE followed by its DATA in one wave still samples (OT-39)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const t = g.state<number>(none<number>());
		const sa = g.initNode(sample<string>(), [s, t]);
		const r = record(sa);
		s.set("A");
		t.set(1);
		s.set("B");
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					t.invalidate();
					t.set(2);
				}),
			),
		).toEqual([pending(["DATA", "B"])]);
	});

	it("a source INVALIDATE retracts the output and discards the pending value (OT-11)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const t = g.state<number>(none<number>());
		const sa = g.initNode(sample<string>(), [s, t]);
		const r = record(sa);
		s.set("A");
		t.set(1);
		s.set("B");
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => t.set(2))).toEqual([pending(["RESOLVED"])]);
	});

	it("a tick in the wave of the source's COMPLETE sends the value before the COMPLETE; the clock's COMPLETE alone does not end it (OT-107)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const f = g.state<number>(none<number>());
		const sa = g.initNode(sample<number>(), [s, f]);
		const r = record(sa);
		s.set(1);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(2);
					f.set(1);
					s.complete();
				}),
			),
		).toEqual([pending(["DATA", 2]), pending(["COMPLETE"])]);
		const s2 = g.state<string>(none<string>());
		const c = g.state<number>(none<number>());
		const sa2 = g.initNode(sample<string>(), [s2, c]);
		const r2 = record(sa2);
		s2.set("A");
		expect(
			during(r2.arrays, () =>
				g.batch(() => {
					c.set(1);
					c.complete();
				}),
			),
		).toEqual([pending(["DATA", "A"])]);
		s2.set("B");
		expect(during(r2.arrays, () => s2.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("when both inputs end with ERROR in one wave the source's is sent (OT-107)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const sa = g.initNode(sample<number>(), [s, t]);
		const r = record(sa);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					t.error("EN");
					s.error("ES");
				}),
			),
		).toEqual([pending(["ERROR", "ES"])]);
	});

	it("restored, what the clock holds at its first activation is not a tick; the pending value is kept (OT-37, OT-46)", () => {
		const g = graph();
		const s = g.state<string>(none<string>(), { name: "s" });
		const t = g.state<number>(none<number>(), { name: "t" });
		const sa = g.initNode(sample<string>(), [s, t], { name: "sa" });
		record(sa);
		s.set("A");
		t.set(1);
		s.set("B");
		const g2 = restored(g);
		stateIn<number>(g2, "t").set(5);
		const r = record(g2.find("sa") as Node<unknown>);
		expect(r.arrays).toEqual([start(["DATA", "A"])]);
		expect(during(r.arrays, () => stateIn<number>(g2, "t").set(6))).toEqual([
			pending(["DATA", "B"]),
		]);
	});
});

describe("O-takeUntil@1", () => {
	it("the source's arrays pass as they came (OT-35, OT-29)", () => {
		const g = graph();
		const s = arrays(g);
		const t = g.state<number>(none<number>());
		const u = g.initNode(takeUntil<number>(), [s.node, t]);
		const r = record(u);
		expect(during(r.arrays, () => s.s.set([[1, 2], [3]]))).toEqual([
			pending(["DATA", 1], ["DATA", 2]),
			pending(["DATA", 3]),
		]);
	});

	it("the source's COMPLETE is an array of its own after that wave's source arrays (OT-29)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const u = g.initNode(takeUntil<number>(), [s, t]);
		const r = record(u);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(1);
					s.complete();
				}),
			),
		).toEqual([pending(["DATA", 1]), pending(["COMPLETE"])]);
	});

	it("a notifier INVALIDATE retracts nothing and stops nothing; a source INVALIDATE retracts (OT-30)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state(0);
		const u = g.initNode(takeUntil<number>(), [s, t]);
		const r = record(u);
		expect(r.arrays).toEqual([start()]);
		s.set(1);
		expect(during(r.arrays, () => t.invalidate())).toEqual([pending(["RESOLVED"])]);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		s.set(2);
		expect(during(r.arrays, () => t.set(1))).toEqual([pending(["COMPLETE"])]);
		expect(during(r.arrays, () => s.invalidate())).toEqual([]);
	});

	it("a notifier DATA completes the branch whatever ERROR the wave carries (OT-40)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const u = g.initNode(takeUntil<number>(), [s, t]);
		const r = record(u);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.error("boom");
					t.set(1);
				}),
			),
		).toEqual([pending(["COMPLETE"])]);
	});
});

describe("O-buffer@1", () => {
	it("collects payloads, dropping only their grouping; an empty batch is not sent (OT-9)", () => {
		const g = graph();
		const s = g.state<unknown>(none<unknown>());
		const t = g.state<number>(none<number>());
		const b = g.initNode(buffer<unknown>(), [s, t]);
		const r = record(b);
		s.set([1, 2]);
		s.set(3);
		expect(during(r.arrays, () => t.set(1))).toEqual([pending(["DATA", [[1, 2], 3]])]);
		expect(during(r.arrays, () => t.set(2))).toEqual([pending(["RESOLVED"])]);
	});

	it("the source's COMPLETE sends a nonempty tail in the terminal's array, and alone with none (OT-31, OT-42)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const b = g.initNode(buffer<number>(), [s, t]);
		const r = record(b);
		s.set(1);
		s.set(2);
		expect(during(r.arrays, () => s.complete())).toEqual([pending(["DATA", [1, 2]], ["COMPLETE"])]);
		const s2 = g.state<number>(none<number>());
		const b2 = g.initNode(buffer<number>(), [s2, t]);
		const r2 = record(b2);
		expect(during(r2.arrays, () => s2.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("a flush in the wave of the source's COMPLETE sends its batch as an array of its own before the COMPLETE (OT-107)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const f = g.state<number>(none<number>());
		const b = g.initNode(buffer<number>(), [s, f]);
		const r = record(b);
		s.set(1);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(2);
					f.set(1);
					s.complete();
				}),
			),
		).toEqual([pending(["DATA", [1, 2]]), pending(["COMPLETE"])]);
	});

	it("a flush INVALIDATE retracts nothing (OT-32)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const b = g.initNode(buffer<number>(), [s, t]);
		const r = record(b);
		s.set(1);
		t.set(1);
		expect(during(r.arrays, () => t.invalidate())).toEqual([pending(["RESOLVED"])]);
	});

	it("a source INVALIDATE retracts the output and keeps the collected payloads (OT-44)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const t = g.state<number>(none<number>());
		const b = g.initNode(buffer<string>(), [s, t]);
		const r = record(b);
		s.set("X");
		t.set(1);
		s.set("A");
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		s.set("B");
		expect(during(r.arrays, () => t.set(2))).toEqual([pending(["DATA", ["A", "B"]])]);
	});
});

describe("O-bufferCount@1", () => {
	it("batches formed in one run go each as its own array (OT-38)", () => {
		const g = graph();
		const s = g.state(1);
		const c = g.initNode(bufferCount<number>(2), [s]);
		const r = record(c);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(2);
					s.set(3);
					s.set(4);
					s.set(5);
				}),
			),
		).toEqual([pending(["DATA", [1, 2]]), pending(["DATA", [3, 4]])]);
	});

	it("the source's COMPLETE goes in the array of a nonempty tail, after that run's batches (OT-43)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const c = g.initNode(bufferCount<number>(2), [s]);
		const r = record(c);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(4);
					s.set(5);
					s.set(6);
					s.complete();
				}),
			),
		).toEqual([pending(["DATA", [4, 5]]), pending(["DATA", [6]], ["COMPLETE"])]);
	});

	it("n is a positive integer, refused otherwise when the operator is built", () => {
		expect(() => bufferCount(0)).toThrow(RangeError);
		expect(() => bufferCount(1.5)).toThrow(RangeError);
	});

	it("its recipe saves n and restores the collected payloads (OT-45)", () => {
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const c = g.initNode(bufferCount<number>(3), [s], { name: "c" });
		record(c);
		s.set(1);
		s.set(2);
		expect(
			JSON.parse(JSON.stringify(g.checkpoint())).nodes.find((n: { id: string }) => n.id === "c")
				.recipe,
		).toEqual({
			ref: "bufferCount",
			config: { n: 3 },
		});
		const g2 = restored(g);
		const r = record(g2.find("c") as Node<unknown>);
		expect(during(r.arrays, () => stateIn<number>(g2, "s").set(3))).toEqual([
			pending(["DATA", [1, 2, 3]]),
		]);
	});
});
