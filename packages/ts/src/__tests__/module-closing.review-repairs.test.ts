/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS, repairs after the independent review at
 * 98b91f0a: in-flight work makes no transport call once closing has begun, a module's own write
 * is dropped once its close has reached the release (also when the release is refused), and
 * managed-cloud's expire() and redeliverPendingCancellations() are work the close waits for.
 */
import { describe, expect, it } from "vitest";
import {
	MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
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
	run,
	Store,
	Transport,
} from "./helpers/managed-cloud-fixtures.js";

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((r) => setImmediate(r));
};

class HeldStore extends Store {
	holdCancel = false;
	heldCancel?: () => void;
	holdHeartbeat = false;
	heldHeartbeat?: () => void;
	heldExpire?: () => void;
	log: string[] = [];
	override async persistCancellation() {
		if (this.holdCancel)
			await new Promise<void>((r) => {
				this.heldCancel = r;
			});
		return super.persistCancellation();
	}
	override async heartbeat(i: Parameters<Store["heartbeat"]>[0]) {
		if (this.holdHeartbeat)
			await new Promise<void>((r) => {
				this.heldHeartbeat = r;
			});
		return super.heartbeat(i);
	}
	override async expire() {
		this.log.push("store.expire");
		await new Promise<void>((r) => {
			this.heldExpire = r;
		});
		this.log.push("store.expire replied");
		return [{ ...lifecycle("expired"), fencingToken: 2 }];
	}
	override async close() {
		this.log.push("store.close");
	}
}

/** A runtime with one claimed lease; the closing bound is 30 ms. */
async function claimed(store: HeldStore) {
	const g = graph();
	const inputs = g.node([], null);
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
	const manifests = g.node<ManagedCloudPostgresqlManifest>([], null);
	const postures = g.node<ManagedCloudPostgresqlReadiness>([], null);
	const cancels = g.node<unknown>([], null);
	const transport = new Transport();
	transport.close = async () => {
		store.log.push("transport.close");
	};
	const runtime = managedCloudPostgresqlRuntime(g, {
		inputs: inputs as never,
		admittedRunRequests: [admitted],
		manifests: [manifests],
		readiness: [postures],
		cancellationRequests: [cancels as never],
		store,
		transport,
		authorizationRecheck: allowAuthorizationRecheckDriver(),
		now: () => 10,
		closeStepBoundMs: 30,
	});
	inputs.set(input());
	manifests.set(manifest());
	postures.set(readiness());
	admitted.set(run());
	await settle();
	transport.onMessage?.({
		kind: "claim",
		messageId: "message:claim:1",
		protocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
		workerId: "worker:1",
		sessionEpoch: "epoch:worker:1",
		environmentRevision: "environment-revision:1",
		deploymentRevision: "deployment:1",
		workerRevision: "worker-runtime:1",
		authAttestationRef: { kind: "attestation", id: "auth:1" },
	});
	await settle();
	return { g, runtime, transport, cancels };
}

const cancellation = {
	kind: "managed-cloud-postgresql-cancellation-requested",
	cancellationId: "cancel:1",
	...lease,
};

describe("review of 98b91f0a: managed-cloud late in-flight work", () => {
	it("a heartbeat whose store reply lands after its bound sends nothing on the closed transport", async () => {
		const store = new HeldStore();
		const { runtime, transport } = await claimed(store);
		store.holdHeartbeat = true;
		transport.onMessage?.({ kind: "heartbeat", messageId: "message:heartbeat:1", ...lease });
		await settle();
		const sent = transport.sent.length;
		await expect(runtime.dispose()).rejects.toMatchObject({ name: "DisposeTimedOutError" });
		store.heldHeartbeat?.();
		await settle();
		expect(transport.sent.slice(sent).map((m) => m.kind)).toEqual([]);
	});

	it("after a refused release, a late reply writes no state and sends nothing", async () => {
		const store = new HeldStore();
		const { runtime, transport } = await claimed(store);
		const states: string[] = [];
		const hold = runtime.lifecycle.subscribe((msgs) => {
			for (const m of msgs as unknown as [string, { state?: string }][])
				if (m[0] === "DATA") states.push(m[1].state ?? "");
		});
		store.holdHeartbeat = true;
		transport.onMessage?.({ kind: "heartbeat", messageId: "message:heartbeat:1", ...lease });
		await settle();
		await expect(runtime.dispose()).rejects.toMatchObject({ name: "ReleaseRefusedError" });
		const written = states.length;
		const sent = transport.sent.length;
		store.heldHeartbeat?.();
		await settle();
		expect(states.slice(written)).toEqual([]);
		expect(transport.sent.slice(sent)).toEqual([]);
		hold();
		await runtime.dispose();
	});

	it("dispose waits for an expire() in flight; its late reply neither throws nor writes", async () => {
		const store = new HeldStore();
		const { runtime } = await claimed(store);
		const expiring = runtime.expire().then(
			() => "resolved",
			(error: Error) => `rejected: ${error.message}`,
		);
		await settle();
		const disposing = runtime.dispose().then(
			() => "resolved",
			(error: Error) => error.name,
		);
		await settle();
		store.heldExpire?.();
		expect(await expiring).toBe("resolved");
		expect(await disposing).toBe("resolved");
		expect(store.log).toEqual([
			"store.expire",
			"store.expire replied",
			"transport.close",
			"store.close",
		]);
	});

	it("redeliverPendingCancellations() sends a pending cancel before closing, and nothing once closing has begun", async () => {
		const store = new HeldStore();
		const { runtime, transport, cancels } = await claimed(store);
		cancels.set(cancellation);
		await settle();
		let sent = transport.sent.length;
		await runtime.redeliverPendingCancellations();
		expect(transport.sent.slice(sent).map((m) => m.kind)).toEqual(["cancel"]);
		sent = transport.sent.length;
		const disposing = runtime.dispose();
		await runtime.redeliverPendingCancellations();
		expect(transport.sent.slice(sent)).toEqual([]);
		await disposing;
	});
});

class HeldClaim extends HeldStore {
	holdClaim = false;
	heldClaim?: () => void;
	patch: Record<string, unknown> = {};
	dropLifecycle = false;
	lifecycleState?: string;
	override async claim(): ReturnType<Store["claim"]> {
		if (this.holdClaim)
			await new Promise<void>((r) => {
				this.heldClaim = r;
			});
		const result = await super.claim();
		// A claim held for the close gets its own lease (lease:2), distinct from the granted one.
		if (!this.holdClaim) return result;
		return {
			...result,
			lifecycle: this.dropLifecycle
				? undefined
				: {
						...result.lifecycle,
						leaseId: "lease:2",
						...(this.lifecycleState === undefined ? {} : { state: this.lifecycleState }),
					},
			lease: { ...result.lease, leaseId: "lease:2", ...this.patch },
		} as unknown as Awaited<ReturnType<Store["claim"]>>;
	}
}

const claimMessage = (messageId: string) => ({
	kind: "claim",
	messageId,
	protocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	workerId: "worker:1",
	sessionEpoch: "epoch:worker:1",
	environmentRevision: "environment-revision:1",
	deploymentRevision: "deployment:1",
	workerRevision: "worker-runtime:1",
	authAttestationRef: { kind: "attestation", id: "auth:1" },
});

/**
 * Review of d4f69db4 and the user's choice of 2026-12-01 (graphrefly-ts:D195 (4), "When closing
 * begins"): every module stops sending when closing begins. Work already running may finish its
 * store call and record the result; what the store commits that the runtime no longer acts on is
 * recorded, not dropped.
 */
describe("D195 (4): sends stop when closing begins; committed results are recorded", () => {
	it("a heartbeat whose store reply lands inside the wait is recorded but not answered", async () => {
		const store = new HeldStore();
		const { runtime, transport } = await claimed(store);
		const facts: { state: string }[] = [];
		spyWrites(runtime.lifecycle as unknown as Node<{ state: string }>, facts);
		store.holdHeartbeat = true;
		transport.onMessage?.({ kind: "heartbeat", messageId: "message:heartbeat:1", ...lease });
		await settle();
		const sent = transport.sent.length;
		const disposing = runtime.dispose();
		await settle();
		store.heldHeartbeat?.();
		await disposing;
		expect(transport.sent.slice(sent)).toEqual([]);
		expect(facts.map((f) => f.state)).toContain("heartbeat-current");
	});

	it("a cancellation persisted once closing began is not sent and not called dispatched", async () => {
		const store = new HeldStore();
		const { runtime, transport, cancels } = await claimed(store);
		const postures: { state: string }[] = [];
		spyWrites(runtime.cancellations as unknown as Node<{ state: string }>, postures);
		store.holdCancel = true;
		cancels.set(cancellation);
		await settle();
		const sent = transport.sent.length;
		const disposing = runtime.dispose();
		await settle();
		store.heldCancel?.();
		await disposing;
		expect(transport.sent.slice(sent)).toEqual([]);
		expect(postures.map((p) => p.state)).toEqual(["persisted-pending"]);
	});

	it("a lease the store claims once closing began is recorded as abandoned; no grant is sent", async () => {
		const store = new HeldClaim();
		const { runtime, transport } = await claimed(store);
		const issues: { code: string }[] = [];
		spyWrites(runtime.issues as unknown as Node<{ code: string }>, issues);
		store.holdClaim = true;
		transport.onMessage?.(claimMessage("message:claim:2"));
		await settle();
		const sent = transport.sent.length;
		const disposing = runtime.dispose();
		await settle();
		store.heldClaim?.();
		await disposing;
		expect(transport.sent.slice(sent)).toEqual([]);
		expect(issues.map((i) => i.code)).toEqual(["managed-cloud-lease-abandoned-on-close"]);
		// It names the lease the store claimed for this claim, not the one granted earlier.
		expect(issues.map((i) => (i as { metadata?: { leaseId?: string } }).metadata?.leaseId)).toEqual(
			["lease:2"],
		);
	});

	for (const fault of [
		"a lease that does not match its claim",
		"no claimed lifecycle evidence",
		"lifecycle evidence that is not a claim",
	])
		it(`a claim with ${fault}, landing once closing began, is a driver failure as when open`, async () => {
			const store = new HeldClaim();
			if (fault.startsWith("a lease")) store.patch = { workerId: "worker:OTHER" };
			else if (fault.startsWith("no")) store.dropLifecycle = true;
			else store.lifecycleState = "heartbeat-current";
			const { runtime, transport } = await claimed(store);
			const issues: { code: string }[] = [];
			spyWrites(runtime.issues as unknown as Node<{ code: string }>, issues);
			store.holdClaim = true;
			transport.onMessage?.(claimMessage("message:claim:2"));
			await settle();
			const disposing = runtime.dispose();
			await settle();
			store.heldClaim?.();
			await disposing;
			expect(issues.map((i) => i.code)).toEqual(["managed-cloud-worker-driver-failed"]);
		});

	for (const failed of [false, true])
		it(`a claim rejection the store ${failed ? "fails" : "commits"} once closing began is recorded; no reply is sent`, async () => {
			class HeldReject extends HeldStore {
				heldReject?: () => void;
				override async rejectClaim(
					...args: Parameters<Store["rejectClaim"]>
				): ReturnType<Store["rejectClaim"]> {
					await new Promise<void>((r) => {
						this.heldReject = r;
					});
					if (failed)
						return { accepted: false, code: "reject-cas-failed" } as unknown as Awaited<
							ReturnType<Store["rejectClaim"]>
						>;
					return super.rejectClaim(...args);
				}
			}
			const store = new HeldReject();
			const g = graph();
			const inputs = g.node([], null);
			const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
			const manifests = g.node<ManagedCloudPostgresqlManifest>([], null);
			const postures = g.node<ManagedCloudPostgresqlReadiness>([], null);
			const transport = new Transport();
			const allow = allowAuthorizationRecheckDriver();
			const runtime = managedCloudPostgresqlRuntime(g, {
				inputs: inputs as never,
				admittedRunRequests: [admitted],
				manifests: [manifests],
				readiness: [postures],
				store,
				transport,
				authorizationRecheck: {
					...allow,
					async authorizeClaim(request) {
						return { ...(await allow.authorizeClaim(request)), state: "denied" };
					},
				},
				now: () => 10,
			});
			const facts: { state: string }[] = [];
			spyWrites(runtime.lifecycle as unknown as Node<{ state: string }>, facts);
			const issues: { code: string }[] = [];
			spyWrites(runtime.issues as unknown as Node<{ code: string }>, issues);
			inputs.set(input());
			manifests.set(manifest());
			postures.set(readiness());
			admitted.set(run());
			await settle();
			transport.onMessage?.(claimMessage("message:claim:1"));
			await settle();
			expect(store.heldReject).toBeDefined();
			const sent = transport.sent.length;
			const disposing = runtime.dispose();
			await settle();
			store.heldReject?.();
			await disposing;
			expect(transport.sent.slice(sent)).toEqual([]);
			if (failed) {
				// The lease stays claimed and is never granted: it is recorded as abandoned.
				expect(issues.map((i) => i.code)).toEqual([
					"managed-cloud-lease-abandoned-on-close",
					"reject-cas-failed",
				]);
			} else {
				expect(facts.map((f) => f.state)).toContain("rejected");
				expect(issues.length).toBe(1);
				expect(issues[0]?.code).not.toBe("managed-cloud-lease-abandoned-on-close");
			}
		});

	it("an expire() reply with one bad fact records the valid one, writes one issue for the bad one and rejects, open or closing", async () => {
		for (const closingFirst of [false, true]) {
			class BadExpire extends HeldStore {
				override async expire() {
					this.log.push("store.expire");
					await new Promise<void>((r) => {
						this.heldExpire = r;
					});
					// The valid fact comes first: checking all facts before recording any would lose it.
					return [
						{ ...lifecycle("expired"), fencingToken: 2 },
						{ ...lifecycle("expired"), runId: "run:9", fencingToken: 2 },
					];
				}
			}
			const store = new BadExpire();
			const { runtime } = await claimed(store);
			const facts: { state: string }[] = [];
			spyWrites(runtime.lifecycle as unknown as Node<{ state: string }>, facts);
			const issues: { code: string }[] = [];
			spyWrites(runtime.issues as unknown as Node<{ code: string }>, issues);
			const expiring = runtime.expire().then(
				() => "resolved",
				() => "rejected",
			);
			await settle();
			const disposing = closingFirst ? runtime.dispose() : undefined;
			await settle();
			store.heldExpire?.();
			expect(await expiring, `closing=${closingFirst}`).toBe("rejected");
			expect(facts.filter((f) => f.state === "expired").length, `closing=${closingFirst}`).toBe(1);
			expect(
				issues.map((i) => i.code),
				`closing=${closingFirst}`,
			).toEqual(["managed-cloud-expiry-evidence-invalid"]);
			await (disposing ?? runtime.dispose());
		}
	});

	it("an expire() whose store reply lands inside the wait records the expiry", async () => {
		const store = new HeldStore();
		const { runtime } = await claimed(store);
		const facts: { state: string }[] = [];
		spyWrites(runtime.lifecycle as unknown as Node<{ state: string }>, facts);
		const expiring = runtime.expire();
		await settle();
		const disposing = runtime.dispose();
		await settle();
		store.heldExpire?.();
		await expiring;
		await disposing;
		expect(facts.map((f) => f.state)).toContain("expired");
	});
});
