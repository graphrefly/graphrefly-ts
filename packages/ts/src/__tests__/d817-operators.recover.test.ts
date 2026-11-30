/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * recover family.
 *
 * TS harness for the active root contracts O-catchError@1, O-retry@1 and O-repeat@1, read with
 * O-common@2 (~/src/graphrefly/operators/contracts.jsonl at the pinned root commit). The cases are
 * written from the contract sentences; the canonical traces they echo are named, and the trace
 * report (traces:report) is the package's result against those traces. DS-20 dropped rescue.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as root from "../index.js";
import {
	catchError,
	defaultRestoreRegistry,
	define,
	type Graph,
	graph,
	type Message,
	map,
	type Node,
	repeat,
	restartRecipes,
	restoreGraph,
	retry,
	type StateNode,
	take,
} from "../index.js";
import * as operators from "../operators/index.js";
import type { Wave } from "../protocol/messages.js";
import { manualClock } from "./helpers/manual-clock.js";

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
const stateIn = <T>(g: Graph, id: string) => g.find(id) as unknown as StateNode<T>;

/** map(double) that throws on 3, as the traces' `{ f: "double", throwsOn: 3 }`. */
const failOn3 = () =>
	map((v: number) => {
		if (v === 3) throw new Error("three");
		return v * 2;
	});

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("catchError (O-catchError@1)", () => {
	it("follows its source and, at its ERROR, calls the handler once and follows the replacement (OT-563)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const r = g.state<unknown>("r1");
		const calls: unknown[] = [];
		const x = g.initNode(
			catchError<unknown>((e) => {
				calls.push(e);
				return r;
			}),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		expect(during(k.arrays, () => s.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(k.arrays, () => s.error("e1"))).toEqual([quiet, pending(["DATA", "r1"])]);
		expect(calls).toEqual(["e1"]);
		expect(during(k.arrays, () => r.set("r2"))).toEqual([pending(["DATA", "r2"])]);
		expect(during(k.arrays, () => r.complete())).toEqual([pending(["COMPLETE"])]);
		expect(record(x).arrays).toEqual([start(["DATA", "r2"], ["COMPLETE"])]);
	});

	it("sends the values of the ERROR's wave before the replacement's; a normal COMPLETE passes without the handler (OT-564)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const r = g.state<unknown>("r1");
		const x = g.initNode(
			catchError<unknown>(() => r),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		const sent = during(k.arrays, () =>
			g.batch(() => {
				s.set(2);
				s.error("e1");
			}),
		);
		expect(sent).toEqual([pending(["DATA", 2]), pending(["DATA", "r1"])]);

		const t = g.state(1);
		let called = 0;
		const y = g.initNode(
			catchError<unknown>(() => {
				called += 1;
				return r;
			}),
			[t],
			{ name: "y" },
		);
		const j = record(y);
		expect(during(j.arrays, () => t.complete())).toEqual([pending(["COMPLETE"])]);
		expect(called).toBe(0);
	});

	it("a throw from the handler ends it with a new ERROR and drops what that run sent (OT-570)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = g.initNode(
			catchError<unknown>(() => {
				throw new Error("handler");
			}),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		s.set(1);
		const sent = during(k.arrays, () =>
			g.batch(() => {
				s.set(2);
				s.error("e1");
			}),
		);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.[1]?.[0]).toBe("ERROR");
		expect(sent.flat().some((m) => m[0] === "DATA")).toBe(false);
	});

	it("a handler result that is not a Node is its ERROR (O-common@2)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = g.initNode(
			catchError<unknown>(() => "not a node" as unknown as Node<unknown>),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		expect(during(k.arrays, () => s.error("e1"))[0]?.[1]?.[0]).toBe("ERROR");
	});

	it("switches at most once: the replacement's ERROR ends it (OT-572)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const r = g.state<unknown>("r1");
		let called = 0;
		const x = g.initNode(
			catchError<unknown>(() => {
				called += 1;
				return r;
			}),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		s.error("e1");
		expect(during(k.arrays, () => r.error("e2"))).toEqual([pending(["ERROR", "e2"])]);
		expect(called).toBe(1);
	});

	it("an INVALIDATE of the branch it follows retracts and calls no handler (OT-574)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const r = g.state<unknown>("r1");
		let called = 0;
		const x = g.initNode(
			catchError<unknown>(() => {
				called += 1;
				return r;
			}),
			[s],
			{ name: "x" },
		);
		const k = record(x);
		s.set(1);
		expect(during(k.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(called).toBe(0);
		s.error("e1");
		expect(called).toBe(1);
		expect(during(k.arrays, () => r.invalidate())).toEqual([pending(["INVALIDATE"])]);
	});

	it("with a define() handler it carries a recipe, and a restored switched one follows its replacement without calling the handler (OT-578)", () => {
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		g.state<unknown>("r1", { name: "r" });
		let called = 0;
		const registry = { ...defaultRestoreRegistry };
		const follow = define(
			"test.followR",
			() => {
				called += 1;
				return g.find("r") as Node<unknown>;
			},
			{ registry },
		);
		const x = g.initNode(catchError<unknown>(follow), [s], { name: "x" });
		expect(g.definition(x).recipe).toEqual({
			ref: "catchError",
			config: { handler: "test.followR" },
		});
		const k = record(x);
		s.set(1);
		s.error("e1");
		expect(called).toBe(1);
		const r2 = restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), { registry });
		k.stop();
		const k2 = record(r2.find("x") as Node<unknown>);
		expect(k2.arrays).toEqual([start(["DATA", "r1"])]);
		expect(during(k2.arrays, () => stateIn<string>(r2, "r").set("r2"))).toEqual([
			pending(["DATA", "r2"]),
		]);
		expect(called).toBe(1);
	});

	it("there is no rescue (DS-20)", () => {
		expect("rescue" in root).toBe(false);
		expect("rescue" in operators).toBe(false);
	});
});

describe("retry (O-retry@1)", () => {
	it("starts its inner again at once when it fails; maxAttempts counts the first; it ends with the ERROR keeping what it sent (OT-582)", () => {
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const x = retry(g, { of: failOn3(), deps: [s], maxAttempts: 3, name: "x" });
		expect(x.inner).toBe(g.find("x/inner"));
		const k = record(x.node);
		const i = record(x.inner);
		expect(during(k.arrays, () => s.set(1))).toEqual([pending(["DATA", 2])]);
		const sentInner = during(i.arrays, () => s.set(3));
		expect(sentInner.filter((w) => w.some((m) => m[0] === "ERROR"))).toHaveLength(3);
		expect(k.arrays.at(-1)?.[1]?.[0]).toBe("ERROR");
		const late = record(x.node).arrays[0];
		expect(late?.[1]).toEqual(["DATA", 2]);
		expect(late?.[2]?.[0]).toBe("ERROR");
	});

	it("waits the policy's delay, and the next attempt runs on what its source holds then (OT-583)", () => {
		const g = graph();
		const clock = manualClock();
		const s = g.state<number>(none<number>());
		const x = retry(g, {
			of: failOn3(),
			deps: [s],
			maxAttempts: 2,
			initialMs: 100,
			timers: clock.timers,
		});
		const k = record(x.node);
		s.set(1);
		expect(during(k.arrays, () => s.set(3))).toEqual([quiet]);
		clock.advance(99);
		expect(during(k.arrays, () => s.set(4))).toEqual([quiet]);
		expect(during(k.arrays, () => clock.advance(1))).toEqual([pending(["DATA", 8])]);
	});

	it("an INVALIDATE of the running inner retracts and uses no attempt (OT-594)", () => {
		const g = graph();
		const clock = manualClock();
		const s = g.state<number>(none<number>());
		const x = retry(g, {
			of: failOn3(),
			deps: [s],
			maxAttempts: 3,
			initialMs: 100,
			timers: clock.timers,
		});
		const k = record(x.node);
		s.set(3);
		s.set(1);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 2])]);
		expect(during(k.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		s.set(3);
		s.set(5);
		expect(during(k.arrays, () => clock.advance(100))).toEqual([pending(["DATA", 10])]);
		expect(during(k.arrays, () => s.set(3))[0]?.[1]?.[0]).toBe("ERROR");
	});

	it("is restored with the attempts it used, and one that was waiting waits its delay again in full (OT-598)", () => {
		const registry = { ...defaultRestoreRegistry };
		const double = define(
			"test.doubleFailOn3",
			(v: number) => {
				if (v === 3) throw new Error("three");
				return v * 2;
			},
			{ registry },
		);
		const g = graph();
		const clock = manualClock();
		const s = g.state<number>(none<number>(), { name: "s" });
		const x = retry(g, {
			of: map(double),
			deps: [s],
			maxAttempts: 3,
			initialMs: 100,
			timers: clock.timers,
			name: "x",
		});
		expect(g.definition(x.node).recipe).toMatchObject({ ref: "restart.owner" });
		const k = record(x.node);
		s.set(1);
		s.set(3);
		clock.advance(60);
		const clock2 = manualClock();
		const r = restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), {
			registry: { ...registry, ...restartRecipes(clock2.timers) },
		});
		k.stop();
		clock.drop();
		const k2 = record(r.find("x") as Node<unknown>);
		expect(k2.arrays).toEqual([start(["DATA", 2])]);
		clock2.advance(99);
		expect(during(k2.arrays, () => stateIn<number>(r, "s").set(4))).toEqual([quiet]);
		expect(during(k2.arrays, () => clock2.advance(1))).toEqual([pending(["DATA", 8])]);
		expect(during(k2.arrays, () => stateIn<number>(r, "s").set(3))).toEqual([quiet]);
		clock2.advance(99);
		expect(during(k2.arrays, () => clock2.advance(1))[0]?.[1]?.[0]).toBe("ERROR");
	});

	it("refuses a retry without dependencies and a bad policy when built", () => {
		const g = graph();
		expect(() => retry(g, { of: take<number>(1), deps: [] })).toThrow(RangeError);
		expect(() => retry(g, { of: take<number>(1), deps: [g.state(1)], maxAttempts: 0 })).toThrow(
			RangeError,
		);
	});
});

describe("repeat (O-repeat@1)", () => {
	it("starts its inner again each time it completes, on what its source holds then, until the rounds are used (OT-602)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = repeat(g, { of: take<number>(2), deps: [s], rounds: 3 });
		const k = record(x.node);
		expect(during(k.arrays, () => s.set(1))).toEqual([pending(["DATA", 1])]);
		expect(during(k.arrays, () => s.set(2))).toEqual([pending(["DATA", 2]), pending(["DATA", 2])]);
		expect(during(k.arrays, () => s.set(3))).toEqual([pending(["DATA", 3]), pending(["DATA", 3])]);
		expect(during(k.arrays, () => s.set(4))).toEqual([pending(["DATA", 4]), pending(["COMPLETE"])]);
		expect(during(k.arrays, () => s.set(5))).toEqual([]);
	});

	it("one round plays its inner once (OT-603)", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = repeat(g, { of: take<number>(2), deps: [s], rounds: 1 });
		const k = record(x.node);
		s.set(1);
		expect(during(k.arrays, () => s.set(2))).toEqual([pending(["DATA", 2]), pending(["COMPLETE"])]);
	});

	it("with a retry policy an ERROR is retried, each round with a fresh budget", () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const x = repeat(g, { of: failOn3(), deps: [s], rounds: 2, retry: { maxAttempts: 2 } });
		const k = record(x.node);
		s.set(1);
		during(k.arrays, () => s.set(3));
		expect(k.arrays.flat().some((m) => m[0] === "ERROR")).toBe(true);
	});

	it("rounds is a positive integer, refused when it is built", () => {
		const g = graph();
		const s = g.state(1);
		expect(() => repeat(g, { of: take<number>(1), deps: [s], rounds: 0 })).toThrow(RangeError);
		expect(() => repeat(g, { of: take<number>(1), deps: [s], rounds: 1.5 })).toThrow(RangeError);
	});
});
