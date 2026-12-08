/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * common reading of the operator contracts and the state, transform, accumulate, compare and
 * select families.
 *
 * TS harness for the active root contracts O-common@2, O-derived@2, O-map@1, O-filter@1, O-tap@1,
 * O-scan@1, O-reduce@1, O-distinctUntilChanged@1, O-pairwise@1, O-take@1, O-skip@1,
 * O-takeWhile@1, O-first@1 and O-last@1 (~/src/graphrefly/operators/contracts.jsonl at the pinned
 * root commit). The cases are written from the contract sentences; the canonical traces they echo
 * are named, and the trace report (traces:report) is the package's result against those traces.
 */
import { describe, expect, it } from "vitest";
import type { Ctx } from "../ctx/types.js";
import {
	defaultRestoreRegistry,
	define,
	distinctUntilChanged,
	filter,
	first,
	type Graph,
	graph,
	last,
	type Message,
	map,
	merge,
	type Node,
	pairwise,
	reduce,
	restoreGraph,
	restoreRegistry,
	scan,
	skip,
	take,
	takeWhile,
	tap,
} from "../index.js";
import type { Wave } from "../protocol/messages.js";

/** A state with no value yet (operators/README.md `state: []`). */
const none = <T>() => undefined as unknown as T;
const pending = (...msgs: Message[]): Wave => [["PENDING"], ...msgs];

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
function arrays(g: Graph, initial?: readonly unknown[]) {
	const s = g.state<readonly unknown[]>(initial ?? none<readonly unknown[]>());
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

describe("O-common@2", () => {
	it("an operator's inputs are distinct nodes: one given twice is refused when the operator is built", () => {
		const g = graph();
		const s = g.state(1);
		expect(() => g.initNode(merge<number>(), [s, s])).toThrow(/distinct/);
	});

	it("a callback's result that must be sent as DATA and is not a value is the operator's ERROR (R-messages; OT-105)", () => {
		const g = graph();
		const s = g.state(1);
		const d = g.derived([s], (v: number) => (v === 2 ? undefined : v * 10));
		const m = g.initNode(
			map((v: number) => (v === 2 ? undefined : v)),
			[s],
		);
		const rd = record(d);
		const rm = record(m);
		s.set(2);
		expect(rd.arrays.at(-1)?.[1]?.[0]).toBe("ERROR");
		expect(rm.arrays.at(-1)?.[1]?.[0]).toBe("ERROR");
	});

	it("an input's ERROR ends the operator without processing that wave's DATA or calling a callback for it (OT-121)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const calls: number[] = [];
		const m = g.initNode(
			map((v: number) => {
				calls.push(v);
				return v;
			}),
			[s],
		);
		const r = record(m);
		g.batch(() => {
			s.set(2);
			s.error("boom");
		});
		expect(calls).toEqual([]);
		expect(r.arrays.at(-1)).toEqual(pending(["ERROR", "boom"]));
	});
});

describe("O-derived@2 (graphrefly:D835)", () => {
	it("takes at least one dependency: one given none is refused when it is built, and nothing is registered", () => {
		const g = graph();
		expect(() => g.derived([], () => 7, { name: "d" })).toThrow("derived: at least one dependency");
		expect(g.find("d")).toBeUndefined();
		expect(g.describe()).toEqual([]);
	});
});

describe("O-scan@1 and O-reduce@1", () => {
	it("a reducer's result that is not a value ends scan and reduce with ERROR in that wave (OT-62)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const f = (acc: number, v: number) => (v === 2 ? (undefined as unknown as number) : acc + v);
		const sc = g.initNode(scan(f, 0), [s]);
		const rd = g.initNode(reduce(f, 0), [s]);
		const a = record(sc);
		const b = record(rd);
		s.set(1);
		expect(a.arrays.at(-1)).toEqual(pending(["DATA", 1]));
		s.set(2);
		expect(a.arrays.at(-1)?.[1]?.[0]).toBe("ERROR");
		expect(b.arrays.at(-1)?.[1]?.[0]).toBe("ERROR");
	});

	it("the seed is required: there is no form without one", () => {
		expect(() => scan((a: number, v: number) => a + v, undefined as unknown as number)).toThrow(
			/seed/,
		);
		expect(() => reduce((a: number, v: number) => a + v, undefined as unknown as number)).toThrow(
			/seed/,
		);
	});

	it("given a definition, scan carries a recipe with its seed and restores (O-common, R-checkpoint)", () => {
		const g = graph();
		const s = g.state(1, { name: "s" });
		const sc = g.initNode(
			scan(
				define("add", (acc: number, v: number) => acc + v),
				10,
			),
			[s],
			{ name: "sc" },
		);
		record(sc);
		s.set(2);
		expect(sc.cache).toBe(13);
		const registry = restoreRegistry(
			[define("add", (acc: number, v: number) => acc + v)],
			defaultRestoreRegistry,
		);
		const restored = restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), { registry });
		const rs = restored.find("sc") as Node<number>;
		record(rs);
		(restored.find("s") as unknown as { set(v: number): void }).set(5);
		expect(rs.cache).toBe(18);
	});
});

describe("O-distinctUntilChanged@1 and O-pairwise@1", () => {
	it("a source INVALIDATE clears what is compared against: the next DATA passes even when equal (OT-5)", () => {
		const g = graph();
		const s = g.state<string>(none<string>());
		const d = g.initNode(distinctUntilChanged<string>(), [s]);
		const r = record(d);
		s.set("A");
		s.invalidate();
		expect(during(r.arrays, () => s.set("A"))).toEqual([pending(["DATA", "A"])]);
	});

	it("also when the DATA follows the INVALIDATE in the same wave (OT-64)", () => {
		const g = graph();
		const src = arrays(g);
		const d = g.initNode(distinctUntilChanged<number>(), [src.node]);
		const r = record(d);
		src.s.set([[6]]);
		expect(during(r.arrays, () => src.s.set(["INVALIDATE", [6]]))).toEqual([
			pending(["INVALIDATE"]),
			pending(["DATA", 6]),
		]);
	});

	it("distinctUntilChanged feeding pairwise across an INVALIDATE pairs the repeated value (OT-85)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const d = g.initNode(distinctUntilChanged<number>(), [s]);
		const pw = g.initNode(pairwise<number>(), [d]);
		const r = record(pw);
		s.set(8);
		s.invalidate();
		expect(during(r.arrays, () => s.set(8))).toEqual([pending(["DATA", [8, 8]])]);
	});
});

describe("O-take@1, O-takeWhile@1, O-first@1: the branch ends at a DATA before that wave's ERROR", () => {
	it("take(2) over [1, 2] then ERROR sends [1, 2, COMPLETE] and not the ERROR (OT-69)", () => {
		const g = graph();
		const src = arrays(g);
		const t = g.initNode(take<number>(2), [src.node]);
		const r = record(t);
		expect(during(r.arrays, () => src.s.set([[1, 2], { error: "boom" }]))).toEqual([
			pending(["DATA", 1], ["DATA", 2], ["COMPLETE"]),
		]);
	});

	it("takeWhile(v < 3) over [1, 5] then ERROR sends [1, COMPLETE] and calls p for that DATA (OT-71, OT-121)", () => {
		const g = graph();
		const src = arrays(g);
		const seen: number[] = [];
		const w = g.initNode(
			takeWhile((v: number) => {
				seen.push(v);
				return v < 3;
			}),
			[src.node],
		);
		const r = record(w);
		expect(during(r.arrays, () => src.s.set([[1, 5], { error: "boom" }]))).toEqual([
			pending(["DATA", 1], ["COMPLETE"]),
		]);
		expect(seen).toEqual([1, 5]);
	});

	it("first over [1] then ERROR sends [1, COMPLETE] (OT-72)", () => {
		const g = graph();
		const src = arrays(g);
		const f = g.initNode(first<number>(), [src.node]);
		const r = record(f);
		expect(during(r.arrays, () => src.s.set([[1], { error: "boom" }]))).toEqual([
			pending(["DATA", 1], ["COMPLETE"]),
		]);
	});

	it("an ERROR in a wave that does not end the branch ends it without that wave's DATA", () => {
		const g = graph();
		const src = arrays(g);
		const t = g.initNode(take<number>(5), [src.node]);
		const r = record(t);
		expect(during(r.arrays, () => src.s.set([[1, 2], { error: "boom" }]))).toEqual([
			pending(["ERROR", "boom"]),
		]);
	});

	it("n is a nonnegative integer, refused otherwise when the operator is built", () => {
		expect(() => take(-1)).toThrow(RangeError);
		expect(() => take(1.5)).toThrow(RangeError);
		expect(() => skip(-1)).toThrow(RangeError);
	});
});

describe("O-last@1, O-filter@1, O-tap@1", () => {
	it("last sends the last matching DATA with COMPLETE in one array; an ERROR drops the candidate (OT-73)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const l = g.initNode(
			last((v: number) => v % 2 === 0),
			[s],
		);
		const r = record(l);
		s.set(2);
		s.set(3);
		expect(during(r.arrays, () => s.complete())).toEqual([pending(["DATA", 2], ["COMPLETE"])]);
		const s2 = g.state<number>(none<number>());
		const l2 = g.initNode(last<number>(), [s2]);
		const r2 = record(l2);
		s2.set(4);
		expect(during(r2.arrays, () => s2.error("boom"))).toEqual([pending(["ERROR", "boom"])]);
	});

	it("filter and tap keep each DATA in the array it came in", () => {
		const g = graph();
		const src = arrays(g);
		const f = g.initNode(
			filter((v: number) => v % 2 === 0),
			[src.node],
		);
		const seen: number[] = [];
		const t = g.initNode(
			tap((v: number) => void seen.push(v)),
			[src.node],
		);
		const rf = record(f);
		const rt = record(t);
		src.s.set([
			[1, 2, 4],
			[3, 6],
		]);
		expect(rf.arrays.slice(1)).toEqual([pending(["DATA", 2], ["DATA", 4]), pending(["DATA", 6])]);
		expect(rt.arrays.slice(1)).toEqual([
			pending(["DATA", 1], ["DATA", 2], ["DATA", 4]),
			pending(["DATA", 3], ["DATA", 6]),
		]);
		expect(seen).toEqual([1, 2, 4, 3, 6]);
	});
});
