/**
 * graphrefly-ts:STORAGE-ADAPTER-DISPOSE-TS: the three storage adapters dispose the same way
 * (graphrefly-ts:D205): dispose waits for every write queued before it, within a time bound
 * (5 s by default, `disposeBoundMs`) whose expiry is reported with the number of writes it
 * abandoned; a second dispose joins the first; a control called once dispose was requested calls
 * its done when the dispose ends.
 */
import { describe, expect, it } from "vitest";
import { persistAgenticMemoryRecords } from "../adapters/agentic-memory-storage.js";
import {
	attachObserveEventLog,
	attachObserveSink,
	type ObserveSinkErrorContext,
} from "../adapters/observe-storage.js";
import {
	type AgenticMemoryRecord,
	graph,
	memoryKv,
	persistReactiveCollection,
	reactiveList,
} from "../index.js";

const turns = async (n = 10) => {
	for (let k = 0; k < n; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An append log whose appends wait until released, one at a time, in order. */
function heldAppendLog() {
	const releases: Array<() => void> = [];
	const appended: unknown[] = [];
	let seq = 0;
	const log = {
		append(value: unknown) {
			return new Promise<{ key: string; seq: number; value: unknown }>((resolve) => {
				const nextSeq = seq;
				seq += 1;
				releases.push(() => {
					appended.push(value);
					resolve({ key: `held/${nextSeq}`, seq: nextSeq, value });
				});
			});
		},
		read: () => Promise.resolve([]),
		truncateAfter: () => Promise.resolve(),
		size: () => Promise.resolve(0),
	};
	return {
		log,
		appended,
		/** Releases the append now waiting, once one is. */
		async releaseNext() {
			for (let k = 0; k < 50 && releases.length === 0; k += 1) await turns(1);
			releases.shift()?.();
		},
		started: () => seq,
	};
}

interface Status {
	readonly state: string;
}

interface Adapter {
	/** Queues one change write. */
	write(n: number): void;
	readonly held: ReturnType<typeof heldAppendLog>;
	readonly persistence: {
		readonly status: { readonly cache?: Status };
		readonly error: {
			readonly cache?: { phase: string; message: string; abandonedWrites?: number } | null;
		};
		flush(done?: (status: Status) => void): void;
		snapshot(done?: (status: Status) => void): void;
		dispose(done?: (status: Status) => void): void;
	};
}

const memoryRecord = (id: string): AgenticMemoryRecord<{ readonly text: string }> => ({
	id: `record-${id}`,
	kind: "semantic",
	persistenceLevel: "project",
	artifactKind: "insight",
	fragment: {
		id,
		payload: { text: id },
		tNs: 10n,
		confidence: 0.8,
		tags: ["agentic"],
		sources: [],
	},
});

/** A key-value store whose set waits until released. */
function heldKv() {
	const inner = memoryKv<unknown>();
	const releases: Array<() => void> = [];
	return {
		store: {
			...inner,
			get: inner.get.bind(inner),
			delete: inner.delete.bind(inner),
			list: inner.list.bind(inner),
			set(key: string, value: unknown) {
				return new Promise<void>((resolve) => {
					releases.push(() => resolve(inner.set(key, value) as never));
				});
			},
		},
		async releaseNext() {
			for (let k = 0; k < 50 && releases.length === 0; k += 1) await turns(1);
			releases.shift()?.();
		},
	};
}

type Build = (
	disposeBoundMs?: number,
	snapshotStore?: ReturnType<typeof memoryKv<unknown>>,
) => Adapter;

const adapters: ReadonlyArray<readonly [string, Build]> = [
	[
		"reactive-collection",
		(disposeBoundMs, snapshotStore) => {
			const g = graph();
			const held = heldAppendLog();
			const list = reactiveList<number>(g, [], { name: "list" });
			const persistence = persistReactiveCollection(g, list, {
				kind: "reactiveList",
				name: "list/persistence",
				snapshotStore: snapshotStore ?? memoryKv<unknown>(),
				changeLog: held.log as never,
				snapshotOnAttach: false,
				...(disposeBoundMs === undefined ? {} : { disposeBoundMs }),
			});
			return { write: (n) => list.append(n), held, persistence };
		},
	],
	[
		"agentic-memory",
		(disposeBoundMs, snapshotStore) => {
			const g = graph();
			const held = heldAppendLog();
			const records = g.state<readonly AgenticMemoryRecord<{ readonly text: string }>[]>([], {
				name: "records",
			});
			const persistence = persistAgenticMemoryRecords(g, records, {
				name: "records/persistence",
				snapshotStore: snapshotStore ?? memoryKv<unknown>(),
				changeLog: held.log as never,
				snapshotOnAttach: false,
				...(disposeBoundMs === undefined ? {} : { disposeBoundMs }),
			});
			let all: AgenticMemoryRecord<{ readonly text: string }>[] = [];
			return {
				write: (n) => {
					all = [...all, memoryRecord(String(n))];
					records.set(all);
				},
				held,
				persistence,
			};
		},
	],
];

for (const [label, build] of adapters) {
	describe(`${label} storage adapter: dispose (graphrefly-ts:D205)`, () => {
		it("dispose waits for every write queued before it, then calls done once with the disposed status (D205 (1))", async () => {
			const { write, held, persistence } = build();
			write(1);
			write(2);
			write(3);
			const seen: Status[] = [];
			persistence.dispose((status) => seen.push(status));
			for (let k = 0; k < 3; k += 1) await held.releaseNext();
			await turns();
			expect(held.appended).toHaveLength(3);
			expect(seen.map((status) => status.state)).toEqual(["disposed"]);
			expect(persistence.status.cache?.state).toBe("disposed");
		});

		it("a second dispose joins the first: each caller's done is called once, when it ends (D205 (3))", async () => {
			const { write, held, persistence } = build();
			write(1);
			write(2);
			const first: string[] = [];
			const second: string[] = [];
			persistence.dispose((status) => first.push(status.state));
			persistence.dispose((status) => second.push(status.state));
			await turns();
			expect(first).toEqual([]);
			expect(second).toEqual([]);
			await held.releaseNext();
			await held.releaseNext();
			await turns();
			expect(first).toEqual(["disposed"]);
			expect(second).toEqual(["disposed"]);
		});

		it("a control called once dispose was requested calls its done when the dispose ends", async () => {
			const { write, held, persistence } = build();
			write(1);
			const order: string[] = [];
			persistence.dispose(() => order.push("dispose"));
			persistence.flush((status) => order.push(`flush:${status.state}`));
			persistence.snapshot((status) => order.push(`snapshot:${status.state}`));
			await turns();
			expect(order).toEqual([]);
			await held.releaseNext();
			await turns();
			expect(order.sort()).toEqual(["dispose", "flush:disposed", "snapshot:disposed"]);
		});

		it("an expired bound stops waiting: error fact naming the abandoned writes, status disposed, every done called (D205 (2))", async () => {
			const { write, held, persistence } = build(30);
			write(1);
			write(2);
			const seen: string[] = [];
			const flushed: string[] = [];
			persistence.flush((status) => flushed.push(status.state));
			persistence.dispose((status) => seen.push(status.state));
			await sleep(150);
			expect(seen).toEqual(["disposed"]);
			expect(flushed).toEqual(["disposed"]);
			expect(persistence.status.cache?.state).toBe("disposed");
			expect(persistence.error.cache).toMatchObject({ phase: "dispose", abandonedWrites: 2 });
			// A write that settles after the bound changes nothing.
			await held.releaseNext();
			await turns();
			expect(persistence.status.cache?.state).toBe("disposed");
			expect(seen).toHaveLength(1);
		});

		it("a running snapshot with its own done, settling after the bound expired, calls that done once (D205 (2))", async () => {
			const kv = heldKv();
			const { persistence } = build(30, kv.store as never);
			const snapshots: string[] = [];
			persistence.snapshot((status) => snapshots.push(status.state));
			persistence.dispose();
			await sleep(150);
			expect(snapshots).toEqual(["disposed"]);
			expect(persistence.error.cache).toMatchObject({ phase: "dispose", abandonedWrites: 1 });
			await kv.releaseNext();
			await turns();
			expect(snapshots).toEqual(["disposed"]);
		});

		it("refuses a dispose bound that is not a non-negative finite number", () => {
			expect(() => build(-1)).toThrow(RangeError);
			expect(() => build(Number.NaN)).toThrow(RangeError);
		});
	});
}

describe("observe storage adapter: dispose (graphrefly-ts:D205)", () => {
	function buildObserve(disposeBoundMs?: number) {
		const g = graph();
		// No cached value: only the writes the test makes reach the sink.
		const source = g.node<number>([], null, { name: "source" });
		const releases: Array<() => void> = [];
		const written: unknown[] = [];
		const errors: Array<{ error: unknown; ctx: ObserveSinkErrorContext<unknown> }> = [];
		const handle = attachObserveSink(
			g,
			{
				write(event) {
					return new Promise<void>((resolve) => {
						releases.push(() => {
							written.push(event);
							resolve();
						});
					});
				},
			},
			{
				ids: ["source"],
				map: (event) => (event.msgs.some((msg) => msg[0] === "DATA") ? event : undefined),
				onError: (error, ctx) => errors.push({ error, ctx }),
				...(disposeBoundMs === undefined ? {} : { disposeBoundMs }),
			},
		);
		return { source, releases, written, errors, handle };
	}

	it("an expired bound stops waiting: onError with phase dispose naming the abandoned writes, every done called (D205 (2))", async () => {
		const { source, releases, errors, handle } = buildObserve(30);
		source.set(1);
		source.set(2);
		await turns();
		const seen: string[] = [];
		handle.flush(() => seen.push("flush"));
		handle.dispose(() => seen.push("dispose"));
		await sleep(150);
		expect(seen.sort()).toEqual(["dispose", "flush"]);
		expect(errors.map((entry) => entry.ctx.phase)).toEqual(["dispose"]);
		expect(errors[0]?.error).toMatchObject({ abandonedWrites: 2 });
		// A write that settles after the bound changes nothing.
		releases.shift()?.();
		await turns();
		expect(seen).toHaveLength(2);
	});

	it("dispose waits for every write queued before it (D205 (1))", async () => {
		const { source, releases, written, handle } = buildObserve();
		source.set(1);
		source.set(2);
		await turns();
		const seen: string[] = [];
		handle.dispose(() => seen.push("dispose"));
		for (let k = 0; k < 2; k += 1) {
			await turns();
			releases.shift()?.();
		}
		await turns();
		expect(written).toHaveLength(2);
		expect(seen).toEqual(["dispose"]);
	});

	it("refuses a dispose bound that is not a non-negative finite number", () => {
		expect(() => buildObserve(-1)).toThrow(RangeError);
	});

	it("the event log passes its dispose bound to the sink (D205 (2))", async () => {
		const g = graph();
		const source = g.node<number>([], null, { name: "source" });
		const errors: string[] = [];
		const handle = attachObserveEventLog(
			g,
			{
				append: () => new Promise(() => {}),
				read: () => Promise.resolve([]),
				truncateAfter: () => Promise.resolve(),
				size: () => Promise.resolve(0),
			} as never,
			{
				ids: ["source"],
				map: (event) => (event.msgs.some((msg) => msg[0] === "DATA") ? { at: 1 } : undefined),
				onError: (_error, ctx) => errors.push(ctx.phase),
				disposeBoundMs: 30,
			},
		);
		source.set(1);
		await turns();
		const seen: string[] = [];
		handle.dispose(() => seen.push("dispose"));
		await sleep(150);
		expect(seen).toEqual(["dispose"]);
		expect(errors).toEqual(["dispose"]);
	});
});

describe("storage adapter dispose bound runs on the graph's timers (graphrefly-ts:D205 (2), D197)", () => {
	it("a graph given a manual clock times the dispose bound by that clock", async () => {
		const due: Array<{ fn: () => void; at: number }> = [];
		let now = 0;
		const timers = {
			set: (fn: () => void, ms: number) => {
				const entry = { fn, at: now + ms };
				due.push(entry);
				return entry;
			},
			clear: (handle: unknown) => {
				const k = due.indexOf(handle as (typeof due)[number]);
				if (k >= 0) due.splice(k, 1);
			},
		};
		const g = graph({ timers });
		const held = heldAppendLog();
		const list = reactiveList<number>(g, [], { name: "list" });
		const persistence = persistReactiveCollection(g, list, {
			kind: "reactiveList",
			name: "list/persistence",
			snapshotStore: memoryKv<unknown>(),
			changeLog: held.log as never,
			snapshotOnAttach: false,
			disposeBoundMs: 1_000,
		});
		list.append(1);
		const seen: string[] = [];
		persistence.dispose((status) => seen.push(status.state));
		// Real time passes; the graph's clock does not.
		await sleep(50);
		expect(seen).toEqual([]);
		expect(due).toHaveLength(1);
		now = 1_000;
		for (const entry of due.splice(0)) entry.fn();
		expect(seen).toEqual(["disposed"]);
		expect(persistence.error.cache).toMatchObject({ phase: "dispose", abandonedWrites: 1 });
	});
});

describe("agentic-memory storage adapter: a thenable whose then cannot be read", () => {
	it("records the failed change and keeps writing: the queue is not stuck", async () => {
		const g = graph();
		const records = g.state<readonly AgenticMemoryRecord<{ readonly text: string }>[]>([], {
			name: "records",
		});
		const appended: unknown[] = [];
		let calls = 0;
		const persistence = persistAgenticMemoryRecords(g, records, {
			name: "records/persistence",
			snapshotStore: memoryKv<unknown>(),
			changeLog: {
				append(value: unknown) {
					calls += 1;
					// The adapter chains on the append's result; what that chain gives has a then that
					// cannot be read.
					if (calls === 1)
						return {
							// biome-ignore lint/suspicious/noThenProperty: the test needs a thenable append result.
							then: () =>
								// biome-ignore lint/suspicious/noThenProperty: the test needs a then that cannot be read.
								Object.defineProperty({}, "then", {
									get() {
										throw new Error("unreadable then");
									},
								}),
						} as never;
					appended.push(value);
					return Promise.resolve({ key: `k/${calls}`, seq: calls, value }) as never;
				},
				read: () => Promise.resolve([]),
				truncateAfter: () => Promise.resolve(),
				size: () => Promise.resolve(0),
			} as never,
			snapshotOnAttach: false,
		});
		records.set([memoryRecord("1")]);
		records.set([memoryRecord("1"), memoryRecord("2")]);
		await turns();
		expect(persistence.error.cache).toMatchObject({ phase: "change" });
		expect(appended).toHaveLength(1);
		const seen: string[] = [];
		persistence.dispose((status) => seen.push(status.state));
		await turns();
		expect(seen).toEqual(["disposed"]);
	});
});
