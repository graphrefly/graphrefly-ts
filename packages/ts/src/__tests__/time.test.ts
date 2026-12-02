import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderSnapshot } from "../graph/render.js";
import {
	auditTime,
	bufferTime,
	debounce,
	delay,
	graph,
	type Message,
	map,
	renderToAscii,
	throttle,
	timeout,
} from "../index.js";

const data = (msgs: Message[]) =>
	msgs.filter((m) => m[0] === "DATA").map((m) => (m as ["DATA", unknown])[1]);
const types = (msgs: Message[]) => msgs.map((m) => m[0]);
const timerCount = () => vi.getTimerCount();

// The time operators on the host's timers (a graph built without any, graphrefly-ts:D197), driven with fake
// timers like the source tests. The contract cases are in d817-operators.time.test.ts.
describe("time operators on the host's timers", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("delay shifts every value by ms, keeping all", () => {
		const g = graph();
		const s = g.node<number>([], null); // manual source
		const d = g.initNode(delay<number>(100), [s]);
		const msgs: Message[] = [];
		d.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1);
		s.set(2);
		expect(data(msgs)).toEqual([]); // nothing yet — both delayed
		vi.advanceTimersByTime(100);
		expect(data(msgs)).toEqual([1, 2]); // both fire after 100ms, in order
	});

	it("debounce emits only the latest value after ms of quiet", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const d = g.initNode(debounce<number>(100), [s]);
		const msgs: Message[] = [];
		d.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1);
		vi.advanceTimersByTime(50); // 1's timer not yet fired
		s.set(2); // cancels 1's timer, restarts
		vi.advanceTimersByTime(50); // 50ms since 2 — still not quiet enough
		expect(data(msgs)).toEqual([]);
		vi.advanceTimersByTime(50); // now 100ms since 2 → emit 2 (1 was dropped)
		expect(data(msgs)).toEqual([2]);
	});

	it("throttle emits the leading value, then ignores the source for ms", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const t = g.initNode(throttle<number>(100), [s]);
		const msgs: Message[] = [];
		t.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1); // leading edge → emit 1 immediately
		s.set(2); // within the window → dropped
		expect(data(msgs)).toEqual([1]);
		vi.advanceTimersByTime(100); // window closes
		s.set(3); // new window → emit 3
		expect(data(msgs)).toEqual([1, 3]);
	});
});

describe("auditTime / timeout / bufferTime on the host's timers", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it("auditTime emits the window's LATEST value at the window close (trailing throttle)", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const a = g.initNode(auditTime<number>(100), [s]);
		const msgs: Message[] = [];
		a.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1); // opens a 100ms window (latest=1)
		s.set(2); // window open → latest=2 (no emit)
		s.set(3); // latest=3
		expect(data(msgs)).toEqual([]); // nothing yet — window still open
		vi.advanceTimersByTime(100); // window closes → emit the LATEST (3), not the first
		expect(data(msgs)).toEqual([3]);
		s.set(4); // a fresh value opens a NEW window
		vi.advanceTimersByTime(100);
		expect(data(msgs)).toEqual([3, 4]);
	});

	it("auditTime flushes the pending latest on source COMPLETE", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const a = g.initNode(auditTime<number>(100), [s]);
		const msgs: Message[] = [];
		a.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1); // opens a window (latest=1)
		s.set(2); // latest=2 (window still open)
		s.complete(); // source completes mid-window → flush latest=2, then COMPLETE
		expect(data(msgs)).toEqual([2]);
		expect(types(msgs)).toContain("COMPLETE");
	});

	it("auditTime clears its window's timer when it forwards source ERROR", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const a = g.initNode(auditTime<number>(100), [s]);
		const msgs: Message[] = [];
		a.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1); // opens a window
		expect(timerCount()).toBe(1);
		s.error(new Error("boom"));
		expect(types(msgs)).toContain("ERROR");
		expect(timerCount()).toBe(0);
	});

	it("auditTime real factory name in describe", () => {
		const g = graph();
		const s = g.node<number>([], null, { name: "s" });
		g.initNode(auditTime<number>(50), [s], { name: "au" });
		const byId = Object.fromEntries(renderSnapshot(g).nodes.map((n) => [n.id, n]));
		expect(byId.au.factory).toBe("auditTime");
	});

	it("timeout errors if no first value arrives within ms of activation", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const t = g.initNode(timeout<number>(100), [s]);
		const msgs: Message[] = [];
		t.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		expect(types(msgs)).not.toContain("ERROR"); // armed at activation, not yet fired
		vi.advanceTimersByTime(100); // 100ms with no value at all → timeout ERROR
		expect(msgs).toContainEqual(["ERROR", "timeout"]);
	});

	it("timeout forwards values + resets the idle timer; errors only on a gap > ms", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const t = g.initNode(timeout<number>(100), [s]);
		const msgs: Message[] = [];
		t.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		vi.advanceTimersByTime(50); // 50/100 of the initial window
		s.set(1); // forward 1 + RESET the idle timer
		vi.advanceTimersByTime(50); // 50ms since value 1 — fine
		s.set(2); // forward 2 + reset
		vi.advanceTimersByTime(50); // 50ms since 2 — fine
		expect(data(msgs)).toEqual([1, 2]);
		expect(types(msgs)).not.toContain("ERROR");
		vi.advanceTimersByTime(50); // now 100ms since value 2 with no value → ERROR
		expect(types(msgs)).toContain("ERROR");
	});

	it("timeout forwards source COMPLETE (no spurious timeout error)", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const t = g.initNode(timeout<number>(100), [s]);
		const msgs: Message[] = [];
		t.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1);
		expect(timerCount()).toBe(1);
		s.complete(); // source ends → forward COMPLETE
		expect(timerCount()).toBe(0); // the ended timeout's cleanup cleared its deadline
		vi.advanceTimersByTime(200); // the idle timer must NOT fire after COMPLETE
		expect(data(msgs)).toEqual([1]);
		expect(types(msgs)).toContain("COMPLETE");
		expect(types(msgs)).not.toContain("ERROR");
	});

	it("timeout forwards source ERROR and clears its idle timer", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const t = g.initNode(timeout<number>(100), [s]);
		const msgs: Message[] = [];
		t.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		expect(timerCount()).toBe(1);
		s.error(new Error("source failed"));
		expect(types(msgs)).toContain("ERROR");
		expect(timerCount()).toBe(0);
	});

	it("bufferTime flushes the buffer every ms; remainder + COMPLETE on source end", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const b = g.initNode(bufferTime<number>(100), [s]);
		const msgs: Message[] = [];
		b.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		s.set(1);
		s.set(2);
		vi.advanceTimersByTime(100); // interval ticks → flush [1,2]
		expect(data(msgs)).toEqual([[1, 2]]);
		s.set(3);
		s.complete(); // remainder [3] flushed + COMPLETE
		expect(timerCount()).toBe(0); // the ended bufferTime's cleanup cleared its window
		vi.advanceTimersByTime(200);
		expect(data(msgs)).toEqual([[1, 2], [3]]);
		expect(types(msgs)).toContain("COMPLETE");
	});

	it("bufferTime forwards source ERROR and clears its window without flushing the partial buffer", () => {
		const g = graph();
		const s = g.node<number>([], null);
		const b = g.initNode(bufferTime<number>(100), [s]);
		const msgs: Message[] = [];
		b.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		expect(timerCount()).toBe(1);
		s.set(1);
		s.error(new Error("source failed"));
		expect(types(msgs)).toContain("ERROR");
		expect(data(msgs)).toEqual([]);
		expect(timerCount()).toBe(0);
	});

	it("timeout / bufferTime are operators named in describe", () => {
		const g = graph();
		const s = g.node<number>([], null, { name: "s" });
		g.initNode(timeout<number>(100), [s], { name: "t" });
		g.initNode(bufferTime<number>(100), [s], { name: "b" });
		const byId = Object.fromEntries(renderSnapshot(g).nodes.map((n) => [n.id, n]));
		expect(byId.t.factory).toBe("timeout");
		expect(byId.b.factory).toBe("bufferTime");
	});

	it("timeout builds no helper node: its deadline is a timer of its own, cleared when it ends", () => {
		const g = graph({ name: "time" });
		const s = g.node<number>([], null, { name: "src" });
		const t = g.initNode(timeout<number>(100), [s], { name: "t" });
		const watch = g.initNode(
			map((v: number) => v),
			[t],
			{ name: "watch" },
		);
		const msgs: Message[] = [];

		watch.subscribe((incoming) => {
			for (const m of incoming) {
				msgs.push(m);
			}
		});
		const armed = renderSnapshot(g);
		expect(armed.nodes.map((node) => node.id)).toEqual(["src", "t", "watch"]);
		expect(renderToAscii(armed)).not.toContain("timer");
		expect(timerCount()).toBe(1);

		s.complete();
		expect(types(msgs)).toContain("COMPLETE");
		expect(timerCount()).toBe(0);
	});
});
