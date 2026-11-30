/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * time family.
 *
 * TS harness for the active root contracts O-debounce@1, O-throttle@1, O-auditTime@1, O-delay@1,
 * O-bufferTime@1 and O-timeout@1, read with O-common@2 ("A timer's firing is a new wave";
 * ~/src/graphrefly/operators/contracts.jsonl at the pinned root commit) and graphrefly-ts:D194 (4)
 * (an operator is given timers { set, clear } and reads no time itself). The cases are written
 * from the contract sentences; the canonical traces they echo are named, and the trace report
 * (traces:report) is the package's result against those traces.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSnapshot } from "../graph/render.js";
import * as rootExports from "../index.js";
import {
	auditTime,
	bufferTime,
	debounce,
	defaultRestoreRegistry,
	define,
	delay,
	type Graph,
	graph,
	type Message,
	type Node,
	restoreGraph,
	restoreRegistry,
	type StateNode,
	scan,
	throttle,
	timeout,
	timeRecipes,
} from "../index.js";
import * as operatorExports from "../operators/index.js";
import type { Wave } from "../protocol/messages.js";
import { type ManualClock, manualClock } from "./helpers/manual-clock.js";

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
	const at = arrays.length;
	body();
	return arrays.slice(at);
}

type TimeOp = typeof debounce;
const OPS: ReadonlyArray<readonly [string, TimeOp]> = [
	["debounce", debounce],
	["throttle", throttle],
	["auditTime", auditTime],
	["delay", delay],
	["bufferTime", bufferTime as unknown as TimeOp],
	["timeout", timeout],
];

/** One source `s` and the operator `x` over it, on the clock's timers. */
function over<T>(clock: ManualClock, op: TimeOp, ms = 100, initial: T = none<T>()) {
	const g = graph();
	const s = g.state<T>(initial, { name: "s" });
	const x = g.initNode(op<T>(ms, { timers: clock.timers }), [s], { name: "x" });
	return { g, s, x };
}

/** Capture, drop the captured graph's timers (README: a restore leaves them behind), restore. */
function restored(g: Graph, clock: ManualClock, stops: readonly (() => void)[] = []): Graph {
	const checkpoint = JSON.parse(JSON.stringify(g.checkpoint()));
	for (const stop of stops) stop();
	clock.drop();
	return restoreGraph(checkpoint, {
		registry: { ...defaultRestoreRegistry, ...timeRecipes(clock.timers) },
	});
}
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

afterEach(() => {
	vi.useRealTimers();
});

describe("the time family's shape (O-common@2, graphrefly-ts:D194 (4))", () => {
	it("each is an operator built with g.initNode over one source, carrying its recipe { ms }", () => {
		const clock = manualClock();
		for (const [name, op] of OPS) {
			const { g, x } = over(clock, op);
			expect(g.definition(x).recipe).toEqual({ ref: name, config: { ms: 100 } });
			expect(renderSnapshot(g).nodes.find((n) => n.id === "x")?.factory).toBe(name);
		}
	});

	it("ms is a positive integer: any other is refused when the operator is built", () => {
		for (const [name, op] of OPS) {
			for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
				expect(() => op(bad), `${name}(${bad})`).toThrow(RangeError);
		}
	});

	it("and when its recipe is restored", () => {
		const recipes = timeRecipes();
		for (const [name] of OPS) {
			const entry = recipes[name] as { validateConfig(c: unknown): unknown };
			expect(() => entry.validateConfig({ ms: 0 })).toThrow();
			expect(() => entry.validateConfig({ ms: 2.5 })).toThrow();
			expect(() => entry.validateConfig(undefined)).toThrow();
			expect(entry.validateConfig({ ms: 5 })).toEqual({ ms: 5 });
		}
	});

	it("an operator given timers starts no host timer, and builds no helper node", () => {
		vi.useFakeTimers();
		const clock = manualClock();
		for (const [, op] of OPS) {
			const { g, s, x } = over<number>(clock, op);
			const r = record(x);
			s.set(1);
			s.set(2);
			expect(vi.getTimerCount()).toBe(0);
			// No inner, timer or interval node: the operator's timers are its setup's own.
			expect(g.describe().map((e) => e.id)).toEqual(["s", "x"]);
			r.stop();
		}
		expect(clock.running).toBe(0);
	});

	it("without timers an operator runs on the host's (hostTimers)", () => {
		vi.useFakeTimers();
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = g.initNode(debounce<number>(100), [s]);
		const r = record(x);
		s.set(1);
		expect(vi.getTimerCount()).toBe(1);
		vi.advanceTimersByTime(100);
		expect(r.arrays.at(-1)).toEqual(pending(["DATA", 1]));
	});

	it("its cleanup clears what is still running: a deactivated operator's timers never fire (R-lifetime)", () => {
		const clock = manualClock();
		for (const [, op] of OPS) {
			const { s, x } = over<number>(clock, op);
			const r = record(x);
			s.set(1);
			r.stop();
			expect(clock.running).toBe(0);
		}
	});

	it("a timer's firing is a wave of its own (O-common@2)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 1])]);
	});

	it("generic audit is gone (O-auditTime@1: there is no generic audit)", () => {
		expect("audit" in rootExports).toBe(false);
		expect("audit" in operatorExports).toBe(false);
	});
});

describe("O-debounce@1", () => {
	it("sends the latest value once a full interval has passed since the last one (OT-447)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce);
		const r = record(x);
		expect(during(r.arrays, () => s.set(1))).toEqual([quiet]);
		clock.advance(60);
		s.set(2);
		expect(during(r.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 2])]);
		expect(during(r.arrays, () => clock.advance(200))).toEqual([]);
	});

	it("the source's COMPLETE sends the pending candidate at once, in the terminal's array (OT-452, OT-454)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		clock.advance(40);
		expect(during(r.arrays, () => s.complete())).toEqual([pending(["DATA", 1], ["COMPLETE"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a source ERROR discards the candidate (OT-455)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		expect(during(r.arrays, () => s.error("bad"))).toEqual([pending(["ERROR", "bad"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a source INVALIDATE retracts the output and drops the candidate and its timer (OT-456)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		clock.advance(100);
		s.set(2);
		clock.advance(40);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("activated on an ended source, it ends at once with what the source holds (OT-526)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, debounce, 100, 1);
		s.complete();
		expect(record(x).arrays).toEqual([start(["DATA", 1], ["COMPLETE"])]);
	});

	it("a restored debounce that held a candidate waits a full interval again from its first activation (OT-459)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		clock.advance(60);
		const h = restored(g, clock, [r.stop]);
		clock.advance(100);
		const k = record(h.find("x") as Node<unknown>);
		expect(k.arrays).toEqual([start()]);
		expect(during(k.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(k.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 1])]);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a restored debounce whose source was invalidated while saved drops its candidate and keeps its output (OT-462)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, debounce);
		const r = record(x);
		s.set(1);
		clock.advance(100);
		s.set(2);
		clock.advance(60);
		const h = restored(g, clock, [r.stop]);
		stateIn<number>(h, "s").invalidate();
		const k = record(h.find("x") as Node<unknown>);
		expect(k.arrays).toEqual([start(["DATA", 1])]);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([]);
	});
});

describe("O-throttle@1", () => {
	it("sends a value and drops those of the interval; nothing trails (OT-464)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, throttle);
		const r = record(x);
		expect(during(r.arrays, () => s.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(r.arrays, () => s.set(2))).toEqual([quiet]);
		clock.advance(99);
		expect(during(r.arrays, () => s.set(3))).toEqual([quiet]);
		expect(during(r.arrays, () => clock.advance(101))).toEqual([]);
		expect(during(r.arrays, () => s.set(4))).toEqual([pending(["DATA", 4])]);
	});

	it("what the source holds at activation is sent and starts an interval (OT-466)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, throttle, 100, 0);
		const r = record(x);
		expect(r.arrays).toEqual([start(["DATA", 0])]);
		expect(during(r.arrays, () => s.set(1))).toEqual([quiet]);
		clock.advance(100);
		expect(during(r.arrays, () => s.set(2))).toEqual([pending(["DATA", 2])]);
	});

	it("a source INVALIDATE retracts the output and keeps the interval (OT-469)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, throttle);
		const r = record(x);
		s.set(1);
		clock.advance(40);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => s.set(2))).toEqual([quiet]);
		clock.advance(60);
		expect(during(r.arrays, () => s.set(4))).toEqual([pending(["DATA", 4])]);
	});

	it("a restored throttle keeps no interval and does not send its saved input again (OT-471)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, throttle);
		const r = record(x);
		s.set(1);
		clock.advance(10);
		const h = restored(g, clock, [r.stop]);
		const k = record(h.find("x") as Node<unknown>);
		expect(k.arrays).toEqual([start(["DATA", 1])]);
		expect(during(k.arrays, () => stateIn<number>(h, "s").set(2))).toEqual([pending(["DATA", 2])]);
		expect(during(k.arrays, () => stateIn<number>(h, "s").set(3))).toEqual([quiet]);
	});
});

describe("O-auditTime@1", () => {
	it("opens a fixed window at a value and sends the latest when it ends (OT-474)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, auditTime);
		const r = record(x);
		s.set(1);
		clock.advance(60);
		s.set(2);
		expect(during(r.arrays, () => clock.advance(39))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 2])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("the source's COMPLETE sends the pending candidate at once, in the terminal's array (OT-478)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, auditTime);
		const r = record(x);
		s.set(1);
		clock.advance(40);
		expect(during(r.arrays, () => s.complete())).toEqual([pending(["DATA", 1], ["COMPLETE"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a source INVALIDATE drops the candidate and keeps the window's end (OT-480)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, auditTime);
		const r = record(x);
		s.set(1);
		clock.advance(100);
		s.set(2);
		clock.advance(40);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => clock.advance(60))).toEqual([]);
		s.set(3);
		expect(during(r.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 3])]);
	});

	it("a restored auditTime that held a candidate opens a full window again (OT-483)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, auditTime);
		const r = record(x);
		s.set(1);
		clock.advance(60);
		s.set(2);
		const h = restored(g, clock, [r.stop]);
		clock.advance(100);
		const k = record(h.find("x") as Node<unknown>);
		expect(during(k.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(k.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 2])]);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([]);
	});
});

describe("O-delay@1", () => {
	it("sends the arrays of one wave as they came, each a wave of its own (OT-489)", () => {
		const clock = manualClock();
		const g = graph();
		const s = g.node<number>([], null);
		const x = g.initNode(delay<number>(100, { timers: clock.timers }), [s]);
		const r = record(x);
		g.batch(() => {
			s.set(1);
			s.set(2);
		});
		expect(during(r.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 1], ["DATA", 2])]);
	});

	it("an INVALIDATE is delayed beside DATA, in source order (OT-497)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, delay);
		const r = record(x);
		s.set(1);
		clock.advance(10);
		expect(during(r.arrays, () => s.invalidate())).toEqual([quiet]);
		clock.advance(10);
		s.set(2);
		expect(during(r.arrays, () => clock.advance(80))).toEqual([pending(["DATA", 1])]);
		expect(during(r.arrays, () => clock.advance(10))).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => clock.advance(10))).toEqual([pending(["DATA", 2])]);
	});

	it("its source's normal COMPLETE comes the given time later (OT-492)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, delay);
		const r = record(x);
		s.set(1);
		expect(during(r.arrays, () => s.complete())).toEqual([quiet]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([
			pending(["DATA", 1]),
			pending(["COMPLETE"]),
		]);
	});

	it("a source ERROR ends the delay at once and what is queued is not sent (OT-495)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, delay);
		const r = record(x);
		s.set(2);
		clock.advance(50);
		expect(during(r.arrays, () => s.error("bad"))).toEqual([pending(["ERROR", "bad"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a restored delay starts every queued item's timer again in full, and a saved source value is not queued again (OT-23)", () => {
		const clock = manualClock();
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const d = g.initNode(delay<number>(100, { timers: clock.timers }), [s], { name: "d" });
		const sum = define("sum", (acc: number, v: number) => acc + v);
		const a = g.initNode(scan(sum, 0), [d], { name: "a" });
		const r = record(a);
		s.set(10);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 10])]);
		s.set(2);
		const checkpoint = JSON.parse(JSON.stringify(g.checkpoint()));
		r.stop();
		clock.drop();
		const h = restoreGraph(checkpoint, {
			registry: restoreRegistry([sum], { ...defaultRestoreRegistry, ...timeRecipes(clock.timers) }),
		});
		const k = record(h.find("a") as Node<unknown>);
		expect(k.arrays).toEqual([start(["DATA", 10])]);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 12])]);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([]);
	});
});

describe("O-bufferTime@1", () => {
	it("sends each window's payloads as one DATA, and nothing for an empty window (OT-504)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, bufferTime as unknown as TimeOp);
		const r = record(x);
		s.set(1);
		s.set(2);
		expect(during(r.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["DATA", [1, 2]])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
		s.set(3);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([pending(["DATA", [3]])]);
	});

	it("the source's COMPLETE sends a nonempty tail with the terminal (OT-508)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, bufferTime as unknown as TimeOp);
		const r = record(x);
		s.set(1);
		clock.advance(40);
		expect(
			during(r.arrays, () =>
				g.batch(() => {
					s.set(2);
					s.complete();
				}),
			),
		).toEqual([pending(["DATA", [1, 2]], ["COMPLETE"])]);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([]);
	});

	it("a source INVALIDATE keeps the collected payloads and the window's end (OT-510)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, bufferTime as unknown as TimeOp);
		const r = record(x);
		s.set(1);
		expect(during(r.arrays, () => clock.advance(100))).toEqual([pending(["DATA", [1]])]);
		s.set(2);
		clock.advance(40);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		s.set(3);
		expect(during(r.arrays, () => clock.advance(59))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["DATA", [2, 3]])]);
	});

	it("a restored bufferTime keeps what it collected and starts its window again at activation (OT-512)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, bufferTime as unknown as TimeOp);
		const r = record(x);
		clock.advance(60);
		s.set(1);
		const h = restored(g, clock, [r.stop]);
		clock.advance(100);
		const k = record(h.find("x") as Node<unknown>);
		expect(during(k.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(k.arrays, () => clock.advance(1))).toEqual([pending(["DATA", [1]])]);
	});
});

describe("O-timeout@1", () => {
	it('ends with the ERROR "timeout" when its source stays silent from activation (OT-515)', () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, timeout);
		const r = record(x);
		expect(during(r.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["ERROR", "timeout"])]);
		expect(during(r.arrays, () => s.set(1))).toEqual([]);
	});

	it("each DATA starts the time again (OT-520)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, timeout);
		const r = record(x);
		clock.advance(99);
		expect(during(r.arrays, () => s.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(r.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["ERROR", "timeout"])]);
	});

	it("a source INVALIDATE retracts the output and keeps the running deadline (OT-521)", () => {
		const clock = manualClock();
		const { s, x } = over<number>(clock, timeout);
		const r = record(x);
		s.set(1);
		clock.advance(60);
		expect(during(r.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(during(r.arrays, () => clock.advance(39))).toEqual([]);
		expect(during(r.arrays, () => clock.advance(1))).toEqual([pending(["ERROR", "timeout"])]);
	});

	it("a restored timeout measures again from its first activation (OT-523)", () => {
		const clock = manualClock();
		const { g, s, x } = over<number>(clock, timeout);
		const r = record(x);
		s.set(1);
		clock.advance(60);
		const h = restored(g, clock, [r.stop]);
		clock.advance(100);
		const k = record(h.find("x") as Node<unknown>);
		expect(k.arrays).toEqual([start(["DATA", 1])]);
		expect(during(k.arrays, () => clock.advance(99))).toEqual([]);
		expect(during(k.arrays, () => clock.advance(1))).toEqual([pending(["ERROR", "timeout"])]);
	});
});
