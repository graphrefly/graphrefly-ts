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
	type LocalUntrustedJsComputeCancellationAdmission,
	type LocalUntrustedJsComputeDriver,
	type LocalUntrustedJsComputeManifest,
	type LocalUntrustedJsComputeReadiness,
	localUntrustedJsComputeRuntime,
} from "../local-untrusted-js-compute.js";
import {
	type BuildOptions,
	type Built,
	closingSuite,
	spyWrites,
	stopping,
} from "./helpers/closing-suite.js";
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
	/** Sends the attempt's exact user cancellation; returns the acknowledgement's state. */
	cancel(): Promise<string | undefined>;
	/** Answers the held driver call with a failure. */
	answerDriverFailed(): void;
	/** Answers the held driver call with a value that fails the module's check. */
	answerDriverInvalid(): void;
	/** Makes the held driver call throw. */
	throwDriver(): void;
	/**
	 * Resolves when the module first reads the driver's next answer, as it checks it, or when the
	 * driver's error reaches the module's await. A test that awaits it acts after the module has seen
	 * the answer or the error, and before it goes on with it.
	 */
	answerRead(): Promise<void>;
}

async function build(opts: ComputeOptions = {}): Promise<ComputeBuilt> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	let holdMaterial = false;
	let answerMaterial: (() => void) | undefined;
	let holdDriver = opts.holdDriver ?? false;
	type How = "succeed" | "fail" | "invalid" | "throw" | "timeout" | "on-abort";
	let answerDriver: ((how: How) => void) | undefined;
	const execute = successfulDriver().execute;
	// The driver's answer tells the test when the module first reads it (answerRead). A promise's
	// resolution reads `then` before the module does, so that read is not counted.
	let markAnswerRead: (() => void) | undefined;
	const read = () => {
		const mark = markAnswerRead;
		markAnswerRead = undefined;
		mark?.();
	};
	const watched = <T extends object>(answer: T): T => {
		return new Proxy(answer, {
			get(target, key, receiver) {
				if (key !== "then") read();
				return Reflect.get(target, key, receiver);
			},
			ownKeys(target) {
				read();
				return Reflect.ownKeys(target);
			},
			getOwnPropertyDescriptor(target, key) {
				if (key !== "then") read();
				return Reflect.getOwnPropertyDescriptor(target, key);
			},
		});
	};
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
		execute(...args) {
			const answer = Promise.resolve(held(...args)).then(watched);
			return {
				// biome-ignore lint/suspicious/noThenProperty: the module's await hands its own callbacks here, so the test acts right after the error reaches it.
				then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) =>
					answer.then(resolve, (error: unknown) => {
						reject(error);
						read();
					}),
			} as never;
		},
	};
	const held: LocalUntrustedJsComputeDriver["execute"] = async (...args) => {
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
			if (how === "invalid") return { outcome: "unknown", cleanup: "succeeded" } as never;
			if (how === "fail")
				return { outcome: "failed", code: "runner-crashed", cleanup: "succeeded" } as never;
		}
		return execute(...args);
	};
	const inputs = g.node<ToolProviderAdapterInput<LocalUntrustedJsComputeArguments>>([], null, {
		name: "inputs",
	});
	const requests = g.node<ToolProviderAdapterRunRequested>([], null, { name: "requests" });
	const admissions = g.node<ToolProviderRunAdmission>([], null, { name: "admissions" });
	const manifests = g.node<LocalUntrustedJsComputeManifest>([], null, { name: "manifests" });
	const postures = g.node<LocalUntrustedJsComputeReadiness>([], null, { name: "postures" });
	const cancellationAdmissions = g.node<LocalUntrustedJsComputeCancellationAdmission>([], null, {
		name: "cancellationAdmissions",
	});
	const runtime = localUntrustedJsComputeRuntime(g, {
		name: "compute",
		inputs: (opts.firstInput ?? stopping(inputs, opts.onInputStopped)) as never,
		admittedRunRequests: [requests],
		runAdmissions: [admissions],
		manifests: [manifests],
		readiness: [postures],
		cancellationAdmissions: [cancellationAdmissions],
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
	const acknowledgements: { state: string }[] = [];
	spyWrites(runtime.cancellations as Node<{ state: string }>, acknowledgements);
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
		answerDriverFailed: () => answerDriver?.("fail"),
		answerDriverInvalid: () => answerDriver?.("invalid"),
		throwDriver: () => answerDriver?.("throw"),
		answerRead: () =>
			new Promise<void>((resolve) => {
				markAnswerRead = resolve;
			}),
		driverEntered,
		async cancel() {
			cancellationAdmissions.set({
				kind: "local-untrusted-js-compute-cancellation-admission",
				admissionId: "cancel-admission:1",
				cancellationId: "cancellation:1",
				state: "admitted",
				runId: request.runId,
				adapterInputId: request.adapterInputId as string,
				requestId: request.requestId as string,
				operationId: request.operationId as string,
				routeId: request.routeId as string,
				providerId: request.providerId as string,
				executorId: request.executorId as string,
				profileId: request.profileId as string,
				runAdmissionId: runAdmission().admissionId,
				attempt: request.attempt,
				epoch: "epoch:1",
				manifestFingerprint: manifest().fingerprint,
				hostBindingDigest: readiness().hostBindingDigest,
				sourceRefs: [{ kind: "local-cancellation-decision", id: "cancel-decision:1" }],
			});
			await settle();
			return acknowledgements.at(-1)?.state;
		},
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

// Codex's second re-review of 2026-12-09, item 1: the first stop holds its place (graphrefly-ts:D199
// (1)); a later one does not overwrite it.
describe("local-untrusted-js-compute: the first stop names the outcome (graphrefly-ts:D199 (1), D230)", () => {
	it("a timeout that fired before closing stays a timeout, with unverifiable cleanup, when the close's bound expires", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		clock.advance(1_000);
		await settle();
		const disposing = Promise.resolve(built.dispose()).then(
			() => undefined,
			(error: unknown) => error,
		);
		await settle();
		clock.advance(5_000);
		expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "timeout",
				metadata: expect.objectContaining({ cleanup: "unverifiable" }),
			}),
		]);
		expect(built.statuses.map((status) => status.status)).toContain("timeout");
		expect(built.statuses.map((status) => status.status)).not.toContain("canceled");
		// The driver's late answer is not written again.
		built.answerDriver();
		await settle();
		expect(built.outcomes).toHaveLength(1);
	});

	it("a close that began first keeps the driver's result when the graph's timer would fire later", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const disposing = built.dispose();
		await settle();
		expect(clock.running).toBe(1);
		clock.advance(1_000);
		await settle();
		built.answerDriver();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(built.statuses.map((status) => status.status)).not.toContain("timeout");
		expect(clock.running).toBe(0);
	});

	it("an accepted user cancellation keeps canceled and leaves no timer running", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		expect(await built.cancel()).toBe("accepted");
		expect(clock.running).toBe(0);
		clock.advance(1_000);
		await settle();
		built.answerDriverOnAbort();
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		expect(built.statuses.map((status) => status.status)).not.toContain("timeout");
		await built.dispose();
		expect(built.outcomes).toHaveLength(1);
	});
});

// The user's word of 2026-12-09, relayed: “改成 canceled”. An accepted cancellation stopped the
// attempt first, so a timeout its driver answers afterwards ends it canceled (graphrefly-ts:D199 (1),
// D236).
describe("local-untrusted-js-compute: a timeout answered after an accepted cancellation (graphrefly-ts:D236)", () => {
	it("ends the attempt canceled, with the driver's cleanup", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		expect(await built.cancel()).toBe("accepted");
		built.answerDriverTimeout();
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "local-untrusted-js-compute-canceled",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		expect(built.statuses.map((status) => status.status)).not.toContain("timeout");
		expect(clock.running).toBe(0);
		await built.dispose();
		expect(built.outcomes).toHaveLength(1);
	});
});

// The user's word of 2026-12-09, “一并带上”, relayed twice: a close that began first stopped the
// attempt, so a timeout its driver answers afterwards ends it canceled (graphrefly-ts:D238).
describe("local-untrusted-js-compute: a timeout answered after closing began (graphrefly-ts:D238)", () => {
	it("ends the attempt canceled, with the driver's cleanup", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const disposing = built.dispose();
		await settle();
		built.answerDriverTimeout();
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "local-untrusted-js-compute-canceled",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		expect(built.statuses.map((status) => status.status)).not.toContain("timeout");
		expect(clock.running).toBe(0);
	});

	it("stays a timeout when the graph's timer fired before closing began", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		clock.advance(1_000);
		await settle();
		const disposing = built.dispose();
		await settle();
		built.answerDriverTimeout();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	});
});

// Codex's third re-review of 2026-12-09, item A: an answer that passed its check is fixed at once.
// Each test acts right after the module reads the answer and before it goes on with it.
describe("local-untrusted-js-compute: an answer is fixed once it is checked (graphrefly-ts:D199 (1), D230, D238)", () => {
	it("a timeout answered before closing began is written as a timeout", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const read = built.answerRead();
		built.answerDriverTimeout();
		await read;
		await built.dispose();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(clock.running).toBe(0);
	});

	it("a held timeout takes no cancellation, and is written when the graph's timer fires", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const read = built.answerRead();
		built.answerDriverTimeout();
		await read;
		const canceling = built.cancel();
		expect(await canceling).toBe("rejected");
		expect(built.outcomes).toEqual([]);
		clock.advance(1_000);
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(clock.running).toBe(0);
		await built.dispose();
	});

	it("a result answered before the graph's timer fires is kept", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const read = built.answerRead();
		built.answerDriver();
		await read;
		clock.advance(1_000);
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(clock.running).toBe(0);
		await built.dispose();
	});

	it("a failure answered before closing began is kept", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		const read = built.answerRead();
		built.answerDriverFailed();
		await read;
		await built.dispose();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "failure" })]);
	});
});

// The user's word of 2026-12-11, “转告开工”, relayed twice: after an accepted user cancellation a
// failure the driver answers ends the attempt canceled, and a result stays a result
// (graphrefly-ts:D240).
describe("local-untrusted-js-compute: an answer after an accepted cancellation (graphrefly-ts:D240)", () => {
	it("a failure ends the attempt canceled, with the driver's cleanup", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		expect(await built.cancel()).toBe("accepted");
		built.answerDriverFailed();
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "local-untrusted-js-compute-canceled",
				metadata: expect.objectContaining({ cleanup: "succeeded" }),
			}),
		]);
		expect(clock.running).toBe(0);
		await built.dispose();
	});

	it("a result stays a result", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		expect(await built.cancel()).toBe("accepted");
		built.answerDriver();
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		await built.dispose();
	});
});

// The user's word of 2026-12-11, “按建议开工”, relayed once: a driver error the module has seen, an
// answer that fails its check included, fixes the failure as a checked answer does
// (graphrefly-ts:D242); and an attempt whose driver answered or threw takes no cancellation
// (graphrefly-ts:D243). Codex's fourth re-review of 2026-12-11, finding 3.
describe("local-untrusted-js-compute: an answer or an error the module has seen is fixed (graphrefly-ts:D242, D243)", () => {
	const answers = {
		"a result": ["answerDriver", "result"],
		"a failure": ["answerDriverFailed", "failure"],
		"a thrown error": ["throwDriver", "failure"],
		"an answer that fails its check": ["answerDriverInvalid", "failure"],
	} as const;
	const held = async () => {
		const clock = manualClock({ reuse: true });
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		await built.driverEntered();
		return { clock, built };
	};
	const cleanupOf = (outcome: ExecutorOutcome | undefined) =>
		(outcome as { metadata?: { cleanup?: string } } | undefined)?.metadata?.cleanup;

	for (const [answer, [reply, kind]] of Object.entries(answers)) {
		const unanswered = answer === "a thrown error" || answer === "an answer that fails its check";
		for (const after of ["the graph's timer", "a close", "a cancellation"] as const)
			it(`${answer}, then ${after}: ${kind}`, async () => {
				const { clock, built } = await held();
				const read = built.answerRead();
				built[reply]();
				await read;
				if (after === "the graph's timer") clock.advance(1_000);
				else if (after === "a close") await built.dispose();
				else expect(await built.cancel()).toBe("rejected");
				await settle();
				expect(built.outcomes).toEqual([expect.objectContaining({ kind })]);
				if (unanswered) expect(cleanupOf(built.outcomes[0])).toBe("failed");
				expect(clock.running).toBe(0);
				await built.dispose();
				expect(built.outcomes).toHaveLength(1);
			});
	}

	for (const [answer, reply] of [
		["a thrown error", "throwDriver"],
		["an answer that fails its check", "answerDriverInvalid"],
	] as const) {
		it(`an accepted cancellation, then ${answer}: canceled, with unverifiable cleanup and the error's kind`, async () => {
			const { clock, built } = await held();
			expect(await built.cancel()).toBe("accepted");
			built[reply]();
			await settle();
			expect(built.outcomes).toEqual([
				expect.objectContaining({
					kind: "canceled",
					metadata: expect.objectContaining({
						cleanup: "unverifiable",
						errorType: reply === "throwDriver" ? "RunnerLostError" : "TypeError",
					}),
				}),
			]);
			expect(clock.running).toBe(0);
			await built.dispose();
		});

		it(`a close, then ${answer}: canceled, with unverifiable cleanup`, async () => {
			const { built } = await held();
			const disposing = built.dispose();
			built[reply]();
			await disposing;
			expect(built.outcomes).toEqual([expect.objectContaining({ kind: "canceled" })]);
			expect(cleanupOf(built.outcomes[0])).toBe("unverifiable");
		});

		it(`the graph's timer, then ${answer}: a timeout, and no cancellation`, async () => {
			const { clock, built } = await held();
			clock.advance(1_000);
			expect(await built.cancel()).toBe("rejected");
			built[reply]();
			await settle();
			expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
			expect(cleanupOf(built.outcomes[0])).toBe("failed");
			await built.dispose();
		});
	}
});

// Codex's fifth re-review, 2026-12-12, F3: stopping an input may advance the graph's clock while the
// attempt's timer is still set.
describe("local-untrusted-js-compute: a graph timer that fires while the close stops its inputs (graphrefly-ts:D242 (2))", () => {
	for (const [answer, kind] of [
		["throwDriver", "canceled"],
		["answerDriverFailed", "canceled"],
		["answerDriverTimeout", "canceled"],
		["answerDriver", "result"],
	] as const)
		it(`the close came first: ${answer} ends the attempt ${kind}`, async () => {
			const clock = manualClock();
			const built = await build({
				holdDriver: true,
				timers: clock.timers,
				onInputStopped: () => clock.advance(1000),
			});
			built.lateInput!();
			await built.driverEntered();
			const disposing = built.dispose();
			built[answer]();
			await disposing;
			expect(built.outcomes).toEqual([expect.objectContaining({ kind })]);
			if (answer === "throwDriver")
				expect(built.outcomes[0]?.metadata).toMatchObject({
					cleanup: "unverifiable",
					errorType: "RunnerLostError",
				});
			expect(clock.running).toBe(0);
		});

	it("a timeout the driver answered before that close is written as a timeout", async () => {
		const clock = manualClock();
		const built = await build({
			holdDriver: true,
			timers: clock.timers,
			onInputStopped: () => clock.advance(1000),
		});
		built.lateInput!();
		await built.driverEntered();
		built.answerDriverTimeout();
		await settle();
		expect(built.outcomes).toEqual([]);
		await built.dispose();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	});
});

// Codex's second re-review of 2026-12-09, item 2: the timeout starts when the driver is called
// (graphrefly-ts:D230 (1)), not before the attempt's digests are checked.
describe("local-untrusted-js-compute: the attempt's timer starts at its driver call (graphrefly-ts:D230 (1))", () => {
	it("no timer runs before driver.execute is called", async () => {
		const clock = manualClock();
		const built = await build({ holdDriver: true, timers: clock.timers });
		built.lateInput!();
		for (let turn = 0; turn < 200 && clock.running === 0; turn += 1) {
			for (let k = 0; k < 50 && clock.running === 0; k += 1) await Promise.resolve();
			if (clock.running === 0) await new Promise<void>((resolve) => setImmediate(resolve));
		}
		expect(clock.running).toBe(1);
		expect(built.calls).toContain("driver.execute");
		clock.advance(1_000);
		await settle();
		built.answerDriverOnAbort();
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		await built.dispose();
	});
});
