/**
 * graphrefly-ts:MANAGED-CLOUD-REACTIVE-CONTROLS-TS (graphrefly-ts:D207): managed-cloud's expiry
 * sweep and cancellation redelivery are driven by input nodes, not caller-invoked methods. Each DATA
 * on an input starts one sweep of its kind; at most one runs at a time, and DATA while it runs ask
 * for one more after it. A sweep's failure is an issue.
 */
import { describe, expect, it } from "vitest";
import {
	type ManagedCloudPostgresqlCancellationRequested,
	type ManagedCloudPostgresqlManifest,
	type ManagedCloudPostgresqlReadiness,
	managedCloudPostgresqlRuntime,
} from "../executors/managed-cloud-postgresql.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type { ToolProviderAdapterRunRequested } from "../orchestration/index.js";
import { spyWrites } from "./helpers/closing-suite.js";
import {
	allowAuthorizationRecheckDriver,
	input,
	lease,
	lifecycle,
	manifest,
	readiness,
	Store,
	Transport,
} from "./helpers/managed-cloud-fixtures.js";

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((r) => setImmediate(r));
};

/** A store whose expire() and pendingCancellations() can be held, counted and made to fail. */
class SweepStore extends Store {
	expires = 0;
	pendingReads = 0;
	holdExpire = false;
	heldExpire: (() => void)[] = [];
	failExpire = false;
	failPending = false;
	override async expire() {
		this.expires += 1;
		if (this.holdExpire)
			await new Promise<void>((r) => {
				this.heldExpire.push(r);
			});
		if (this.failExpire) throw new Error("store expire failed");
		// A lease this runtime does not hold: recorded as the store returned it (D199 (2)).
		return [
			{
				...lifecycle("expired"),
				runId: `run:${this.expires + 8}`,
				leaseId: `lease:${this.expires + 8}`,
				fencingToken: 7,
			},
		];
	}
	override async pendingCancellations(nowMs?: number) {
		this.pendingReads += 1;
		if (this.failPending) throw new Error("store pending failed");
		return super.pendingCancellations(nowMs);
	}
}

const cancellation = {
	kind: "managed-cloud-postgresql-cancellation-requested",
	cancellationId: "cancel:1",
	...lease,
} as unknown as ManagedCloudPostgresqlCancellationRequested;

function started(store: SweepStore, sweepValue?: number) {
	const g = graph();
	const inputs = g.node([], null);
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
	const manifests = g.node<ManagedCloudPostgresqlManifest>([], null);
	const postures = g.node<ManagedCloudPostgresqlReadiness>([], null);
	const sweeps = sweepValue === undefined ? g.node<number>([], null) : g.state(sweepValue);
	const redeliveries = g.node<number>([], null);
	const transport = new Transport();
	const runtime = managedCloudPostgresqlRuntime(g, {
		inputs: inputs as never,
		admittedRunRequests: [admitted],
		manifests: [manifests],
		readiness: [postures],
		expirySweeps: [sweeps],
		cancellationRedeliveries: [redeliveries],
		store,
		transport,
		authorizationRecheck: allowAuthorizationRecheckDriver(),
		now: () => 10,
		closeStepBoundMs: 30,
	});
	inputs.set(input());
	manifests.set(manifest());
	postures.set(readiness());
	const facts: { state: string; runId?: string }[] = [];
	spyWrites(runtime.lifecycle as unknown as Node<{ state: string; runId?: string }>, facts);
	const issues: { code: string }[] = [];
	spyWrites(runtime.issues as unknown as Node<{ code: string }>, issues);
	let tick = sweepValue ?? 0;
	let redelivery = 0;
	return {
		runtime,
		transport,
		facts,
		issues,
		/** One DATA on the expiry sweep input. */
		sweep: () => {
			tick += 1;
			sweeps.set(tick);
		},
		/** One DATA on the redelivery input. */
		redeliver: () => {
			redelivery += 1;
			redeliveries.set(redelivery);
		},
	};
}

const expiredRuns = (facts: readonly { state: string; runId?: string }[]) =>
	facts.filter((f) => f.state === "expired").map((f) => f.runId);

describe("managed-cloud: the expiry sweep input (graphrefly-ts:D207)", () => {
	it("each DATA on the input asks the store to expire and records the facts it returns", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		expect(store.expires).toBe(0);
		f.sweep();
		await settle();
		expect(store.expires).toBe(1);
		expect(expiredRuns(f.facts)).toEqual(["run:9"]);
		f.sweep();
		await settle();
		expect(store.expires).toBe(2);
		expect(expiredRuns(f.facts)).toEqual(["run:9", "run:10"]);
		expect(f.issues).toEqual([]);
		await f.runtime.dispose();
	});

	it("DATA while a sweep runs ask for one more sweep after it, however many arrive", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		store.holdExpire = true;
		f.sweep();
		await settle();
		f.sweep();
		f.sweep();
		f.sweep();
		await settle();
		expect(store.expires).toBe(1);
		store.heldExpire.shift()?.();
		await settle();
		expect(store.expires).toBe(2);
		store.heldExpire.shift()?.();
		await settle();
		expect(store.expires).toBe(2);
		expect(expiredRuns(f.facts)).toEqual(["run:9", "run:10"]);
		await f.runtime.dispose();
	});

	it("a sweep whose store call fails writes an issue, and the sweep asked for during it still runs", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		store.holdExpire = true;
		store.failExpire = true;
		f.sweep();
		await settle();
		f.sweep();
		await settle();
		store.holdExpire = false;
		store.heldExpire.shift()?.();
		await settle();
		expect(store.expires).toBe(2);
		expect(f.issues.map((i) => i.code)).toEqual([
			"managed-cloud-expiry-driver-failed",
			"managed-cloud-expiry-driver-failed",
		]);
		await f.runtime.dispose();
	});

	it("an invalid fact writes its one issue, and the sweep writes no other", async () => {
		class Settled extends SweepStore {
			override async expire() {
				this.expires += 1;
				return [{ ...lifecycle("settled"), runId: "run:9", leaseId: "lease:9", fencingToken: 1 }];
			}
		}
		const store = new Settled();
		const f = started(store);
		await settle();
		f.sweep();
		await settle();
		expect(f.issues.map((i) => i.code)).toEqual(["managed-cloud-expiry-evidence-invalid"]);
		expect(f.facts).toEqual([]);
		await f.runtime.dispose();
	});

	it("the close waits for the sweep running, and a DATA once closing has begun starts none", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		store.holdExpire = true;
		f.sweep();
		await settle();
		let disposed = false;
		const disposing = f.runtime.dispose().then(() => {
			disposed = true;
		});
		f.sweep();
		await settle();
		expect(disposed).toBe(false);
		store.heldExpire.shift()?.();
		await disposing;
		expect(store.expires).toBe(1);
		expect(store.calls).toContain("close");
	});

	it("a sweep asked for during the one running is dropped once closing has begun", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		store.holdExpire = true;
		f.sweep();
		await settle();
		// Asks for one more sweep after the one running.
		f.sweep();
		await settle();
		const disposing = f.runtime.dispose();
		store.heldExpire.shift()?.();
		await disposing;
		await settle();
		expect(store.expires).toBe(1);
	});

	it("a sweep still running at the close's bound: the close stops waiting and rejects, naming the in-flight wait", async () => {
		const store = new SweepStore();
		const f = started(store);
		await settle();
		store.holdExpire = true;
		f.sweep();
		await settle();
		await expect(f.runtime.dispose()).rejects.toMatchObject({
			name: "DisposeTimedOutError",
			timedOutSteps: ["in-flight work"],
		});
		expect(f.issues.map((i) => i.code)).toEqual(["dispose-timed-out"]);
		expect(store.calls).toContain("close");
		// The store's late reply writes nothing.
		store.heldExpire.shift()?.();
		await settle();
		expect(f.facts).toEqual([]);
	});

	it("an input that holds a value when the runtime subscribes starts one sweep then", async () => {
		const store = new SweepStore();
		const f = started(store, 1);
		await settle();
		expect(store.expires).toBe(1);
		expect(expiredRuns(f.facts)).toEqual(["run:9"]);
		await f.runtime.dispose();
	});

	it("the runtime has no expire() or redeliverPendingCancellations() method", async () => {
		const f = started(new SweepStore());
		expect("expire" in f.runtime).toBe(false);
		expect("redeliverPendingCancellations" in f.runtime).toBe(false);
		await f.runtime.dispose();
	});
});

describe("managed-cloud: the cancellation redelivery input (graphrefly-ts:D207)", () => {
	it("each DATA on the input sends the pending cancellations the store holds", async () => {
		const store = new SweepStore();
		store.pending.set("cancel:1", cancellation);
		const f = started(store);
		await settle();
		expect(f.transport.sent).toEqual([]);
		f.redeliver();
		await settle();
		expect(f.transport.sent).toEqual([
			expect.objectContaining({ kind: "cancel", messageId: "cancel:cancel:1:redelivery" }),
		]);
		f.redeliver();
		await settle();
		expect(f.transport.sent.map((m) => m.kind)).toEqual(["cancel", "cancel"]);
		await f.runtime.dispose();
	});

	it("DATA while a redelivery runs ask for one more after it", async () => {
		/** Counts each read as it starts and holds it until let go. */
		class HeldPending extends SweepStore {
			reads = 0;
			held: (() => void)[] = [];
			override async pendingCancellations(nowMs?: number) {
				this.reads += 1;
				await new Promise<void>((r) => {
					this.held.push(r);
				});
				return super.pendingCancellations(nowMs);
			}
		}
		const store = new HeldPending();
		const f = started(store);
		await settle();
		f.redeliver();
		await settle();
		f.redeliver();
		f.redeliver();
		await settle();
		expect(store.reads).toBe(1);
		store.held.shift()?.();
		await settle();
		expect(store.reads).toBe(2);
		store.held.shift()?.();
		await settle();
		expect(store.reads).toBe(2);
		await f.runtime.dispose();
	});

	it("a redelivery running when closing begins sends nothing once its store read returns (D195 (4))", async () => {
		class HeldPending extends SweepStore {
			held: (() => void)[] = [];
			override async pendingCancellations(nowMs?: number) {
				await new Promise<void>((r) => {
					this.held.push(r);
				});
				return super.pendingCancellations(nowMs);
			}
		}
		const store = new HeldPending();
		store.pending.set("cancel:1", cancellation);
		const f = started(store);
		await settle();
		f.redeliver();
		await settle();
		const disposing = f.runtime.dispose();
		await settle();
		store.held.shift()?.();
		await disposing;
		expect(f.transport.sent).toEqual([]);
		expect(f.issues).toEqual([]);
	});

	it("a redelivery whose store read fails writes an issue", async () => {
		const store = new SweepStore();
		store.failPending = true;
		const f = started(store);
		await settle();
		f.redeliver();
		await settle();
		expect(f.issues.map((i) => i.code)).toEqual(["managed-cloud-redelivery-driver-failed"]);
		await f.runtime.dispose();
	});

	it("an expiry sweep and a redelivery run on their own: one held does not hold the other", async () => {
		const store = new SweepStore();
		store.pending.set("cancel:1", cancellation);
		const f = started(store);
		await settle();
		store.holdExpire = true;
		f.sweep();
		await settle();
		f.redeliver();
		await settle();
		expect(store.pendingReads).toBe(1);
		expect(f.transport.sent.map((m) => m.kind)).toEqual(["cancel"]);
		store.heldExpire.shift()?.();
		await f.runtime.dispose();
	});
});
