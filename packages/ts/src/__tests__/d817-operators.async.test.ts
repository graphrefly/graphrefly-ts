/**
 * D817 kernel report, phase 3 (graphrefly-ts:D817-KERNEL-REPORT-TS, graphrefly-ts:D191 (4)): the
 * async family.
 *
 * TS harness for the active root contract O-latestAsync@1, read with O-common@2
 * (~/src/graphrefly/operators/contracts.jsonl at the pinned root commit). The cases are written
 * from the contract sentences; the canonical traces they echo are named, and the trace report
 * (traces:report) is the package's result against those traces.
 */
import { describe, expect, it } from "vitest";
import {
	defaultRestoreRegistry,
	define,
	graph,
	latestAsync,
	type Message,
	type Node,
	restoreGraph,
	type StateNode,
} from "../index.js";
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
async function flush(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}
async function during(arrays: readonly Wave[], body: () => void): Promise<Wave[]> {
	const from = arrays.length;
	body();
	await flush();
	return arrays.slice(from);
}

/** Jobs the test settles, as the trace runner's `job` (operators/README.md). */
function jobs() {
	const started: {
		input: unknown;
		signal: AbortSignal;
		resolve: (v: unknown) => void;
		reject: (e: unknown) => void;
	}[] = [];
	const f = (input: unknown, signal: AbortSignal) =>
		new Promise<unknown>((resolve, reject) => {
			started.push({ input, signal, resolve, reject });
		});
	return { started, f };
}

describe("latestAsync (O-latestAsync@1)", () => {
	it("starts a job for each input and sends its result as a wave of its own, later (OT-653)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		const x = g.initNode(latestAsync<number, unknown>(f), [s]);
		const k = record(x);
		expect(await during(k.arrays, () => s.set(1))).toEqual([quiet]);
		expect(started.map((j) => j.input)).toEqual([1]);
		expect(await during(k.arrays, () => started[0]?.resolve(10))).toEqual([pending(["DATA", 10])]);
		expect(record(x).arrays).toEqual([start(["DATA", 10])]);
	});

	it("a newer input aborts the job before it, whose result is then ignored (OT-654)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		const k = record(g.initNode(latestAsync<number, unknown>(f), [s]));
		s.set(1);
		s.set(2);
		expect(started[0]?.signal.aborted).toBe(true);
		expect(started[1]?.signal.aborted).toBe(false);
		expect(await during(k.arrays, () => started[0]?.resolve(10))).toEqual([]);
		expect(await during(k.arrays, () => started[1]?.resolve(20))).toEqual([pending(["DATA", 20])]);
		expect(started[1]?.signal.aborted).toBe(false);
	});

	it("only the last input value of a wave starts a job (OT-662)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		record(g.initNode(latestAsync<number, unknown>(f), [s]));
		g.batch(() => {
			s.set(1);
			s.set(2);
		});
		expect(started.map((j) => j.input)).toEqual([2]);
	});

	it("a plain result is the result itself, sent as a later wave", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const k = record(
			g.initNode(
				latestAsync<number, number>((v) => v * 2),
				[s],
			),
		);
		const sent = await during(k.arrays, () => s.set(3));
		expect(sent).toEqual([quiet, pending(["DATA", 6])]);
	});

	it("a result that is no value ends it with ERROR (O-common@2)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const k = record(
			g.initNode(
				latestAsync<number, unknown>(() => undefined),
				[s],
			),
		);
		const sent = await during(k.arrays, () => s.set(1));
		expect(sent[0]).toEqual(quiet);
		expect(sent[1]?.[1]?.[0]).toBe("ERROR");
	});

	it("after the source's COMPLETE it waits for its job, then completes in an array of its own (OT-663)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		const k = record(g.initNode(latestAsync<number, unknown>(f), [s]));
		s.set(1);
		expect(await during(k.arrays, () => s.complete())).toEqual([quiet]);
		expect(await during(k.arrays, () => started[0]?.resolve(10))).toEqual([
			pending(["DATA", 10]),
			pending(["COMPLETE"]),
		]);

		const t = g.state<number>(none<number>());
		const j = record(g.initNode(latestAsync<number, unknown>(f), [t]));
		expect(await during(j.arrays, () => t.complete())).toEqual([pending(["COMPLETE"])]);
	});

	it("the current job's failure ends it with ERROR, its payload as R-failure gives a thrown value's (OT-664)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		const k = record(g.initNode(latestAsync<number, unknown>(f), [s]));
		s.set(1);
		expect(await during(k.arrays, () => started[0]?.reject(new Error("bad")))).toEqual([
			pending(["ERROR", "bad"]),
		]);
	});

	it("a throw of f is a throw of the function: ERROR (R-failure)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const k = record(
			g.initNode(
				latestAsync<number, number>(() => {
					throw new Error("no job");
				}),
				[s],
			),
		);
		expect(await during(k.arrays, () => s.set(1))).toEqual([pending(["ERROR", "no job"])]);
	});

	it("a source INVALIDATE retracts, aborts the job and ignores its result; the next input starts one (OT-668)", async () => {
		const g = graph();
		const s = g.state<number>(none<number>());
		const { started, f } = jobs();
		const k = record(g.initNode(latestAsync<number, unknown>(f), [s]));
		s.set(1);
		await during(k.arrays, () => started[0]?.resolve(10));
		s.set(2);
		expect(await during(k.arrays, () => s.invalidate())).toEqual([pending(["INVALIDATE"])]);
		expect(started[1]?.signal.aborted).toBe(true);
		expect(await during(k.arrays, () => started[1]?.resolve(20))).toEqual([]);
		s.set(3);
		expect(await during(k.arrays, () => started[2]?.resolve(30))).toEqual([pending(["DATA", 30])]);
	});

	it("a restored one calls f again for its pending input, with a new signal (OT-673)", async () => {
		const registry = { ...defaultRestoreRegistry };
		const { started, f } = jobs();
		const job = define("test.job", f, { registry });
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const x = g.initNode(latestAsync<number, unknown>(job), [s], { name: "x" });
		expect(g.definition(x).recipe).toEqual({ ref: "latestAsync", config: { f: "test.job" } });
		const k = record(x);
		s.set(1);
		const r = restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), { registry });
		k.stop();
		expect(started[0]?.signal.aborted).toBe(true);
		const k2 = record(r.find("x") as Node<unknown>);
		expect(started.map((j) => j.input)).toEqual([1, 1]);
		expect(await during(k2.arrays, () => started[0]?.resolve(10))).toEqual([]);
		expect(await during(k2.arrays, () => started[1]?.resolve(11))).toEqual([pending(["DATA", 11])]);
	});

	it("a restored one whose source was invalidated meanwhile starts no job for its pending input (OT-676)", async () => {
		const registry = { ...defaultRestoreRegistry };
		const { started, f } = jobs();
		const job = define("test.job2", f, { registry });
		const g = graph();
		const s = g.state<number>(none<number>(), { name: "s" });
		const k = record(g.initNode(latestAsync<number, unknown>(job), [s], { name: "x" }));
		s.set(1);
		const r = restoreGraph(JSON.parse(JSON.stringify(g.checkpoint())), { registry });
		k.stop();
		(r.find("s") as unknown as StateNode<number>).invalidate();
		record(r.find("x") as Node<unknown>);
		expect(started).toHaveLength(1);
	});
});
