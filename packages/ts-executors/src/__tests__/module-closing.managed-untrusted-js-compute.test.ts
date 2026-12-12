/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * managed-untrusted-js-compute. The module has no transport and no store: its external resources
 * are the sandboxes its driver allocates, killed and then destroyed when it closes. The suite's
 * "transport" is the sandbox kill (the close's first external step); a hung destroy, the second,
 * is tested on its own below.
 */

import type { Node, Timers } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import { graph } from "@graphrefly/ts/graph";
import type {
	ExecutorOutcome,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
	ToolProviderAdapterRunStatus,
} from "@graphrefly/ts/orchestration";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MANAGED_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
	type ManagedUntrustedJsComputeArguments,
	type ManagedUntrustedJsComputeCleanupStatus,
	type ManagedUntrustedJsComputeDriver,
	type ManagedUntrustedJsComputeManifest,
	type ManagedUntrustedJsComputeReadiness,
	managedUntrustedJsComputeRuntime,
} from "../managed-untrusted-js-compute.js";
import {
	type BuildOptions,
	type Built,
	closingSuite,
	spyWrites,
	stopping,
} from "./helpers/closing-suite.js";
import { manifest, nthRun, readiness } from "./helpers/managed-untrusted-js-compute-fixtures.js";
import { manualClock } from "./helpers/manual-clock.js";

const never = () => new Promise<never>(() => {});

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

interface Options extends BuildOptions {
	/** Makes the driver's destroy never settle (the close's second external step). */
	readonly hangDestroy?: boolean;
	/** The attempt's own limit. */
	readonly executionTimeoutMs?: number;
	/** The graph's own timers. */
	readonly timers?: Timers;
	/** The attempt's admitted cleanup deadline; 60 s unless named. */
	readonly cleanupTimeoutMs?: number;
}

/**
 * The driver logs each call with its run. Every allocation fence is unavailable, so the runtime
 * keeps cleanup ownership of a sandbox allocated late. A run never ends by itself.
 */
function driver(
	calls: string[],
	opts: Options,
	held: Map<string, () => void>,
): ManagedUntrustedJsComputeDriver {
	return {
		compatibility: MANAGED_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
		async createSandbox(context) {
			calls.push(`create:${context.runId}`);
			if (held.has(context.runId))
				await new Promise<void>((resolve) => held.set(context.runId, resolve));
			return {};
		},
		upload(_sandbox, context) {
			calls.push(`upload:${context.runId}`);
		},
		run(_sandbox, context) {
			calls.push(`run:${context.runId}`);
			return never();
		},
		async kill(_sandbox, context) {
			calls.push(`kill:${context.runId}`);
			if (opts.hang === "transport") await never();
		},
		async destroy(_sandbox, context): Promise<"succeeded"> {
			calls.push(`destroy:${context.runId}`);
			if (opts.hangDestroy === true) await never();
			return "succeeded";
		},
		fenceAllocation(context) {
			calls.push(`fence:${context.runId}`);
			throw new Error("allocation fence unavailable");
		},
	};
}

interface BuiltCompute extends Built {
	readonly cleanups: ManagedUntrustedJsComputeCleanupStatus[];
	readonly statuses: ToolProviderAdapterRunStatus[];
}

async function build(opts: Options = {}): Promise<BuiltCompute> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	const held = new Map<string, () => void>();
	const inputs = g.node<ToolProviderAdapterInput<ManagedUntrustedJsComputeArguments>>([], null, {
		name: "inputs",
	});
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null, { name: "admitted" });
	const manifests = g.node<ManagedUntrustedJsComputeManifest>([], null, { name: "manifests" });
	const postures = g.node<ManagedUntrustedJsComputeReadiness>([], null, { name: "postures" });
	const runtime = managedUntrustedJsComputeRuntime(g, {
		inputs: (opts.firstInput ?? stopping(inputs, opts.onInputStopped)) as never,
		admittedRunRequests: [admitted],
		manifests: [manifests],
		readiness: [postures],
		driver: driver(calls, opts, held),
		now: () => 10,
	});
	const issues: DataIssue[] = [];
	const outcomes: ExecutorOutcome[] = [];
	const statuses: ToolProviderAdapterRunStatus[] = [];
	const cleanups: ManagedUntrustedJsComputeCleanupStatus[] = [];
	spyWrites(runtime.issues, issues);
	spyWrites(runtime.outcomes, outcomes);
	spyWrites(runtime.runStatus, statuses);
	spyWrites(runtime.cleanup, cleanups);
	// The attempt's admitted cleanup deadline is past the close's 5 s step bound, so the bound is
	// what a hung driver call meets first.
	manifests.set(
		manifest({
			cleanupTimeoutMs: opts.cleanupTimeoutMs ?? 60_000,
			...(opts.executionTimeoutMs === undefined
				? {}
				: { executionTimeoutMs: opts.executionTimeoutMs }),
		}),
	);
	postures.set(readiness());
	// One attempt runs in its sandbox when the suite starts (an input the suite replaces has no
	// adapter input to admit it).
	if (opts.firstInput === undefined) {
		const first = nthRun(1);
		inputs.set(first.input);
		admitted.set(first.run);
		await settle();
	}
	let next = 2;
	const start = (hold: boolean) => {
		const attempt = nthRun(next);
		next += 1;
		if (hold) held.set(attempt.run.runId, () => {});
		inputs.set(attempt.input);
		admitted.set(attempt.run);
		return attempt.run.runId;
	};
	return {
		g,
		dispose: () => runtime.dispose(),
		memberId: "managedUntrustedJsCompute/issues",
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		cleanups,
		statuses,
		closeCalls: () => calls.filter((call) => /^(kill|destroy|fence):/.test(call)),
		lateInput() {
			start(false);
		},
		async inFlight() {
			// An attempt whose sandbox allocation waits on the driver's reply.
			const runId = start(true);
			await settle();
			return { reply: () => held.get(runId)?.() };
		},
		allOutcomes: () => outcomes,
		canceledMarks: () => outcomes.filter((outcome) => outcome.kind === "canceled"),
		canceledRuns: () => ({
			outcomes: outcomes.filter((outcome) => outcome.kind === "canceled"),
			statuses: statuses.filter((status) => status.status === "canceled"),
		}),
		provokeIssue() {
			manifests.set({ kind: "not-a-manifest" } as never);
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

const STOPS_WAITING =
	"the close kills the attempt's sandbox and stops waiting for its driver when closing begins, so a later driver answer is not observed: the attempt ends canceled then (or with its timeout when that fired first)";

closingSuite({
	module: "managed-untrusted-js-compute",
	build,
	notApplicable: {
		"hung store":
			"no store: the module's second external close is the sandbox destroy, which never runs while a kill is hung (destroy waits for the kill to settle), so a hung destroy is tested on its own below",
		"run answering once closing began": STOPS_WAITING,
		"run failing once closing began": STOPS_WAITING,
	},
	hangStep: { transport: "sandbox.kill" },
});

describe("shared closing flow: managed-untrusted-js-compute, its own cases", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("hung destroy: the destroy step expires, cleanup is unverifiable, the close releases and rejects", async () => {
		const built = await build({ hangDestroy: true });
		vi.useFakeTimers();
		const result = Promise.resolve(built.dispose()).then(
			() => "resolved",
			(error: unknown) => error,
		);
		for (let left = 30_000; left > 0; left -= 500) await vi.advanceTimersByTimeAsync(500);
		const error = (await result) as { name?: string; timedOutSteps?: string[] };
		vi.useRealTimers();
		expect(error).toMatchObject({ name: "DisposeTimedOutError" });
		expect(error.timedOutSteps).toEqual(["sandbox.destroy"]);
		expect(built.g.find(built.memberId)).toBeUndefined();
		expect(built.calls).toEqual([
			"create:run:js-compute:1",
			"upload:run:js-compute:1",
			"run:run:js-compute:1",
			"kill:run:js-compute:1",
			"destroy:run:js-compute:1",
		]);
		expect(built.cleanups).toEqual([expect.objectContaining({ state: "unverifiable" })]);
		expect(built.issues.map((issue) => issue.code)).toEqual(
			expect.arrayContaining([
				"dispose-timed-out",
				"managed-untrusted-js-compute-cleanup-unverifiable",
			]),
		);
		expect(built.canceledMarks?.()).toEqual([expect.objectContaining({ kind: "canceled" })]);
		expect(built.statuses.at(-1)).toMatchObject({ status: "canceled" });
	});

	it("a sandbox allocated once closing has begun is still killed and destroyed, and runs nothing", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const disposing = Promise.resolve(built.dispose());
		await settle();
		work.reply();
		await disposing;
		await settle();
		const late = built.calls.filter((call) => call.endsWith("run:js-compute:2"));
		expect(late).toEqual([
			"create:run:js-compute:2",
			"fence:run:js-compute:2",
			"kill:run:js-compute:2",
			"destroy:run:js-compute:2",
		]);
		expect(built.calls.filter((call) => call.startsWith("upload:"))).toEqual([
			"upload:run:js-compute:1",
		]);
	});

	it("without an expired bound, a close marks each attempt it stopped canceled (graphrefly-ts:D199 (1))", async () => {
		const built = await build();
		await built.dispose();
		expect(built.canceledMarks?.()).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "managed-untrusted-js-compute-canceled",
			}),
		]);
		expect(built.statuses.filter((status) => status.status === "canceled")).toEqual([
			expect.objectContaining({ runId: "run:js-compute:1" }),
		]);
		expect(built.cleanups).toEqual([expect.objectContaining({ state: "succeeded" })]);
	});
});

it("managed-untrusted-js-compute: an execution's timeout fires when the graph's timers do, not with the host's time (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock();
	const built = await build({ executionTimeoutMs: 20, timers: clock.timers });
	// The host's time passes the limit several times over: the graph's clock has not moved.
	await new Promise<void>((resolve) => setTimeout(resolve, 120));
	expect(built.allOutcomes!()).toEqual([]);
	expect(built.calls.filter((call) => call.startsWith("kill:"))).toEqual([]);
	clock.advance(20);
	await settle();
	expect(built.statuses.map((status) => status.status)).toContain("timeout");
	expect(built.calls.filter((call) => call.startsWith("kill:"))).toHaveLength(1);
	// The cleanup is published, so its deadline's timer is cleared (graphrefly-ts:D228).
	expect(built.cleanups).toEqual([expect.objectContaining({ state: "succeeded" })]);
	expect(clock.running).toBe(0);
	await built.dispose();
});

// The re-review of 2026-12-09, finding F5: a host clock may give a released handle to the next
// timer set, so an execution timer that has fired is never cleared.
it("managed-untrusted-js-compute: an execution timer that fired leaves a timer set after it with its handle (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock({ reuse: true });
	const built = await build({ executionTimeoutMs: 20, timers: clock.timers });
	clock.advance(20); // the execution timer fires and its handle is released
	let fired = false;
	clock.timers.set(() => {
		fired = true;
	}, 5);
	await settle();
	expect(built.statuses.map((status) => status.status)).toContain("timeout");
	clock.advance(5);
	expect(fired).toBe(true);
	await built.dispose();
});

// The user's choice of 2026-12-09 (“清理期限迁到图”): the cleanup deadline, which ends a kill,
// a destroy or an allocation fence as `unverifiable` cleanup evidence, runs on the graph's timers.
it("managed-untrusted-js-compute: a hung kill's cleanup becomes unverifiable when the graph's timers reach the cleanup deadline, not with the host's time", async () => {
	const clock = manualClock({ reuse: true });
	const built = await build({
		executionTimeoutMs: 20,
		cleanupTimeoutMs: 30,
		hang: "transport",
		timers: clock.timers,
	});
	clock.advance(20); // the execution times out and the kill starts; it never settles
	await settle();
	expect(built.calls.filter((call) => call.startsWith("kill:"))).toHaveLength(1);
	// The host's time passes the deadline several times over: the graph's clock has not moved.
	await new Promise<void>((resolve) => setTimeout(resolve, 150));
	expect(built.cleanups).toEqual([]);
	clock.advance(29);
	await settle();
	expect(built.cleanups).toEqual([]);
	let fired = false;
	clock.advance(1);
	// A timer set after the deadline's fired keeps its handle (F5's care).
	clock.timers.set(() => {
		fired = true;
	}, 5);
	await settle();
	expect(built.cleanups).toEqual([expect.objectContaining({ state: "unverifiable" })]);
	clock.advance(5);
	expect(fired).toBe(true);
	expect(clock.running).toBe(0);
	await built.dispose();
});

// Codex's fifth re-review, 2026-12-12, F3's neighbour: stopping an input may advance the graph's clock
// while the attempt's timer is still set.
it("managed-untrusted-js-compute: a graph timer that fires while the close stops its inputs writes no timeout (graphrefly-ts:D199 (1))", async () => {
	const clock = manualClock();
	const built = await build({
		executionTimeoutMs: 20,
		timers: clock.timers,
		onInputStopped: () => clock.advance(20),
	});
	await built.dispose();
	expect(built.allOutcomes!()).toEqual([expect.objectContaining({ kind: "canceled" })]);
	expect(built.calls.filter((call) => /^(kill|destroy):/.test(call))).toEqual([
		"kill:run:js-compute:1",
		"destroy:run:js-compute:1",
	]);
	expect(clock.running).toBe(0);
});
