/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * local-untrusted-js-compute.
 */

import type { Node, Timers } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import { graph } from "@graphrefly/ts/graph";
import type {
	ExecutorOutcome,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
	ToolProviderRunAdmission,
} from "@graphrefly/ts/orchestration";
import { describe, expect, it } from "vitest";
import {
	type LocalUntrustedJsComputeArguments,
	type LocalUntrustedJsComputeDriver,
	type LocalUntrustedJsComputeManifest,
	type LocalUntrustedJsComputeReadiness,
	localUntrustedJsComputeRuntime,
} from "../local-untrusted-js-compute.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";
import {
	adapterInput,
	admittedRunRequest,
	bundle,
	input,
	manifest,
	readiness,
	runAdmission,
	successfulDriver,
} from "./helpers/local-untrusted-js-compute-fixtures.js";
import { manualClock } from "./helpers/manual-clock.js";

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

interface ComputeOptions extends BuildOptions {
	/** loadMaterial rejects when the attempt's signal aborts. */
	readonly materialHonoursAbort?: boolean;
	/** driver.execute waits for {@link ComputeBuilt.answerDriver}, ignoring the abort, then succeeds. */
	readonly holdDriver?: boolean;
	/** The graph's own timers. */
	readonly timers?: Timers;
}

interface ComputeBuilt extends Built {
	readonly outcomes: ExecutorOutcome[];
	readonly statuses: { status: string }[];
	answerDriver(): void;
	/** Answers the held driver call with the driver's own timeout. */
	answerDriverTimeout(): void;
	/** Makes the held driver call answer canceled once its attempt's signal aborts. */
	answerDriverOnAbort(): void;
	/** Resolves once driver.execute is entered; rejects after 2 s if it is not. */
	driverEntered(): Promise<void>;
}

async function build(opts: ComputeOptions = {}): Promise<ComputeBuilt> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	let holdMaterial = false;
	let answerMaterial: (() => void) | undefined;
	let holdDriver = opts.holdDriver ?? false;
	type How = "succeed" | "fail" | "throw" | "timeout" | "on-abort";
	let answerDriver: ((how: How) => void) | undefined;
	const execute = successfulDriver().execute;
	// The attempt hashes its bundle and input (crypto.subtle, on the thread pool) before its driver
	// call, so the harness waits for the call itself, not for a count of turns: under load the
	// hashing outlasts any fixed count.
	let markDriverEntered!: () => void;
	const entered = new Promise<void>((resolve) => {
		markDriverEntered = resolve;
	});
	const driverEntered = async () => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("the driver call did not start")), 2000);
		});
		try {
			await Promise.race([entered, late]);
		} finally {
			clearTimeout(timer);
		}
	};
	const driver: LocalUntrustedJsComputeDriver = {
		...successfulDriver(),
		async execute(...args) {
			calls.push("driver.execute");
			markDriverEntered();
			if (holdDriver) {
				const how = await new Promise<How>((resolve) => {
					answerDriver = resolve;
				});
				if (how === "on-abort") {
					const [context] = args;
					if (!context.signal.aborted)
						await new Promise((resolve) =>
							context.signal.addEventListener("abort", resolve, { once: true }),
						);
					return {
						outcome: "canceled",
						code: "local-untrusted-js-compute-canceled",
						cleanup: "succeeded",
					};
				}
				if (how === "timeout")
					return {
						outcome: "timeout",
						code: "local-untrusted-js-compute-timeout",
						cleanup: "succeeded",
					};
				if (how === "throw")
					throw Object.assign(new Error("runner lost"), { name: "RunnerLostError" });
				if (how === "fail")
					return { outcome: "failed", code: "runner-crashed", cleanup: "succeeded" } as never;
			}
			return execute(...args);
		},
	};
	const inputs = g.node<ToolProviderAdapterInput<LocalUntrustedJsComputeArguments>>([], null, {
		name: "inputs",
	});
	const requests = g.node<ToolProviderAdapterRunRequested>([], null, { name: "requests" });
	const admissions = g.node<ToolProviderRunAdmission>([], null, { name: "admissions" });
	const manifests = g.node<LocalUntrustedJsComputeManifest>([], null, { name: "manifests" });
	const postures = g.node<LocalUntrustedJsComputeReadiness>([], null, { name: "postures" });
	const runtime = localUntrustedJsComputeRuntime(g, {
		name: "compute",
		inputs: (opts.firstInput ?? inputs) as never,
		admittedRunRequests: [requests],
		runAdmissions: [admissions],
		manifests: [manifests],
		readiness: [postures],
		driver,
		async loadMaterial({ signal }) {
			calls.push("loadMaterial");
			if (holdMaterial)
				await new Promise<void>((resolve, reject) => {
					answerMaterial = resolve;
					if (opts.materialHonoursAbort)
						signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
				});
			return { bundle, input };
		},
		now: () => 200,
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	const outcomes: ExecutorOutcome[] = [];
	spyWrites(runtime.outcomes, outcomes);
	const statuses: { status: string }[] = [];
	spyWrites(runtime.runStatus as Node<{ status: string }>, statuses);
	inputs.set(adapterInput());
	admissions.set(runAdmission());
	manifests.set(manifest());
	postures.set(readiness());
	await settle();
	const request = {
		...admittedRunRequest(),
		metadata: { ...admittedRunRequest().metadata, manifestFingerprint: manifest().fingerprint },
	};
	let requested = false;
	return {
		g,
		outcomes,
		statuses,
		answerDriver: () => answerDriver?.("succeed"),
		answerDriverTimeout: () => answerDriver?.("timeout"),
		answerDriverOnAbort: () => answerDriver?.("on-abort"),
		driverEntered,
		async answeredInFlight() {
			// The attempt's driver call is underway: it answers after the close's abort.
			holdDriver = true;
			requested = true;
			requests.set(request);
			await driverEntered();
			return {
				reply: () => answerDriver?.("succeed"),
				failReply: () => answerDriver?.("fail"),
				failErrorType: "runner-crashed",
				throwReply: () => answerDriver?.("throw"),
			};
		},
		allOutcomes: () => outcomes,
		dispose: () => runtime.dispose(),
		memberId: "compute/issues",
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		// The module closes no external resource of its own: the driver owns each attempt's cleanup.
		closeCalls: () => [],
		lateInput() {
			// An admitted run reaches loadMaterial; a second one for the same run would be refused.
			if (requested) return;
			requested = true;
			requests.set(request);
		},
		async inFlight() {
			// The attempt waits on its material.
			holdMaterial = true;
			requested = true;
			requests.set(request);
			await settle();
			return {
				reply() {
					holdMaterial = false;
					answerMaterial?.();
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
			// An invalid input (an issue written in an input's sink), then a request whose input is
			// unknown (an issue written by the attempt's async work).
			inputs.set({ kind: "not-an-input" } as never);
			requests.set({ ...request, adapterInputId: "adapter-input:unknown" });
			await settle();
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "local-untrusted-js-compute",
	build,
	notApplicable: {
		"hung transport":
			"no transport: the module has no transport to close; each attempt's driver owns its own cleanup inside the bounded in-flight wait",
		"hung store":
			"no store: the module keeps no store to close; each attempt's driver owns its own cleanup inside the bounded in-flight wait",
	},
});

describe("local-untrusted-js-compute: what a run the close stops ends with (graphrefly-ts:D199 (1))", () => {
	it("an attempt whose material load honours the close's abort ends canceled before allocation, with nothing to clean up", async () => {
		const built = await build({ materialHonoursAbort: true });
		await built.inFlight!();
		await built.dispose();
		expect(built.calls).not.toContain("driver.execute");
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "local-untrusted-js-compute-canceled-before-allocation",
			}),
		]);
		expect(built.issues.map((issue) => issue.code)).not.toContain(
			"local-untrusted-js-compute-cleanup-unverifiable",
		);
	});

	it("an attempt whose driver answers with a result once closing has begun keeps that result", async () => {
		const built = await build({ holdDriver: true });
		built.lateInput!();
		await built.driverEntered();
		const disposing = built.dispose();
		await settle();
		built.answerDriver();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(built.statuses.map((status) => status.status)).not.toContain("canceled");
	});
});

describe("local-untrusted-js-compute: what a canceled record carries (graphrefly-ts:D201 (2))", () => {
	it("a driver that throws once the close aborted its attempt ends it canceled, naming the error's kind", async () => {
		const built = await build();
		const work = (await built.answeredInFlight!()) as unknown as { throwReply(): void };
		const disposing = built.dispose();
		await settle();
		work.throwReply();
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "local-untrusted-js-compute-canceled",
				metadata: expect.objectContaining({ errorType: "RunnerLostError" }),
			}),
		]);
	});
});

// The user's choice of 2026-12-09 for F8 (“迁到图的计时器”, then “选 A”): an attempt's timeout is
// written when the graph's timer fires; the driver's own deadline only stops the work.
describe("local-untrusted-js-compute: an attempt's timeout runs on the graph's timers (graphrefly-ts:D230)", () => {
	it("a timeout the driver answers is written when the graph's timer fires, not before", async () => {
		const clock = manualClock({ reuse: true });
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		built.answerDriverTimeout();
		await settle();
		expect(built.outcomes).toEqual([]);
		clock.advance(999);
		await settle();
		expect(built.outcomes).toEqual([]);
		clock.advance(1);
		// A timer set after the attempt's fired keeps its handle (graphrefly-ts:D227).
		let fired = false;
		clock.timers.set(() => {
			fired = true;
		}, 5);
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "timeout",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		expect(built.statuses.map((status) => status.status)).toContain("timeout");
		clock.advance(5);
		expect(fired).toBe(true);
		await built.dispose();
	});

	it("when the graph's timer fires first, the attempt is aborted and ends as a timeout with its driver's cleanup", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		built.answerDriverOnAbort();
		await new Promise<void>((resolve) => setTimeout(resolve, 50));
		expect(built.outcomes).toEqual([]);
		clock.advance(1_000);
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "timeout",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		await built.dispose();
	});

	it("a result answered before the graph's timer fires is kept, and leaves no timer running", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		built.answerDriver();
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(clock.running).toBe(0);
		await built.dispose();
	});

	it("a timeout the driver answered is written at once when closing begins (graphrefly-ts:D199 (1))", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		built.answerDriverTimeout();
		await settle();
		expect(built.outcomes).toEqual([]);
		await built.dispose();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(clock.running).toBe(0);
	});
});
