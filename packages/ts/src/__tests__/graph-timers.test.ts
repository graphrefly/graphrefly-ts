/**
 * graphrefly-ts:GRAPH-TIMERS-TS, graphrefly-ts:D197: the graph gives the timers. A graph built with
 * `graph({ timers })` runs every timer its nodes start on them (the time operators, retry and
 * repeat, restartable, the timer sources and fromCron's poll); none takes a timers option, a
 * restore gives its timers to the graph it builds and to each mounted graph, and a mounted graph
 * runs on its own graph's timers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	auditTime,
	bufferTime,
	debounce,
	defaultRestoreRegistry,
	define,
	delay,
	fromCron,
	type Graph,
	graph,
	interval,
	map,
	type Node,
	type Operator,
	repeat,
	restartable,
	restartRecipes,
	restoreGraph,
	retry,
	type StateNode,
	type Timers,
	throttle,
	timeout,
	timeRecipes,
	timer,
	topology,
} from "../index.js";
import { type ManualClock, manualClock } from "./helpers/manual-clock.js";

const none = <T>() => undefined as unknown as T;

/** Every message a node sends, flattened, as [type, payload?]. */
function record(n: Node<unknown>) {
	const msgs: unknown[][] = [];
	const stop = n.subscribe((wave) => {
		for (const m of wave as unknown as unknown[][]) msgs.push(m);
	});
	return {
		data: () => msgs.filter((m) => m[0] === "DATA").map((m) => m[1]),
		types: () => msgs.map((m) => m[0]),
		stop,
	};
}

type TimeOp = (ms: number) => Operator<unknown, unknown>;
const OPS: ReadonlyArray<readonly [string, TimeOp]> = [
	["debounce", debounce],
	["throttle", throttle],
	["auditTime", auditTime],
	["delay", delay],
	["bufferTime", bufferTime as unknown as TimeOp],
	["timeout", timeout],
];

/** A failing-on-3 inner for retry: doubles, and ends with an ERROR on 3. */
const failOn3 = () =>
	map((v: number) => {
		if (v === 3) throw new Error("three");
		return v * 2;
	});

const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

afterEach(() => {
	vi.useRealTimers();
});

describe("the graph gives the timers (graphrefly-ts:D197 (1))", () => {
	it("each time operator built in a graph runs on the graph's timers, and starts no host timer", () => {
		vi.useFakeTimers();
		for (const [name, op] of OPS) {
			const clock = manualClock();
			const g = graph({ timers: clock.timers });
			const s = g.state<number>(none<number>(), { name: "s" });
			const x = g.initNode(op(100), [s], { name: "x" });
			const r = record(x);
			s.set(1);
			expect(vi.getTimerCount(), name).toBe(0);
			expect(clock.running, name).toBeGreaterThan(0);
			r.stop();
			expect(clock.running, `${name}: its cleanup clears the graph's timers`).toBe(0);
		}
	});

	it("debounce sends once the graph's clock has passed its interval", () => {
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const s = g.state<number>(none<number>());
		const r = record(g.initNode(debounce<number>(100), [s]));
		s.set(1);
		clock.advance(99);
		expect(r.data()).toEqual([]);
		clock.advance(1);
		expect(r.data()).toEqual([1]);
	});

	it("the timer sources tick on the graph's timers", () => {
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const once = record(g.initNode(timer(50), []));
		const every = record(g.initNode(interval(10), []));
		const periodic = record(g.initNode(timer(5, { period: 20 }), []));
		expect(vi.getTimerCount()).toBe(0);
		clock.advance(50);
		expect(once.data()).toEqual([0]);
		expect(once.types().at(-1)).toBe("COMPLETE");
		expect(every.data()).toEqual([0, 1, 2, 3, 4]);
		expect(periodic.data()).toEqual([0, 1, 2]);
		every.stop();
		periodic.stop();
		expect(clock.running).toBe(0);
	});

	it("fromCron polls on the graph's timers, each poll arming the next", () => {
		vi.useFakeTimers();
		let sets = 0;
		const clock = manualClock();
		const counted: Timers = {
			set: (fn, ms) => {
				sets += 1;
				return clock.timers.set(fn, ms);
			},
			clear: (handle) => clock.timers.clear(handle),
		};
		const g = graph({ timers: counted });
		const r = record(g.initNode(fromCron("* * * * *", { tickMs: 1000 }), []));
		expect(vi.getTimerCount()).toBe(0);
		expect([clock.running, sets]).toEqual([1, 1]);
		clock.advance(3000);
		expect([clock.running, sets]).toEqual([1, 4]);
		r.stop();
		expect(clock.running).toBe(0);
	});

	it("a timer source refuses a period that is not a positive finite number", () => {
		for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(() => timer(10, { period: bad }), `period ${bad}`).toThrow(RangeError);
			expect(() => interval(bad), `interval ${bad}`).toThrow(RangeError);
		}
		expect(() => timer(0)).not.toThrow();
		expect(() => interval(1)).not.toThrow();
	});

	it("a timer source clears its timer whatever handle the graph's timers give, undefined included", () => {
		const armed = new Set<() => void>();
		const cleared: unknown[] = [];
		const undefinedHandles: Timers = {
			set: (fn) => {
				armed.add(fn);
				return undefined;
			},
			clear: (handle) => cleared.push(handle),
		};
		const g = graph({ timers: undefinedHandles });
		const r = record(g.initNode(interval(10), []));
		r.stop();
		expect(cleared).toEqual([undefined]);
		const c = record(g.initNode(fromCron("* * * * *", { tickMs: 1000 }), []));
		c.stop();
		expect(cleared).toEqual([undefined, undefined]);
	});

	it("retry waits its delay on the graph's timers", () => {
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const s = g.state<number>(none<number>());
		const x = retry(g, { of: failOn3(), deps: [s], maxAttempts: 2, initialMs: 100 });
		const r = record(x.node);
		s.set(3);
		s.set(4);
		clock.advance(99);
		expect(r.data()).toEqual([]);
		clock.advance(1);
		expect(r.data()).toEqual([8]);
	});

	it("repeat's retry and restartable's retry wait on the graph's timers", () => {
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const s = g.state<number>(none<number>());
		const rep = repeat(g, {
			of: failOn3(),
			deps: [s],
			rounds: 2,
			retry: { maxAttempts: 2, initialMs: 100 },
		});
		const owner = restartable(g, {
			deps: [s],
			fn: (ctx) => {
				const v = ctx.deps[0]?.waves.flat().at(-1) as number | undefined;
				if (v === 3) ctx.down([["ERROR", "three"]]);
				else if (v !== undefined) ctx.down([["DATA", v]]);
			},
			retry: { maxAttempts: 2, initialMs: 100 },
		});
		const a = record(rep.node);
		const b = record(owner.node);
		s.set(3);
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(2);
		a.stop();
		b.stop();
	});

	it("a graph without timers runs on the host's", () => {
		vi.useFakeTimers();
		const g = graph();
		const s = g.state<number>(none<number>());
		const r = record(g.initNode(debounce<number>(100), [s]));
		s.set(1);
		expect(vi.getTimerCount()).toBe(1);
		vi.advanceTimersByTime(100);
		expect(r.data()).toEqual([1]);
	});

	it("refuses timers that are not { set, clear }", () => {
		for (const bad of [{}, { set: () => 1 }, { clear: () => {} }, null, 5])
			expect(() => graph({ timers: bad as never }), String(bad)).toThrow(TypeError);
	});

	it("takes no timers option on an operator, an owner or a recipe registry", () => {
		const clock = manualClock();
		const g = graph();
		const s = g.state<number>(0);
		// @ts-expect-error the time operators take no options (graphrefly-ts:D197 (1))
		debounce(100, { timers: clock.timers });
		// @ts-expect-error retry takes no timers
		retry(g, { of: failOn3(), deps: [s], timers: clock.timers, name: "r1" });
		// @ts-expect-error restartable takes no timers
		restartable(g, { deps: [s], fn: () => {}, timers: clock.timers, name: "r2" });
		// @ts-expect-error timeRecipes takes no timers (graphrefly-ts:D197 (2))
		timeRecipes(clock.timers);
		// @ts-expect-error restartRecipes takes no timers
		restartRecipes(clock.timers);
		expect([timeRecipes.length, restartRecipes.length]).toEqual([0, 0]);
	});

	it("a child on its own timers, mounted under a parent on the host's, runs on its own before and after the mount", () => {
		vi.useFakeTimers();
		const clock = manualClock();
		const parent = graph();
		const child = graph({ timers: clock.timers });
		const t = child.state<number>(none<number>(), { name: "t" });
		const r = record(child.initNode(debounce<number>(50), [t], { name: "y" }));
		t.set(1);
		expect([vi.getTimerCount(), clock.running]).toEqual([0, 1]);
		clock.advance(50);
		topology.mount(parent, child, "m");
		// A timed node built and activated after the mount, and the one built before, re-activated:
		// each binds its timers anew, and both are the child's.
		const late = record(child.initNode(delay<number>(20), [t], { name: "z" }));
		r.stop();
		const again = record(child.find("y") as Node<unknown>);
		t.set(2);
		// z delays the 1 it found and the 2; y waits on the 2.
		expect([vi.getTimerCount(), clock.running]).toEqual([0, 3]);
		clock.advance(50);
		expect(late.data()).toEqual([1, 2]);
		expect(again.data()).toEqual([2]);
	});
});

describe("a restore gives its timers (graphrefly-ts:D197 (2), (3))", () => {
	/** A graph with a debounce at `x`, and a mounted graph `m` with a debounce at its `y`. */
	function built(parent: ManualClock, child: ManualClock) {
		const g = graph({ name: "p", timers: parent.timers });
		const s = g.state<number>(none<number>(), { name: "s" });
		g.initNode(debounce<number>(100), [s], { name: "x" });
		const m = graph({ name: "m", timers: child.timers });
		const t = m.state<number>(none<number>(), { name: "t" });
		m.initNode(debounce<number>(50), [t], { name: "y" });
		topology.mount(g, m, "m");
		return { g, s, m, t };
	}

	it("a mounted graph runs on its own graph's timers, not its parent's", () => {
		const parent = manualClock();
		const child = manualClock();
		const { m, t } = built(parent, child);
		const r = record(m.find("y") as Node<unknown>);
		t.set(1);
		expect(child.running).toBe(1);
		expect(parent.running).toBe(0);
		child.advance(50);
		expect(r.data()).toEqual([1]);
	});

	it("restoreGraph gives its timers to the graph it builds and to each mounted graph", () => {
		const parent = manualClock();
		const child = manualClock();
		const { g } = built(parent, child);
		const saved = JSON.parse(JSON.stringify(g.checkpoint()));
		vi.useFakeTimers();
		const clock = manualClock();
		const r = restoreGraph(saved, { registry: defaultRestoreRegistry, timers: clock.timers });
		const x = record(r.find("x") as Node<unknown>);
		const y = record(r.find("m::y") as Node<unknown>);
		stateIn<number>(r, "s").set(1);
		stateIn<number>(r, "m::t").set(2);
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(2);
		clock.advance(100);
		expect(x.data()).toEqual([1]);
		expect(y.data()).toEqual([2]);
	});

	it("a restored timer source and a restored restart owner run on the restore's timers", () => {
		vi.useFakeTimers();
		const registry = { ...defaultRestoreRegistry };
		const failOn3Fn = define(
			"test.timers.failOn3",
			(v: number) => {
				if (v === 3) throw new Error("three");
				return v * 2;
			},
			{ registry },
		);
		const before = manualClock();
		const g = graph({ timers: before.timers });
		const tick = g.initNode(interval(10), [], { name: "tick" });
		const s = g.state<number>(none<number>(), { name: "s" });
		retry(g, {
			of: map(failOn3Fn),
			deps: [s],
			maxAttempts: 2,
			initialMs: 100,
			name: "x",
		});
		const k = record(tick);
		before.advance(20);
		expect(k.data()).toEqual([0, 1]);
		const saved = JSON.parse(JSON.stringify(g.checkpoint()));
		k.stop();
		before.drop();
		const clock = manualClock();
		const r = restoreGraph(saved, { registry, timers: clock.timers });
		const k2 = record(r.find("tick") as Node<unknown>);
		const x = record(r.find("x") as Node<unknown>);
		stateIn<number>(r, "s").set(3);
		stateIn<number>(r, "s").set(4);
		expect(vi.getTimerCount()).toBe(0);
		clock.advance(100);
		// The restored source holds its last tick, 1, and counts on from 2 on the restore's clock.
		expect(k2.data().slice(0, 3)).toEqual([1, 2, 3]);
		expect(x.data()).toEqual([8]);
	});

	it("restoreGraph refuses timers that are not { set, clear }", () => {
		const saved = JSON.parse(JSON.stringify(graph().checkpoint()));
		expect(() =>
			restoreGraph(saved, { registry: defaultRestoreRegistry, timers: {} as never }),
		).toThrow(TypeError);
	});
});

// Codex's second re-review of 2026-12-09, the F5 remainder: restartable's retry timer, once it has
// fired, gives its handle back to the host; the owner does not clear it (graphrefly-ts:D223).
describe("restartable leaves a fired retry handle alone", () => {
	it("clears no handle whose timer has fired", () => {
		const clock = manualClock({ reuse: true });
		const fired = new Set<unknown>();
		const clearedAfterFiring: unknown[] = [];
		const spied: Timers = {
			set(fn, ms) {
				const handle: unknown = clock.timers.set(() => {
					fired.add(handle);
					fn();
				}, ms);
				fired.delete(handle);
				return handle;
			},
			clear(handle) {
				if (fired.has(handle)) clearedAfterFiring.push(handle);
				clock.timers.clear(handle);
			},
		};
		const g = graph({ timers: spied });
		const s = g.state<number>(none<number>());
		const owner = restartable(g, {
			deps: [s],
			fn: (ctx) => {
				const v = ctx.deps[0]?.waves.flat().at(-1) as number | undefined;
				if (v === 3) ctx.down([["ERROR", "three"]]);
				else if (v !== undefined) ctx.down([["DATA", v]]);
			},
			retry: { maxAttempts: 3, initialMs: 100 },
		});
		const b = record(owner.node);
		s.set(3);
		expect(clock.running).toBe(1);
		clock.advance(1_000);
		expect(fired.size).toBeGreaterThan(0);
		expect(clearedAfterFiring).toEqual([]);
		b.stop();
		expect(clearedAfterFiring).toEqual([]);
	});
});
