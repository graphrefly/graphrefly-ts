/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * customer-hosted-postgresql, and the module's own closing cases the reviews found (a claim whose
 * store reply lands once closing began, message handling still running at the dispose, a
 * workload that ends after an expired bound).
 */
import { describe, expect, it, vi } from "vitest";
import type { DataIssue } from "../data/index.js";
import {
	CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
	CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
	CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
	type CustomerHostedPostgresqlAdmittedEnvelope,
	type CustomerHostedPostgresqlControlStoreDriver,
	type CustomerHostedPostgresqlEnrollment,
	type CustomerHostedPostgresqlLifecycleFact,
	type CustomerHostedPostgresqlReadiness,
	type CustomerHostedPostgresqlRelease,
	type CustomerHostedPostgresqlStoreResult,
	type CustomerHostedPostgresqlTransportDriver,
	type CustomerHostedPostgresqlWorkerDriver,
	customerHostedPostgresqlRuntime,
} from "../executors/customer-hosted-postgresql.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type {
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "../orchestration/index.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";
import {
	approved,
	enrollment,
	input,
	lease,
	life,
	now,
	outcome,
	readiness,
	release,
} from "./helpers/customer-hosted-fixtures.js";

const never = () => new Promise<never>(() => {});
const settle = async (turns = 5) => {
	for (let k = 0; k < turns; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};
const ABANDONED = "customer-hosted-lease-abandoned-on-close";

const claimMessage = {
	kind: "claim",
	messageId: "claim-1",
	tenantId: enrollment.tenantId,
	endpointId: enrollment.endpointId,
	enrollmentRevision: enrollment.enrollmentRevision,
	keyGeneration: 1,
	agentRevision: enrollment.agentRevision,
	agentDigest: enrollment.agentDigest,
	sessionEpoch: "epoch-1",
	authAttestationRef: { kind: "attestation", id: "auth-1" },
};

interface Holds {
	/** Holds the next store.claim until released; its reply is the fixture's lease. */
	claim?: boolean;
	/** Holds the grant's transport.send until released. */
	send?: boolean;
	/** Holds driver.execute until released; the driver ignores the abort signal. */
	execute?: boolean;
}

function fixture(opts: BuildOptions = {}) {
	const g = graph();
	const calls: string[] = [];
	const holds: Holds = {};
	const held: { claim?: () => void; send?: () => void; execute?: () => void } = {};
	const hold = (key: keyof Holds) =>
		new Promise<void>((resolve) => {
			held[key] = resolve;
		});
	const inputs = g.node<ToolProviderAdapterInput>([], null, { name: "inputs" });
	const approvedRuns = g.node<ToolProviderAdapterRunRequested>([], null, { name: "approved" });
	const releases = g.node<CustomerHostedPostgresqlRelease>([], null, { name: "releases" });
	const enrollments = g.node<CustomerHostedPostgresqlEnrollment>([], null, {
		name: "enrollments",
	});
	const postures = g.node<CustomerHostedPostgresqlReadiness>([], null, { name: "postures" });
	const sweeps = g.node<number>([], null, { name: "sweeps" });
	let admitted: CustomerHostedPostgresqlAdmittedEnvelope | undefined;
	// What the next store.expire returns, whether it is held, and whether the worker's stop fails.
	const expiry: { facts: unknown[]; failStop: boolean; hold: boolean; held: (() => void)[] } = {
		facts: [],
		failStop: false,
		hold: false,
		held: [],
	};
	const logged =
		<A extends unknown[]>(
			method: string,
			reply: (
				...args: A
			) => CustomerHostedPostgresqlStoreResult | Promise<CustomerHostedPostgresqlStoreResult>,
		) =>
		async (...args: A) => {
			calls.push(`store.${method}`);
			return reply(...args);
		};
	const store: CustomerHostedPostgresqlControlStoreDriver = {
		compatibility: CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
		schemaRevision: CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
		upsertEnrollment: logged("upsertEnrollment", () => ({
			accepted: true,
			code: "enrollment-current",
		})),
		admit: logged("admit", (e: CustomerHostedPostgresqlAdmittedEnvelope) => {
			admitted = e;
			return { accepted: true, code: "queued", lifecycle: life("queued", { ...lease(e) }) };
		}),
		claim: logged("claim", async () => {
			if (holds.claim) await hold("claim");
			const l = lease(admitted);
			return { accepted: true, code: "claimed", lease: l, lifecycle: life("claimed", l) };
		}),
		heartbeat: logged("heartbeat", (m) => ({
			accepted: true,
			code: "heartbeat-current",
			lifecycle: life("heartbeat-current", m),
		})),
		persistCancellation: logged("persistCancellation", (m) => ({
			accepted: true,
			code: "cancel-pending",
			lifecycle: life("cancel-pending", m),
		})),
		acknowledgeCancellation: logged("acknowledgeCancellation", (m) => ({
			accepted: true,
			code: "cancel-acknowledged",
			lifecycle: life("cancel-acknowledged", m),
		})),
		settle: logged("settle", (m) => ({
			accepted: true,
			code: "settled",
			lifecycle: life("settled", m),
			outcome: outcome(admitted, m),
		})),
		acceptOfflineEvidence: logged("acceptOfflineEvidence", () => ({
			accepted: false,
			code: "not-current",
		})),
		revoke: async () => {
			calls.push("store.revoke");
			return [];
		},
		disconnect: async () => {
			calls.push("store.disconnect");
			return [];
		},
		expire: async () => {
			calls.push("store.expire");
			if (expiry.hold)
				await new Promise<void>((resolve) => {
					expiry.held.push(resolve);
				});
			return expiry.facts as CustomerHostedPostgresqlLifecycleFact[];
		},
		close: () => {
			calls.push("store.close");
			if (opts.hang === "store") return never();
		},
	};
	let onMessage: ((value: unknown) => void) | undefined;
	const transport: CustomerHostedPostgresqlTransportDriver = {
		protocolRevision: CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
		start: (callback) => {
			onMessage = callback;
		},
		send: async (_tenant, _endpoint, _epoch, message) => {
			calls.push(`transport.send:${message.kind}`);
			if (holds.send && message.kind === "claim-granted") await hold("send");
		},
		close: () => {
			calls.push("transport.close");
			if (opts.hang === "transport") return never();
		},
	};
	// The close stops the worker only after transport.close: a worker call before it is the late
	// work's own and is tagged, so the suite's close-call filter does not hide it.
	const workerCall = (call: string) =>
		calls.includes("transport.close") ? `worker.${call}` : `worker.${call}:before-close`;
	const workerDriver: CustomerHostedPostgresqlWorkerDriver = {
		execute: async () => {
			calls.push("driver.execute");
			if (holds.execute) await hold("execute");
			return { outcome: "succeeded", outcomeRefs: [{ kind: "artifact", id: "r" }], issueRefs: [] };
		},
		stop: () => {
			calls.push(workerCall("stop"));
			if (expiry.failStop) throw new Error("worker stop failed");
		},
		kill: () => {
			calls.push(workerCall("kill"));
		},
		close: () => {
			calls.push(workerCall("close"));
		},
	};
	const runtime = customerHostedPostgresqlRuntime(g, {
		inputs,
		approvedRunRequestNodes: [approvedRuns],
		// The suite's first input stands in front of the module's real release input.
		releaseNodes: opts.firstInput === undefined ? [releases] : [opts.firstInput as never, releases],
		enrollmentNodes: [enrollments],
		readinessNodes: [postures],
		expirySweepNodes: [sweeps],
		store,
		transport,
		trust: { verifyServer: () => true, verifyEnrollment: () => true },
		workerDriver,
		now: () => now,
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	const lifecycle: CustomerHostedPostgresqlLifecycleFact[] = [];
	spyWrites(runtime.lifecycle, lifecycle);
	let runs = 0;
	let ticks = 0;
	return {
		g,
		runtime,
		calls,
		holds,
		held,
		issues,
		lifecycle,
		expiry,
		/** The lease the store grants for the admitted run. */
		currentLease: () => lease(admitted),
		claim: () => onMessage?.(claimMessage),
		message: (value: unknown) => onMessage?.(value),
		/** One DATA on the expiry sweep input. */
		sweep: () => {
			ticks += 1;
			sweeps.set(ticks);
		},
		admitRun: () => {
			runs += 1;
			approvedRuns.set({ ...approved, runId: `run-${runs}` });
		},
		async ready() {
			inputs.set(input);
			releases.set(release);
			enrollments.set(enrollment);
			postures.set(readiness);
			await settle();
			this.admitRun();
			await settle();
		},
	};
}

const closeCall = (call: string) =>
	call.endsWith(".close") || call === "worker.stop" || call === "worker.kill";

async function build(opts: BuildOptions = {}): Promise<Built> {
	const f = fixture(opts);
	await f.ready();
	return {
		g: f.g,
		dispose: () => f.runtime.dispose(),
		memberId: "customerHostedPostgresql/issues",
		member: f.runtime.issues as Node<unknown>,
		issues: f.issues,
		calls: f.calls,
		closeCalls: () => f.calls.filter(closeCall),
		// An approved run reaches store.admit.
		lateInput: () => f.admitRun(),
		async inFlight() {
			// A granted claim whose customer workload is still running.
			f.holds.execute = true;
			f.claim();
			await settle();
			expect(f.calls).toContain("driver.execute");
			return { reply: () => f.held.execute?.() };
		},
		canceledMarks: () => f.issues.filter((issue) => issue.code === ABANDONED),
		provokeIssue() {
			f.message({ kind: "not-a-message" });
		},
		issueState: f.runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "customer-hosted-postgresql",
	build,
	notApplicable: {
		"run stopped within its bound":
			"no local run: a run executes on the customer's worker under a store lease, which the close does not end (a claim it will not grant is recorded as abandoned, an issue, not a canceled outcome)",
		"run answering once closing began":
			"no local run: a run executes on the customer's worker under a store lease, which the close does not end (a claim it will not grant is recorded as abandoned, an issue, not a canceled outcome)",
		"run failing once closing began":
			"no local run: a run executes on the customer's worker under a store lease, which the close does not end (a claim it will not grant is recorded as abandoned, an issue, not a canceled outcome)",
	},
});

describe("customer-hosted-postgresql: its own closing cases", () => {
	it("a claim whose store reply lands once closing began sends no grant, starts nothing, and names the abandoned lease before the release", async () => {
		const f = fixture();
		await f.ready();
		f.holds.claim = true;
		f.claim();
		await settle();
		expect(f.calls.at(-1)).toBe("store.claim");
		const disposing = f.runtime.dispose();
		const mark = f.calls.length;
		f.held.claim?.();
		await disposing;
		expect(f.calls.slice(mark).filter((call) => !closeCall(call))).toEqual([]);
		expect(f.issues).toEqual([expect.objectContaining({ code: ABANDONED, subjectId: "run-1" })]);
		expect(f.issues[0]?.message).toContain("lease-1");
		expect(f.g.find("customerHostedPostgresql/issues")).toBeUndefined();
	});

	it("the dispose waits for message handling: a grant whose send settles later still records the claim", async () => {
		const f = fixture();
		await f.ready();
		f.holds.send = true;
		f.claim();
		await settle();
		expect(f.calls.at(-1)).toBe("transport.send:claim-granted");
		const disposing = f.runtime.dispose();
		await settle();
		f.held.send?.();
		await disposing;
		expect(f.lifecycle.map((fact) => fact.state)).toEqual(["enrolled", "queued", "claimed"]);
		// The grant was sent, but no workload starts once closing has begun.
		expect(f.calls).not.toContain("driver.execute");
		expect(f.issues.map((issue) => issue.code)).toEqual([ABANDONED]);
	});

	it("a workload that ends after an expired bound makes no store call on the closed store", async () => {
		const f = fixture();
		await f.ready();
		f.holds.execute = true;
		f.claim();
		await settle();
		vi.useFakeTimers();
		try {
			const disposing = f.runtime.dispose().catch((error: unknown) => error);
			for (let k = 0; k < 20; k += 1) await vi.advanceTimersByTimeAsync(500);
			expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
		} finally {
			vi.useRealTimers();
		}
		expect(f.calls.filter(closeCall)).toEqual([
			"transport.close",
			"worker.stop",
			"worker.kill",
			"worker.close",
			"store.close",
		]);
		const mark = f.calls.length;
		f.held.execute?.();
		await settle();
		expect(f.calls.slice(mark)).toEqual([]);
		expect(f.issues.map((issue) => issue.code)).toEqual(["dispose-timed-out", ABANDONED]);
	});
});

describe("customer-hosted-postgresql: expiry facts (graphrefly-ts:D199 (2), (3))", () => {
	const INVALID = "customer-hosted-expiry-evidence-invalid";

	it("an expiry sweep records each valid fact, held or foreign, and names each invalid one", async () => {
		const f = fixture();
		await f.ready();
		f.holds.execute = true;
		f.claim();
		await settle();
		expect(f.calls).toContain("driver.execute");
		const held = f.currentLease();
		f.expiry.facts = [
			// The held lease, fenced wrongly: invalid.
			life("expired", { ...held, fencingToken: 5 }),
			// Another state than expired: invalid.
			life("settled", { ...held, fencingToken: 2 }),
			// The held lease, fenced by the expiry: recorded; the worker is stopped.
			life("expired", { ...held, fencingToken: 2 }),
			// A lease this runtime never granted: recorded as the store returned it.
			life("expired", { ...held, runId: "run-9", leaseId: "lease-9", fencingToken: 3 }),
		];
		const mark = f.calls.length;
		f.sweep();
		await settle();
		expect(
			f.lifecycle.filter((fact) => fact.state === "expired").map((fact) => fact.runId),
		).toEqual(["run-1", "run-9"]);
		expect(f.lifecycle.map((fact) => fact.state)).not.toContain("settled");
		expect(f.issues.map((issue) => issue.code)).toEqual([INVALID, INVALID]);
		expect(f.calls.slice(mark).filter((call) => call.startsWith("worker.stop"))).toHaveLength(1);
		f.held.execute?.();
		await f.runtime.dispose().catch(() => undefined);
	});

	it("an expiry for a lease this runtime never granted (an earlier process's after a restart, or another runtime's on the same table) is recorded, with no issue, and no worker is stopped", async () => {
		const f = fixture();
		await f.ready();
		f.expiry.facts = [
			life("expired", { ...f.currentLease(), runId: "run-9", leaseId: "lease-9", fencingToken: 3 }),
		];
		const mark = f.calls.length;
		f.sweep();
		await settle();
		expect(f.lifecycle.at(-1)).toMatchObject({
			state: "expired",
			runId: "run-9",
			leaseId: "lease-9",
		});
		expect(f.issues).toEqual([]);
		expect(f.calls.slice(mark)).toEqual(["store.expire"]);
		await f.runtime.dispose();
	});
});

describe("customer-hosted-postgresql: the expiry sweep input (graphrefly-ts:D207)", () => {
	const expiredRuns = (f: ReturnType<typeof fixture>) =>
		f.lifecycle.filter((fact) => fact.state === "expired").map((fact) => fact.runId);
	const foreign = (f: ReturnType<typeof fixture>, n: number) =>
		life("expired", {
			...f.currentLease(),
			runId: `run-${n}`,
			leaseId: `lease-${n}`,
			fencingToken: 3,
		});

	it("each DATA on the input asks the store to expire and records the facts it returns", async () => {
		const f = fixture();
		await f.ready();
		expect(f.calls).not.toContain("store.expire");
		f.expiry.facts = [foreign(f, 9)];
		f.sweep();
		await settle();
		expect(f.calls.filter((call) => call === "store.expire")).toHaveLength(1);
		expect(expiredRuns(f)).toEqual(["run-9"]);
		f.expiry.facts = [foreign(f, 10)];
		f.sweep();
		await settle();
		expect(expiredRuns(f)).toEqual(["run-9", "run-10"]);
		expect(f.issues).toEqual([]);
		await f.runtime.dispose();
	});

	it("DATA while a sweep runs ask for one more sweep after it, however many arrive", async () => {
		const f = fixture();
		await f.ready();
		f.expiry.hold = true;
		f.sweep();
		await settle();
		f.sweep();
		f.sweep();
		await settle();
		const expires = () => f.calls.filter((call) => call === "store.expire").length;
		expect(expires()).toBe(1);
		f.expiry.held.shift()?.();
		await settle();
		expect(expires()).toBe(2);
		f.expiry.held.shift()?.();
		await settle();
		expect(expires()).toBe(2);
		await f.runtime.dispose();
	});

	it("a worker stop that fails after an expiry writes an issue and loses none of the facts", async () => {
		const f = fixture();
		await f.ready();
		f.holds.execute = true;
		f.claim();
		await settle();
		f.expiry.failStop = true;
		f.expiry.facts = [life("expired", { ...f.currentLease(), fencingToken: 2 }), foreign(f, 9)];
		f.sweep();
		await settle();
		expect(expiredRuns(f)).toEqual(["run-1", "run-9"]);
		expect(f.issues.map((issue) => issue.code)).toEqual(["customer-hosted-expiry-driver-failed"]);
		f.expiry.failStop = false;
		f.held.execute?.();
		await f.runtime.dispose().catch(() => undefined);
	});

	it("the close waits for the sweep running, and a DATA once closing has begun starts none", async () => {
		const f = fixture();
		await f.ready();
		f.expiry.hold = true;
		f.sweep();
		await settle();
		const disposing = f.runtime.dispose();
		f.sweep();
		await settle();
		expect(f.calls).not.toContain("store.close");
		f.expiry.held.shift()?.();
		await disposing;
		expect(f.calls.filter((call) => call === "store.expire")).toHaveLength(1);
		expect(f.calls).toContain("store.close");
	});

	it("the runtime has no expire() method", async () => {
		const f = fixture();
		expect("expire" in f.runtime).toBe(false);
		await f.runtime.dispose();
	});
});
