/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against the
 * ClickHouse trusted-query evaluation runtime.
 */

import type { Node, Timers } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import { graph } from "@graphrefly/ts/graph";
import type {
	ExecutorOutcome,
	ToolProviderAdapterRunRequested,
} from "@graphrefly/ts/orchestration";
import {
	requestToolProviderAdapterRun,
	toolProviderRunAdmissionProjector,
} from "@graphrefly/ts/orchestration";
import { expect, it } from "vitest";
import {
	type ClickHouseTrustedQueryCancellationRequested,
	type ClickHouseTrustedQueryHostSettlement,
	clickHouseTrustedQueryRuntime,
} from "../solutions/clickhouse-trusted-query-evaluation.js";
import { adapterInput, ref } from "./helpers/clickhouse-trusted-query-fixtures.js";
import {
	type BuildOptions,
	type Built,
	closingSuite,
	type SuiteInput,
	spyWrites,
	stopping,
} from "./helpers/closing-suite.js";
import { manualClock } from "./helpers/manual-clock.js";

const NAME = "clickhouseTrustedQuery";
const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

const settlement = (): ClickHouseTrustedQueryHostSettlement => ({
	kind: "clickhouse-trusted-query-host-settlement",
	measurements: { correctness: 1 },
	evidenceId: "evidence-1",
	evidenceHighWater: 1,
	evidenceRefs: [
		ref("evidence-1"),
		ref("latency-and-correctness", "scenario-r1"),
		ref("query-plan-fingerprint"),
		ref("source-catalog"),
		ref("schema-fingerprint"),
		ref("query-policy"),
	],
	recordedAtMs: 120,
});

interface ClickHouseBuilt extends Built {
	readonly runStatus: Node<unknown>;
	readonly outcomes: ExecutorOutcome[];
	readonly statuses: { status: string }[];
	admit(): void;
	/** The close the host call started, with disposeThenThrow. */
	hostDisposing(): Promise<void> | undefined;
}

async function build(
	opts: BuildOptions & {
		/** The host call starts the module's close itself, then throws. */
		disposeThenThrow?: boolean;
		/** The host call rejects with this error. */
		hostError?: () => unknown;
		/** The run's own limit. */
		timeoutMs?: number;
		/** The graph's own timers. */
		timers?: Timers;
	} = {},
): Promise<ClickHouseBuilt> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	const input = adapterInput("auto");
	const inputs = g.node<ReturnType<typeof adapterInput>>([], null, { name: "inputs" });
	const candidates = g.node<ToolProviderAdapterRunRequested>([], null, { name: "candidates" });
	const cancellations = g.node<ClickHouseTrustedQueryCancellationRequested>([], null, {
		name: "cancellations",
	});
	const admission = toolProviderRunAdmissionProjector(g, { inputs, runRequests: [candidates] });
	const held: Array<() => void> = [];
	let hold = false;
	let hostDisposing: Promise<void> | undefined;
	// The suite's input is the module's first input; it also carries the real adapter inputs, so
	// a later admitted run still finds its input and would reach the host capability.
	const firstInput = opts.firstInput as SuiteInput | undefined;
	const moduleInputs =
		firstInput === undefined
			? stopping(inputs, opts.onInputStopped)
			: ({
					subscribe(sink: (msgs: unknown) => void) {
						const real = inputs.subscribe(sink as never);
						const suite = firstInput.subscribe(sink);
						return () => {
							real();
							suite();
						};
					},
				} as unknown as typeof inputs);
	const runtime = clickHouseTrustedQueryRuntime(g, {
		name: NAME,
		inputs: moduleInputs,
		admittedRunRequests: [admission.approvedRunRequests],
		cancellationRequests: [cancellations],
		now: () => 120,
		...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
		capability: {
			execute() {
				calls.push("capability.execute");
				if (opts.hostError !== undefined) return Promise.reject(opts.hostError());
				if (opts.disposeThenThrow) {
					hostDisposing = Promise.resolve(runtime.dispose());
					throw Object.assign(new Error("host lost"), { name: "HostLostError" });
				}
				if (!hold) return settlement();
				// Waits on the host's reply, ignoring the abort signal.
				return new Promise((resolve) => {
					held.push(() => resolve(settlement()));
				});
			},
		},
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	const outcomes: ExecutorOutcome[] = [];
	spyWrites(runtime.outcomes as Node<ExecutorOutcome>, outcomes);
	const statuses: { status: string }[] = [];
	spyWrites(runtime.runStatus as Node<{ status: string }>, statuses);
	inputs.set(input);
	await settle();
	let runs = 0;
	const admit = () => {
		runs += 1;
		candidates.set(
			requestToolProviderAdapterRun(input, { runId: `candidate:${runs}`, reason: "manual" }),
		);
	};
	return {
		g,
		runStatus: runtime.runStatus as Node<unknown>,
		outcomes,
		statuses,
		admit,
		dispose: () => runtime.dispose(),
		hostDisposing: () => hostDisposing,
		memberId: `${NAME}/issues`,
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		// The runtime owns no external resource: the host capability has no close.
		closeCalls: () => [],
		lateInput: admit,
		async inFlight() {
			hold = true;
			admit();
			await settle();
			if (!calls.includes("capability.execute"))
				throw new Error("the in-flight work did not start");
			return {
				reply: () =>
					held.splice(0).forEach((reply) => {
						reply();
					}),
			};
		},
		canceledRuns: () => ({
			outcomes: outcomes.filter(
				(outcome) => outcome.kind === "canceled" && outcome.reason === "runtime-disposed",
			),
			statuses: statuses.filter((status) => status.status === "canceled"),
		}),
		provokeIssue() {
			cancellations.set({ kind: "not-a-cancellation" } as never);
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "clickhouse-trusted-query-evaluation",
	build,
	notApplicable: {
		"hung transport":
			"no transport: the runtime calls a host-injected capability that has no close; it owns no external resource to close",
		"hung store":
			"no store: the runtime keeps no store; its run records are in-memory maps dropped when the close ends",
		"expired bound":
			"a run races the host's reply against its abort signal, so every run ends as soon as the close aborts it; in-flight work cannot outlast the bound, even when the host ignores the abort",
		"run answering once closing began":
			"a run races the host's reply against its abort signal and stops waiting at the abort, so a later host answer is not observed: the run ends canceled (or with its timeout when that fired first)",
		"run failing once closing began":
			"a run races the host's reply against its abort signal and stops waiting at the abort, so a later host error is not observed: the run ends canceled",
	},
});

it("clickhouse-trusted-query-evaluation: a dispose made by a subscriber of the run's started status ends that run canceled (D199 (1))", async () => {
	const built = await build();
	let disposing: Promise<unknown> | undefined;
	const target = built.runStatus as unknown as { set(value: { status: string }): void };
	const set = target.set.bind(target);
	target.set = (value) => {
		set(value);
		if (value.status === "started" && disposing === undefined)
			disposing = Promise.resolve(built.dispose()).then(
				() => "resolved",
				(error: unknown) => error,
			);
	};
	built.admit();
	await settle();
	expect(await disposing).toBe("resolved");
	expect(built.calls).not.toContain("capability.execute");
	expect(built.outcomes).toEqual([
		expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
	]);
	expect(built.statuses.map((status) => status.status)).toEqual([
		"requested",
		"started",
		"canceled",
	]);
});

it("clickhouse-trusted-query-evaluation: a host error once the close aborted the run ends it canceled, naming the error's kind (D201 (2))", async () => {
	const built = await build({ disposeThenThrow: true });
	built.admit();
	await settle();
	await built.hostDisposing();
	expect(built.outcomes).toEqual([
		expect.objectContaining({
			kind: "canceled",
			reason: "runtime-disposed",
			metadata: expect.objectContaining({ errorType: "HostLostError" }),
		}),
	]);
});

it("clickhouse-trusted-query-evaluation: a host error whose properties cannot be read is classified capability-unavailable, once (EXECUTOR-CLOSE-FOLLOW-UPS-3-TS)", async () => {
	const hostile = () => {
		const error = new Error("hostile");
		for (const key of ["kind", "message"])
			Object.defineProperty(error, key, {
				get() {
					throw new Error("unreadable");
				},
			});
		return error;
	};
	const built = await build({ hostError: hostile });
	built.admit();
	await settle();
	expect(built.outcomes).toEqual([
		expect.objectContaining({
			kind: "failure",
			error: expect.objectContaining({ code: "clickhouse-trusted-query-capability-unavailable" }),
		}),
	]);
	await built.dispose();
});

it("clickhouse-trusted-query-evaluation: a run's own timeout fires when the graph's timers do, not with the host's time (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock();
	const built = await build({ timeoutMs: 20, timers: clock.timers });
	await built.inFlight!();
	// The host's time passes the limit several times over: the graph's clock has not moved.
	await new Promise<void>((resolve) => setTimeout(resolve, 120));
	expect(built.outcomes).toEqual([]);
	clock.advance(20);
	await settle();
	expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout", timeoutMs: 20 })]);
	await built.dispose();
});

// The re-review of 2026-12-09, finding F5: a host clock may give a released handle to the next
// timer set, so a run timer that has fired is never cleared.
it("clickhouse-trusted-query-evaluation: a run timer that fired leaves a timer set after it with its handle (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock({ reuse: true });
	const built = await build({ timeoutMs: 20, timers: clock.timers });
	await built.inFlight!();
	clock.advance(20); // the run's timer fires and its handle is released
	let fired = false;
	clock.timers.set(() => {
		fired = true;
	}, 5);
	await settle();
	expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout", timeoutMs: 20 })]);
	clock.advance(5);
	expect(fired).toBe(true);
	await built.dispose();
});

// Codex's fifth re-review, 2026-12-12, F3's neighbour: stopping an input may advance the graph's clock
// while the run's timer is still set.
it("clickhouse-trusted-query-evaluation: a graph timer that fires while the close stops its inputs writes no timeout (D199 (1))", async () => {
	const clock = manualClock();
	const built = await build({
		timeoutMs: 20,
		timers: clock.timers,
		onInputStopped: () => clock.advance(20),
	});
	await built.inFlight!();
	await built.dispose();
	expect(built.outcomes).toEqual([
		expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
	]);
});
