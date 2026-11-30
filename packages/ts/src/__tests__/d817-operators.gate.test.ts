/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * gate family.
 *
 * TS harness for the active root contracts O-valve@1 and O-pause@1, read with O-common@2
 * (~/src/graphrefly/operators/contracts.jsonl at the pinned root commit). The cases are written
 * from the contract sentences; the canonical traces they echo are named, and the trace report
 * (traces:report) is the package's result against those traces. DS-20 dropped settle.
 */
import { describe, expect, it } from "vitest";
import * as root from "../index.js";
import {
	defaultRestoreRegistry,
	type Graph,
	graph,
	type Message,
	type Node,
	pause,
	restoreGraph,
	type StateNode,
	valve,
} from "../index.js";
import * as operators from "../operators/index.js";
import type { Wave } from "../protocol/messages.js";

/** A state with no value yet (operators/README.md `state: []`). */
const none = <T>() => undefined as unknown as T;
const pending = (...msgs: Message[]): Wave => [["PENDING"], ...msgs];
const start = (...msgs: Message[]): Wave => [["START"], ...msgs];
const quiet = pending(["RESOLVED"]);

function record(n: Node<unknown>) {
	const arrays: Wave[] = [];
	const stop = n.subscribe((w) => arrays.push(w));
	return { arrays, stop };
}
function during(arrays: readonly Wave[], body: () => void): Wave[] {
	const from = arrays.length;
	body();
	return arrays.slice(from);
}
function restored(g: Graph): Graph {
	return restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), {
		registry: defaultRestoreRegistry,
	});
}
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

describe("valve (O-valve@1)", () => {
	it("starts closed, opens only on an explicit true, and reopening replays nothing (OT-141)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const c = g.state<unknown>(none<unknown>());
		const v = g.initNode(valve<number>(), [s, c]);
		const k = record(v);
		expect(k.arrays).toEqual([start()]);
		expect(during(k.arrays, () => s.set(1))).toEqual([quiet]);
		expect(during(k.arrays, () => c.set(1))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(2))).toEqual([quiet]);
		expect(during(k.arrays, () => c.set(true))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(3))).toEqual([pending(["DATA", 3])]);
		expect(during(k.arrays, () => c.set(false))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(4))).toEqual([quiet]);
		expect(during(k.arrays, () => c.set(true))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(5))).toEqual([pending(["DATA", 5])]);
		expect(record(v).arrays).toEqual([start(["DATA", 5])]);
	});

	it("the control's value after the wave decides for that wave's source DATA (OT-143)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const c = g.state<boolean>(none<boolean>());
		const v = g.initNode(valve<number>(), [s, c]);
		const k = record(v);
		const wave = (body: () => void) => during(k.arrays, () => g.batch(body));
		expect(
			wave(() => {
				c.set(true);
				s.set(1);
			}),
		).toEqual([pending(["DATA", 1])]);
		expect(
			wave(() => {
				s.set(2);
				c.set(false);
			}),
		).toEqual([quiet]);
		expect(
			wave(() => {
				s.set(3);
				c.set(true);
			}),
		).toEqual([pending(["DATA", 3])]);
		expect(
			wave(() => {
				c.set(true);
				c.set(false);
				s.set(5);
			}),
		).toEqual([quiet]);
	});

	it("the source's COMPLETE ends it, open or closed; the control's alone does not, and it keeps its last value (OT-144, OT-145)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const yes = g.state(true);
		const no = g.state(false);
		const open = record(g.initNode(valve<number>(), [s, yes]));
		const closed = record(g.initNode(valve<number>(), [t, no]));
		g.batch(() => {
			s.set(1);
			s.complete();
		});
		expect(open.arrays.slice(1)).toEqual([pending(["DATA", 1]), pending(["COMPLETE"])]);
		g.batch(() => {
			t.set(1);
			t.complete();
		});
		expect(closed.arrays.slice(1)).toEqual([pending(["COMPLETE"])]);

		const u = g.state<number>(none<number>());
		const c = g.state(true);
		const kept = record(g.initNode(valve<number>(), [u, c]));
		expect(during(kept.arrays, () => c.complete())).toEqual([quiet]);
		expect(during(kept.arrays, () => u.set(7))).toEqual([pending(["DATA", 7])]);
	});

	it("a source INVALIDATE retracts, also while closed; a control INVALIDATE retracts nothing and closes it (OT-146, OT-147)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const c = g.state(true);
		const v = g.initNode(valve<number>(), [s, c]);
		const k = record(v);
		s.set(1);
		expect(during(k.arrays, () => c.invalidate())).toEqual([quiet]);
		expect(record(v).arrays).toEqual([start(["DATA", 1])]);
		expect(during(k.arrays, () => s.set(2))).toEqual([quiet]);
		expect(during(k.arrays, () => c.set(true))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(3))).toEqual([pending(["DATA", 3])]);
		expect(during(k.arrays, () => c.set(false))).toEqual([quiet]);
		expect(during(k.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
	});

	it("in the wave of an ERROR a control INVALIDATE retracts nothing either (OT-154)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const c = g.state(true);
		const v = g.initNode(valve<number>(), [s, c]);
		const k = record(v);
		s.set(1);
		const sent = during(k.arrays, () =>
			g.batch(() => {
				c.invalidate();
				s.error("bad");
			}),
		);
		expect(sent).toEqual([pending(["ERROR", "bad"])]);
		expect(record(v).arrays).toEqual([start(["DATA", 1], ["ERROR", "bad"])]);
	});

	it("a restored valve whose control opened meanwhile sends nothing of what its source holds (OT-167)", () => {
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const c = g.state(true, { name: "c" });
		const v = g.initNode(valve<number>(), [s, c], { name: "v" });
		expect(g.definition(v).recipe).toEqual({ ref: "valve" });
		const k = record(v);
		s.set(1);
		c.set(false);
		s.set(2);
		const r = restored(g);
		k.stop();
		stateIn<boolean>(r, "c").set(true);
		const k2 = record(r.find("v") as Node<unknown>);
		expect(k2.arrays).toEqual([start(["DATA", 1])]);
		expect(during(k2.arrays, () => stateIn<number>(r, "s").set(3))).toEqual([pending(["DATA", 3])]);
	});

	it("its two inputs are distinct nodes, refused when it is built (O-common@2)", () => {
		const g = graph();
		const s = g.state(true);
		expect(() => g.initNode(valve<boolean>(), [s, s])).toThrow(/distinct/);
	});

	it("takes no abortInFlight and there is no settle (O-valve@1, DS-20)", () => {
		expect("settle" in root).toBe(false);
		expect("settle" in operators).toBe(false);
		expect(valve.length).toBe(0);
	});
});

describe("pause (O-pause@1)", () => {
	it("holds the arrays that arrive while a lock is held and sends them, each as it arrived, at the release (OT-155)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const l = g.state<readonly string[]>([]);
		const p = g.initNode(pause<number>(), [s, l]);
		const k = record(p);
		expect(during(k.arrays, () => s.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(k.arrays, () => l.set(["A"]))).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(2))).toEqual([quiet]);
		expect(
			during(k.arrays, () =>
				g.batch(() => {
					s.set(3);
					s.set(4);
				}),
			),
		).toEqual([quiet]);
		expect(during(k.arrays, () => l.set(["A", "B"]))).toEqual([quiet]);
		expect(during(k.arrays, () => l.set(["B"]))).toEqual([quiet]);
		expect(during(k.arrays, () => l.set([]))).toEqual([
			pending(["DATA", 2]),
			pending(["DATA", 3], ["DATA", 4]),
		]);
		expect(during(k.arrays, () => s.set(5))).toEqual([pending(["DATA", 5])]);
	});

	it("a source INVALIDATE retracts while paused and discards what was held (OT-156)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const l = g.state<readonly string[]>([]);
		const k = record(g.initNode(pause<number>(), [s, l]));
		s.set(1);
		l.set(["A"]);
		s.set(2);
		expect(during(k.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		s.set(3);
		expect(during(k.arrays, () => l.set([]))).toEqual([pending(["DATA", 3])]);
	});

	it("an INVALIDATE of the lock state releases every held array and retracts nothing (OT-157)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const l = g.state<readonly string[]>(["A"]);
		const p = g.initNode(pause<number>(), [s, l]);
		const k = record(p);
		s.set(1);
		s.set(2);
		expect(during(k.arrays, () => l.invalidate())).toEqual([
			pending(["DATA", 1]),
			pending(["DATA", 2]),
		]);
		l.set(["A"]);
		expect(during(k.arrays, () => l.invalidate())).toEqual([quiet]);
		expect(record(p).arrays).toEqual([start(["DATA", 2])]);
	});

	it("the source's terminal passes at once: unpaused after its DATA, paused alone (OT-159)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const t = g.state<number>(none<number>());
		const free = g.state<readonly string[]>([]);
		const held = g.state<readonly string[]>(["A"]);
		const a = record(g.initNode(pause<number>(), [s, free]));
		const b = record(g.initNode(pause<number>(), [t, held]));
		g.batch(() => {
			s.set(1);
			s.complete();
		});
		expect(a.arrays.slice(1)).toEqual([pending(["DATA", 1], ["COMPLETE"])]);
		t.set(1);
		expect(
			during(b.arrays, () =>
				g.batch(() => {
					t.set(2);
					t.complete();
				}),
			),
		).toEqual([pending(["COMPLETE"])]);
	});

	it("the lock state's COMPLETE alone does not end it; its ERROR does (OT-160, OT-161)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const l = g.state<readonly string[]>(["A"]);
		const k = record(g.initNode(pause<number>(), [s, l]));
		s.set(1);
		expect(during(k.arrays, () => l.complete())).toEqual([quiet]);
		expect(during(k.arrays, () => s.set(2))).toEqual([quiet]);

		const t = g.state<number>(none<number>());
		const m = g.state<readonly string[]>(["A"]);
		const k2 = record(g.initNode(pause<number>(), [t, m]));
		t.set(1);
		expect(during(k2.arrays, () => m.error("bad locks"))).toEqual([
			pending(["ERROR", "bad locks"]),
		]);
	});

	it("is captured with its recipe, and a restored one whose source was invalidated meanwhile keeps its output (OT-188)", () => {
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const l = g.state<readonly string[]>([], { name: "l" });
		const p = g.initNode(pause<number>(), [s, l], { name: "p" });
		const k = record(p);
		s.set(1);
		expect(g.definition(p).recipe).toEqual({ ref: "pause" });
		const r = restored(g);
		k.stop();
		stateIn<number>(r, "s").invalidate();
		const k2 = record(r.find("p") as Node<unknown>);
		expect(k2.arrays).toEqual([start(["DATA", 1])]);
		expect(during(k2.arrays, () => stateIn<number>(r, "s").set(2))).toEqual([pending(["DATA", 2])]);
	});

	it("its two inputs are distinct nodes, refused when it is built (O-common@2)", () => {
		const g = graph();
		const s = g.state<readonly string[]>([]);
		expect(() => g.initNode(pause<readonly string[]>(), [s, s])).toThrow(/distinct/);
	});
});
