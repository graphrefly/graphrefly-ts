/**
 * graphrefly-ts:D817-KERNEL-REPORT-TS re-review repairs for the managed-cloud and customer-hosted
 * runtimes, moved here from @graphrefly/ts's d817-review-repairs.test.ts with the runtimes
 * (graphrefly-ts:EXECUTORS-PACKAGE-SPLIT-TS): a module's late work after its dispose's release drops
 * its write, and a holder's write to a released module's ended state is still refused.
 */
import { type Graph, graph, type Message, type Node, type StateNode } from "@graphrefly/ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
	CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
	CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
	customerHostedPostgresqlRuntime,
} from "../customer-hosted-postgresql.js";
import {
	MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
	MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
	MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
	managedCloudPostgresqlRuntime,
} from "../managed-cloud-postgresql.js";

type Msgs = readonly Message[];
const record = (node: Node<unknown>): Msgs[] => {
	const seen: Msgs[] = [];
	node.subscribe((msgs) => seen.push(msgs));
	return seen;
};
const flat = (seen: Msgs[]): Message[] => seen.flat();
const datas = (seen: Msgs[]): unknown[] =>
	flat(seen)
		.filter((m) => m[0] === "DATA")
		.map((m) => m[1]);
const ids = (g: Graph): string[] => g.describe().map((d) => d.id);

describe("re-review repairs", () => {
	const ENDED = /this node has ended \(R-terminals\)/;
	/** Unhandled rejections seen while `run` runs and for a few turns after it. */
	const unhandled = async (run: () => Promise<void>): Promise<unknown[]> => {
		const seen: unknown[] = [];
		const listener = (reason: unknown) => seen.push(reason);
		process.on("unhandledRejection", listener);
		try {
			await run();
			for (let k = 0; k < 3; k += 1) await new Promise((r) => setTimeout(r, 5));
		} finally {
			process.off("unhandledRejection", listener);
		}
		return seen;
	};
	afterEach(() => {
		vi.useRealTimers();
	});

	it("managed-cloud: work that ends after the dispose's release drops its write", async () => {
		const g = graph();
		let failStart: (error: unknown) => void = () => {};
		const runtime = managedCloudPostgresqlRuntime(g, {
			expirySweeps: [],
			cancellationRedeliveries: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			admittedRunRequests: [g.node([], null, { name: "admitted" }) as never],
			manifests: [g.node([], null, { name: "manifests" }) as never],
			readiness: [g.node([], null, { name: "readiness" }) as never],
			store: {
				compatibility: MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
				schemaRevision: MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
				start: () =>
					new Promise<void>((_resolve, reject) => {
						failStart = reject;
					}),
				send() {},
				close() {},
			} as never,
			authorizationRecheck: { compatibility: MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY } as never,
		});
		const seen = await unhandled(async () => {
			// The dispose waits on the pending start at most 5 s, then releases the group and
			// reports the expired bound (graphrefly-ts:D195 (2)).
			vi.useFakeTimers();
			const disposing = runtime.dispose().catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(5_001);
			expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
			vi.useRealTimers();
			expect(ids(g).some((id) => id.endsWith("/issues"))).toBe(false);
			failStart(new TypeError("Control-store late failure"));
		});
		expect(seen).toEqual([]);
		// The release ended the issues state; the late failure wrote nothing to it: its last value is
		// the timed-out issue the close wrote before the release.
		const issues = record(runtime.issues as Node<unknown>);
		expect(datas(issues)).toEqual([expect.objectContaining({ code: "dispose-timed-out" })]);
		expect(flat(issues).at(-1)?.[0]).toBe("COMPLETE");
	});

	it("customer-hosted: a transport start that fails after the release drops its issue", async () => {
		const g = graph();
		let failStart: (error: unknown) => void = () => {};
		const runtime = customerHostedPostgresqlRuntime(g, {
			expirySweepNodes: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			approvedRunRequestNodes: [],
			releaseNodes: [],
			enrollmentNodes: [],
			readinessNodes: [],
			store: {
				compatibility: CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
				schemaRevision: CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
				start: () =>
					new Promise<void>((_resolve, reject) => {
						failStart = reject;
					}),
				send() {},
				close() {},
			} as never,
			trust: {} as never,
			workerDriver: {} as never,
		});
		const seen = await unhandled(async () => {
			// The dispose waits on the pending start at most 5 s, then releases the group and
			// reports the expired bound (graphrefly-ts:D195 (2)).
			vi.useFakeTimers();
			const disposing = runtime.dispose().catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(5_001);
			expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
			vi.useRealTimers();
			expect(ids(g).some((id) => id.endsWith("/issues"))).toBe(false);
			failStart(new Error("late transport failure"));
		});
		expect(seen).toEqual([]);
		// The late failure wrote nothing: the issues state's last value is the timed-out issue the
		// close wrote before the release.
		const issues = record(runtime.issues as Node<unknown>);
		expect(datas(issues)).toEqual([expect.objectContaining({ code: "dispose-timed-out" })]);
		expect(flat(issues).at(-1)?.[0]).toBe("COMPLETE");
	});

	it("a holder's write to a released module's ended state is still refused", async () => {
		const g = graph();
		const runtime = customerHostedPostgresqlRuntime(g, {
			expirySweepNodes: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			approvedRunRequestNodes: [],
			releaseNodes: [],
			enrollmentNodes: [],
			readinessNodes: [],
			store: {
				compatibility: CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
				schemaRevision: CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
				start() {},
				close() {},
			} as never,
			trust: {} as never,
			workerDriver: {} as never,
		});
		await runtime.dispose();
		expect(() =>
			(runtime.issues as StateNode<unknown>).set({ code: "x", message: "x", severity: "error" }),
		).toThrow(ENDED);
	});
});
