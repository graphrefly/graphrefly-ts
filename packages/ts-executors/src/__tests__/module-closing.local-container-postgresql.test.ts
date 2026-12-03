/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * local-container-postgresql, and the module's own closing tests (a run's termination waits its
 * stop grace only while the run has not settled; a late driver reply after the dispose's abort
 * creates and starts nothing, and a container it created is removed).
 */

import type { Node } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import { graph } from "@graphrefly/ts/graph";
import type {
	ExecutorOutcome,
	ToolProviderAdapterRunRequested,
} from "@graphrefly/ts/orchestration";
import { describe, expect, it, vi } from "vitest";
import {
	LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
	type LocalContainerPostgresqlDriver,
	type LocalContainerPostgresqlManifest,
	type LocalContainerPostgresqlReadiness,
	localContainerPostgresqlRuntime,
} from "../local-container-postgresql.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";
import {
	input,
	manifest,
	readiness,
	run,
	settle,
} from "./helpers/local-container-postgresql-fixtures.js";

const turns = async (n = 5) => {
	for (let k = 0; k < n; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

/** A held driver reply: `hold()` makes the next call wait; `release()` answers it (and later ones). */
function gate() {
	let held = false;
	let answer: (() => void) | undefined;
	return {
		hold() {
			held = true;
		},
		release() {
			held = false;
			answer?.();
		},
		async wait() {
			if (held)
				await new Promise<void>((resolve) => {
					answer = resolve;
				});
		},
	};
}

const CLOSE_CALLS = new Set(["driver.stop", "driver.kill", "driver.remove", "driver.cleanup"]);

function loggedDriver(calls: string[]) {
	const prepare = gate();
	const create = gate();
	const kill = gate();
	const cleanup = gate();
	const waiting = gate();
	const failures = { cleanup: false, wait: false };
	const driver: LocalContainerPostgresqlDriver = {
		compatibility: LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
		async prepare() {
			calls.push("driver.prepare");
			await prepare.wait();
		},
		async create() {
			calls.push("driver.create");
			await create.wait();
			return {};
		},
		start() {
			calls.push("driver.start");
		},
		async wait() {
			calls.push("driver.wait");
			await waiting.wait();
			if (failures.wait) throw Object.assign(new Error("wait failed"), { name: "WaitFailedError" });
			return { columns: [], rows: [] };
		},
		stop() {
			calls.push("driver.stop");
		},
		async kill() {
			calls.push("driver.kill");
			await kill.wait();
		},
		remove() {
			calls.push("driver.remove");
		},
		async cleanup() {
			calls.push("driver.cleanup");
			await cleanup.wait();
			if (failures.cleanup) throw new Error("cleanup failure");
		},
	};
	return { driver, prepare, create, kill, cleanup, waiting, failures };
}

interface ContainerBuilt extends Built {
	/** Requests a user cancellation of run:1 and admits it. */
	userCancel(): Promise<void>;
	readonly waitGate: ReturnType<typeof gate>;
	/** Makes the held wait fail when released. */
	failWait(): void;
	readonly killGate: ReturnType<typeof gate>;
	readonly outcomes: ExecutorOutcome[];
	readonly statuses: { status: string }[];
	readonly cleanupGate: ReturnType<typeof gate>;
	admit(): void;
}

async function build(
	opts: BuildOptions & { closeStepBoundMs?: number } = {},
): Promise<ContainerBuilt> {
	const g = graph();
	const calls: string[] = [];
	const { driver, prepare, kill, cleanup, waiting, failures } = loggedDriver(calls);
	const inputs = g.node([], null, { name: "inputs" });
	const manifests = g.node<LocalContainerPostgresqlManifest>([], null, { name: "manifests" });
	const postures = g.node<LocalContainerPostgresqlReadiness>([], null, { name: "postures" });
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null, { name: "admitted" });
	const cancels = g.node<unknown>([], null, { name: "cancels" });
	const decisions = g.node<unknown>([], null, { name: "decisions" });
	const runtime = localContainerPostgresqlRuntime(g, {
		cancellationRequests: [cancels as never],
		cancellationDecisions: [decisions as never],
		name: "container",
		inputs: (opts.firstInput ?? inputs) as never,
		admittedRunRequests: [admitted],
		manifests: [manifests],
		readiness: [postures],
		driver,
		now: () => 10,
		...(opts.closeStepBoundMs === undefined ? {} : { closeStepBoundMs: opts.closeStepBoundMs }),
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	const outcomes: ExecutorOutcome[] = [];
	spyWrites(runtime.outcomes, outcomes);
	const statuses: { status: string }[] = [];
	spyWrites(runtime.runStatus as Node<{ status: string }>, statuses);
	inputs.set(input());
	manifests.set(manifest());
	postures.set(readiness());
	await settle();
	let admittedOnce = false;
	return {
		g,
		outcomes,
		statuses,
		cleanupGate: cleanup,
		admit: () => admitted.set(run()),
		waitGate: waiting,
		failWait: () => {
			failures.wait = true;
		},
		killGate: kill,
		async userCancel() {
			const proposals: { proposalId: string }[] = [];
			const stop = runtime.cancellationProposals.subscribe((msgs) => {
				for (const m of msgs) if (m[0] === "DATA") proposals.push(m[1] as { proposalId: string });
			});
			cancels.set({
				kind: "local-container-postgresql-cancellation-requested",
				cancellationId: "cancel:1",
				runId: "run:1",
				attempt: 1,
				environmentRevision: "environment-revision:1",
				manifestFingerprint: "fingerprint:pg:1",
				sessionEpoch: "epoch:1",
			});
			await settle();
			stop();
			decisions.set({
				kind: "local-container-postgresql-cancellation-decision",
				decisionId: "decision:1",
				proposalId: proposals[0]!.proposalId,
				outcome: "admit",
			});
			await settle();
		},
		async answeredInFlight() {
			// The container runs; its wait answers after the close's stop (the kill is held so the
			// close's stop grace cannot settle the run before the answer).
			waiting.hold();
			kill.hold();
			admittedOnce = true;
			admitted.set(run());
			await settle();
			if (!calls.includes("driver.wait")) throw new Error("the wait did not start");
			// The wait answers first; the held kill ends a turn later.
			const answer = (fail: boolean) => {
				failures.wait = fail;
				waiting.release();
				setImmediate(() => kill.release());
			};
			return {
				reply: () => answer(false),
				failReply: () => answer(true),
				failErrorType: "WaitFailedError",
			};
		},
		allOutcomes: () => outcomes,
		dispose: () => runtime.dispose(),
		memberId: "container/issues",
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		closeCalls: () => calls.filter((call) => CLOSE_CALLS.has(call)),
		lateInput() {
			// An admitted run reaches driver.prepare; a second one for the same run would be refused.
			if (admittedOnce) return;
			admittedOnce = true;
			admitted.set(run());
		},
		async inFlight() {
			// The run waits on its prepare reply, and its termination on the kill reply.
			prepare.hold();
			kill.hold();
			admittedOnce = true;
			admitted.set(run());
			await settle();
			return {
				reply() {
					prepare.release();
					kill.release();
				},
			};
		},
		canceledMarks: () => [
			...outcomes.filter((outcome) => outcome.kind === "canceled"),
			...statuses.filter((status) => status.status === "canceled"),
		],
		canceledRuns: () => ({
			outcomes: outcomes.filter((outcome) => outcome.kind === "canceled"),
			statuses: statuses.filter((status) => status.status === "canceled"),
		}),
		async provokeIssue() {
			// An invalid manifest (an issue written in an input's sink), then a run whose cleanup
			// fails (an issue written by the run's async work).
			manifests.set({ ...manifest(), stopGraceMs: -1 });
			failures.cleanup = true;
			admittedOnce = true;
			admitted.set(run());
			await settle();
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "local-container-postgresql",
	build,
	notApplicable: {
		"hung transport":
			"no transport: the module has no transport to close, and its driver has no module-level close (each run's stop, kill, remove and cleanup is the bounded in-flight wait)",
		"hung store":
			"no store: the module keeps no store to close, and its driver has no module-level close (each run's stop, kill, remove and cleanup is the bounded in-flight wait)",
	},
});

function runtimeWith(driver: LocalContainerPostgresqlDriver, stopGraceMs?: number) {
	const g = graph();
	const inputs = g.node([], null);
	const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
	const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
	const runtime = localContainerPostgresqlRuntime(g, {
		name: "container",
		inputs: inputs as never,
		admittedRunRequests: [admitted],
		manifests: [manifests],
		readiness: [postures],
		driver,
		now: () => 10,
	});
	const start = async () => {
		inputs.set(input());
		manifests.set(manifest(stopGraceMs === undefined ? {} : { stopGraceMs }));
		postures.set(readiness());
		admitted.set(run());
		await settle();
	};
	return { g, runtime, start };
}

describe("local-container-postgresql: a run's termination", () => {
	it("goes on to cleanup as soon as the run has settled, without waiting the full stop grace", async () => {
		const calls: string[] = [];
		const { driver } = loggedDriver(calls);
		// The container exits on the stop request: wait rejects once the run's signal aborts.
		const f = runtimeWith(
			{
				...driver,
				wait(_binding, context) {
					calls.push("driver.wait");
					return new Promise((_resolve, reject) => {
						context.signal.addEventListener("abort", () => reject(new Error("stopped")), {
							once: true,
						});
					});
				},
			},
			30_000,
		);
		await f.start();
		vi.useFakeTimers();
		try {
			let ended = false;
			const disposing = f.runtime.dispose().then(
				() => {
					ended = true;
				},
				() => {
					ended = true;
				},
			);
			await vi.advanceTimersByTimeAsync(100);
			// The run settled on the stop request: no kill, and the close ended long before the grace.
			expect(ended).toBe(true);
			expect(calls.filter((call) => call === "driver.kill")).toEqual([]);
			expect(calls.filter((call) => call === "driver.cleanup")).toEqual(["driver.cleanup"]);
			await disposing;
		} finally {
			vi.useRealTimers();
		}
	});

	it("waits the full stop grace while the run has not settled, then kills", async () => {
		const calls: string[] = [];
		const { driver } = loggedDriver(calls);
		const f = runtimeWith({ ...driver, wait: () => new Promise(() => {}) }, 1_000);
		await f.start();
		vi.useFakeTimers();
		try {
			const disposing = f.runtime.dispose();
			await vi.advanceTimersByTimeAsync(900);
			expect(calls).not.toContain("driver.kill");
			await vi.advanceTimersByTimeAsync(200);
			expect(calls).toContain("driver.kill");
			await disposing;
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("local-container-postgresql: a late driver reply after the dispose's abort", () => {
	it("a late prepare reply creates and starts nothing", async () => {
		const calls: string[] = [];
		const { driver, prepare } = loggedDriver(calls);
		prepare.hold();
		const f = runtimeWith(driver);
		await f.start();
		await f.runtime.dispose();
		prepare.release();
		await turns();
		expect(calls).not.toContain("driver.create");
		expect(calls).not.toContain("driver.start");
	});

	it("a container created after the dispose's cleanup is removed, and never started", async () => {
		const calls: string[] = [];
		const { driver, create } = loggedDriver(calls);
		create.hold();
		const f = runtimeWith(driver);
		await f.start();
		expect(calls).toEqual(["driver.prepare", "driver.create"]);
		await f.runtime.dispose();
		const removesBefore = calls.filter((call) => call === "driver.remove").length;
		create.release();
		await turns();
		expect(calls).not.toContain("driver.start");
		expect(calls.filter((call) => call === "driver.remove").length).toBe(removesBefore + 1);
	});

	it("a container created during the stop grace is removed by the termination, and never started", async () => {
		const calls: string[] = [];
		const { driver, create } = loggedDriver(calls);
		create.hold();
		const f = runtimeWith(driver, 1_000);
		await f.start();
		vi.useFakeTimers();
		try {
			const disposing = f.runtime.dispose();
			await vi.advanceTimersByTimeAsync(100);
			create.release();
			await vi.advanceTimersByTimeAsync(1_000);
			await disposing;
		} finally {
			vi.useRealTimers();
		}
		await turns();
		expect(calls).not.toContain("driver.start");
		expect(calls.filter((call) => call === "driver.remove")).toEqual(["driver.remove"]);
	});
});

it("local-container-postgresql: a run whose container exited before closing began keeps its own outcome (D199 (1))", async () => {
	const built = await build();
	built.cleanupGate.hold();
	built.admit();
	await turns();
	expect(built.calls).toContain("driver.wait");
	expect(built.calls.at(-1)).toBe("driver.cleanup");
	const disposing = built.dispose();
	await turns();
	built.cleanupGate.release();
	await disposing;
	expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
	expect(built.statuses.map((status) => status.status)).not.toContain("canceled");
	// The close did not stop a container that had already exited.
	expect(built.calls).not.toContain("driver.stop");
});

it("local-container-postgresql: a run whose container exited before closing began, with a cleanup past the bound, is still recorded once (D199 (1))", async () => {
	const built = await build({ closeStepBoundMs: 30 });
	built.cleanupGate.hold();
	built.admit();
	await turns();
	expect(built.calls.at(-1)).toBe("driver.cleanup");
	const result = await Promise.resolve(built.dispose()).then(
		() => "resolved",
		(error: { name?: string }) => error.name,
	);
	expect(result).toBe("DisposeTimedOutError");
	// The driver answered before closing began: that answer is the run's one outcome.
	expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
	expect(built.statuses.filter((status) => status.status !== "started")).toEqual([
		expect.objectContaining({ status: "result" }),
	]);
	built.cleanupGate.release();
	await turns();
	expect(built.outcomes).toHaveLength(1);
});

it("local-container-postgresql: a user cancellation admitted before closing keeps its own reason; the close does not rename it (D199 (1))", async () => {
	const built = await build();
	built.waitGate.hold();
	built.killGate.hold();
	built.admit();
	await turns();
	expect(built.calls).toContain("driver.wait");
	await built.userCancel();
	expect(built.calls).toContain("driver.stop");
	const disposing = built.dispose();
	await turns();
	// The stopped container's wait fails: the user's cancellation, not the close, stopped it.
	built.failWait();
	built.waitGate.release();
	setImmediate(() => built.killGate.release());
	await disposing;
	// The record names the kind of the wait's error (graphrefly-ts:D201 (2)).
	expect(built.outcomes).toEqual([
		expect.objectContaining({
			kind: "canceled",
			reason: "admitted-user-cancellation",
			metadata: expect.objectContaining({ errorType: "WaitFailedError" }),
		}),
	]);
});

describe("local-container-postgresql: errorType only for a driver error once the run was aborted (graphrefly-ts:D201 (2))", () => {
	const errorTypes = (outcomes: ExecutorOutcome[]) =>
		outcomes.map((outcome) => ({
			kind: outcome.kind,
			errorType: (outcome as { metadata?: Record<string, unknown> }).metadata?.errorType,
		}));

	it("a close that stops the run between driver calls: canceled, with no errorType (the module's own abort is no driver error)", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const disposing = Promise.resolve(built.dispose()).catch((error: unknown) => error);
		await turns();
		work.reply();
		await disposing;
		expect(errorTypes(built.outcomes)).toEqual([{ kind: "canceled", errorType: undefined }]);
	});

	it("a user cancellation that stops the run between driver calls: canceled, with no errorType", async () => {
		const built = await build();
		const work = await built.inFlight!();
		await built.userCancel();
		work.reply();
		await turns(20);
		expect(errorTypes(built.outcomes)).toEqual([{ kind: "canceled", errorType: undefined }]);
		await Promise.resolve(built.dispose()).catch(() => undefined);
	});

	it("a wait that failed before any abort, then a user cancellation admitted during cleanup: no errorType", async () => {
		const built = await build();
		built.waitGate.hold();
		built.cleanupGate.hold();
		built.admit();
		await turns();
		built.failWait();
		built.waitGate.release();
		await turns();
		await built.userCancel();
		built.cleanupGate.release();
		await turns(20);
		expect(errorTypes(built.outcomes)).toEqual([{ kind: "canceled", errorType: undefined }]);
		await Promise.resolve(built.dispose()).catch(() => undefined);
	});
});
