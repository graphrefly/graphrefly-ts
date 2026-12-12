/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against the
 * PostgreSQL tool provider runtime.
 */

import type { Node, Timers } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import { graph } from "@graphrefly/ts/graph";
import type {
	ExecutorOutcome,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "@graphrefly/ts/orchestration";
import { expect, it } from "vitest";
import {
	type PostgresqlQueryToolArguments,
	type PostgresqlResolvedQuery,
	type PostgresqlRunCancellationRequested,
	type PostgresqlToolProviderDriver,
	postgresqlToolProviderRuntime,
} from "../postgresql-tool-provider.js";
import {
	type BuildOptions,
	type Built,
	closingSuite,
	type SuiteInput,
	spyWrites,
	stopping,
} from "./helpers/closing-suite.js";
import { manualClock } from "./helpers/manual-clock.js";
import { catalogOptions, input, run } from "./helpers/postgresql-tool-provider-fixtures.js";

const NAME = "pgToolProvider";
const never = () => new Promise<never>(() => {});
const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

/** A driver that logs every call; a query waits for `reply` and ignores its abort signal. */
function loggedDriver(log: string[], hangClose: boolean, queryError?: () => unknown) {
	const held: Array<{ resolve(): void; reject(): void }> = [];
	const driver: PostgresqlToolProviderDriver = {
		compatibility: catalogOptions.driverCompatibility,
		acquire() {
			log.push("driver.acquire");
			return Promise.resolve({
				readOnlyEnforced: true as const,
				query() {
					log.push("client.query");
					return new Promise((resolve, reject) => {
						held.push({
							resolve: () => resolve({ columns: ["value"], rows: [[1]] }),
							reject: () =>
								reject(
									queryError?.() ??
										Object.assign(new Error("connection reset"), { name: "ConnectionResetError" }),
								),
						});
					});
				},
				release() {
					log.push("client.release");
				},
			});
		},
		close() {
			log.push("driver.close");
			if (hangClose) return never();
		},
	};
	return {
		driver,
		replyQuery: () =>
			held.splice(0).forEach((query) => {
				query.resolve();
			}),
		failQuery: () =>
			held.splice(0).forEach((query) => {
				query.reject();
			}),
	};
}

interface Harness {
	readonly built: Built;
	readonly outcomes: ExecutorOutcome[];
	readonly admitted: { set(value: ToolProviderAdapterRunRequested): void };
	readonly replyQuery: () => void;
	readonly statuses: { status: string }[];
	readonly runStatus: Node<unknown>;
	/** The close the plan resolution started, with disposeThenThrowInPlan. */
	planDisposing(): Promise<void> | undefined;
}

async function harness(
	opts: BuildOptions & {
		statementTimeoutMs?: number;
		holdPlan?: boolean;
		closeStepBoundMs?: number;
		/** The plan resolution starts the module's close itself, then throws. */
		disposeThenThrowInPlan?: boolean;
		/** The error a failed query rejects with. */
		queryError?: () => unknown;
		/** The graph's own timers. */
		timers?: Timers;
	} = {},
): Promise<Harness> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	const { driver, replyQuery, failQuery } = loggedDriver(
		calls,
		opts.hang === "transport",
		opts.queryError,
	);
	const inputs = g.node<ToolProviderAdapterInput<PostgresqlQueryToolArguments>>([], null, {
		name: "inputs",
	});
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null, { name: "admitted" });
	const cancellations = g.node<PostgresqlRunCancellationRequested>([], null, {
		name: "cancellations",
	});
	let holdPlan = opts.holdPlan ?? false;
	const heldPlans: Array<() => void> = [];
	let planDisposing: Promise<void> | undefined;
	// The suite's input is the module's first input; it also carries the real adapter inputs, so
	// a later admitted run still finds its input and would reach the driver.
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
	const runtime = postgresqlToolProviderRuntime(g, {
		...catalogOptions,
		statementTimeoutMs: opts.statementTimeoutMs ?? 60_000,
		...(opts.closeStepBoundMs === undefined ? {} : { closeStepBoundMs: opts.closeStepBoundMs }),
		name: NAME,
		inputs: moduleInputs,
		admittedRunRequests: [admitted],
		cancellationRequests: [cancellations],
		driverOwnership: "runtime-owned",
		resolvePlan(received) {
			calls.push("plan.resolve");
			if (opts.disposeThenThrowInPlan) {
				planDisposing = Promise.resolve(runtime.dispose());
				throw Object.assign(new Error("plan host lost"), { name: "PlanHostLostError" });
			}
			const resolved: PostgresqlResolvedQuery = {
				statement: "SELECT 1",
				readOnly: true,
				schemaRef: received.schemaRef,
			};
			if (!holdPlan) return resolved;
			return new Promise((resolve) => {
				heldPlans.push(() => resolve(resolved));
			});
		},
		driver,
	});
	const issues: DataIssue[] = [];
	const outcomes: ExecutorOutcome[] = [];
	spyWrites(runtime.issues, issues);
	spyWrites(runtime.outcomes as Node<ExecutorOutcome>, outcomes);
	const statuses: { status: string }[] = [];
	spyWrites(runtime.runStatus as Node<{ status: string }>, statuses);
	inputs.set(input());
	await settle();
	let runs = 0;
	const built: Built = {
		g,
		dispose: () => runtime.dispose(),
		memberId: `${NAME}/issues`,
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		closeCalls: () => calls.filter((call) => call.endsWith(".close")),
		lateInput() {
			runs += 1;
			admitted.set(run({ runId: `run:late:${runs}` }));
		},
		async inFlight() {
			// The run waits on the host's plan resolution: its reply is the one before the driver.
			holdPlan = true;
			admitted.set(run({ runId: "run:in-flight" }));
			await settle();
			if (!calls.includes("plan.resolve")) throw new Error("the in-flight work did not start");
			return {
				reply: () =>
					heldPlans.splice(0).forEach((reply) => {
						reply();
					}),
			};
		},
		async answeredInFlight() {
			// The run's query is underway: its driver answers after the close's abort.
			admitted.set(run({ runId: "run:answered" }));
			await settle();
			if (!calls.includes("client.query")) throw new Error("the query did not start");
			return { reply: replyQuery, failReply: failQuery, failErrorType: "ConnectionResetError" };
		},
		allOutcomes: () => outcomes,
		canceledRuns: () => ({
			outcomes: outcomes.filter(
				(outcome) => outcome.kind === "canceled" && outcome.reason === "runtime-disposed",
			),
			statuses: statuses.filter((status) => status.status === "canceled"),
		}),
		canceledMarks: () =>
			outcomes.filter(
				(outcome) => outcome.kind === "canceled" && outcome.reason === "runtime-disposed",
			),
		provokeIssue() {
			cancellations.set({ kind: "not-a-cancellation" } as never);
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
	return {
		built,
		planDisposing: () => planDisposing,
		outcomes,
		admitted,
		replyQuery,
		statuses,
		runStatus: runtime.runStatus as Node<unknown>,
	};
}

closingSuite({
	module: "postgresql-tool-provider",
	build: async (opts) => (await harness(opts)).built,
	notApplicable: {
		"hung store":
			"no store: the runtime keeps no store; its one external resource is the runtime-owned driver, closed as the hung transport step (driver.close)",
	},
	hangStep: { transport: "driver.close" },
});

it("postgresql-tool-provider: a run timer that fires once closing began writes no timeout; the query's later result is kept (D199 (1))", async () => {
	const { built, outcomes, admitted, replyQuery } = await harness({ statementTimeoutMs: 20 });
	admitted.set(run({ runId: "run:timer" }));
	await settle();
	expect(built.calls).toContain("client.query");
	const disposing = Promise.resolve(built.dispose()).then(
		() => "resolved",
		(error: unknown) => error,
	);
	// The run's statement timer fires while the dispose waits for the run.
	await new Promise<void>((resolve) => setTimeout(resolve, 150));
	replyQuery();
	expect(await disposing).toBe("resolved");
	// The close aborted the run before its timer fired, so the timer is not its outcome; the
	// query answered after the close's abort, and that result is kept (graphrefly-ts:D199 (1)).
	expect(outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
});

it("postgresql-tool-provider: a run whose own timer fired before closing began ends with its timeout (D199 (1))", async () => {
	const { built, outcomes, admitted, replyQuery } = await harness({ statementTimeoutMs: 20 });
	admitted.set(run({ runId: "run:timed-out" }));
	await settle();
	expect(built.calls).toContain("client.query");
	// The statement timer fires while the query is held, before the dispose.
	await new Promise<void>((resolve) => setTimeout(resolve, 150));
	const disposing = Promise.resolve(built.dispose()).then(
		() => "resolved",
		(error: unknown) => error,
	);
	await settle();
	replyQuery();
	expect(await disposing).toBe("resolved");
	expect(outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
});

it("postgresql-tool-provider: a dispose made by a subscriber of the run's started status ends that run canceled (D199 (1))", async () => {
	const { built, outcomes, statuses, admitted, runStatus } = await harness();
	let disposing: Promise<unknown> | undefined;
	const target = runStatus as unknown as { set(value: { status: string }): void };
	const set = target.set.bind(target);
	target.set = (value) => {
		set(value);
		if (value.status === "started" && disposing === undefined)
			disposing = Promise.resolve(built.dispose()).then(
				() => "resolved",
				(error: unknown) => error,
			);
	};
	admitted.set(run({ runId: "run:reentrant" }));
	await settle();
	expect(await disposing).toBe("resolved");
	expect(built.calls).not.toContain("client.query");
	expect(outcomes).toEqual([
		expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
	]);
	expect(statuses.map((status) => status.status)).toEqual(["requested", "started", "canceled"]);
});

it("postgresql-tool-provider: a query that answers after the bound expired, while the close still runs its driver.close step, adds no second record (D199 (1))", async () => {
	// driver.close hangs, so the close is still before its release when the query answers.
	const { built, outcomes, statuses, admitted, replyQuery } = await harness({
		hang: "transport",
		closeStepBoundMs: 100,
	});
	admitted.set(run({ runId: "run:late" }));
	await settle();
	expect(built.calls).toContain("client.query");
	const disposing = Promise.resolve(built.dispose()).then(
		() => "resolved",
		(error: { name?: string; timedOutSteps?: string[] }) => error.timedOutSteps,
	);
	// The in-flight bound expires (the run is marked canceled), then driver.close runs and hangs.
	await new Promise<void>((resolve) => setTimeout(resolve, 150));
	expect(built.calls).toContain("driver.close");
	expect(outcomes).toEqual([expect.objectContaining({ kind: "canceled" })]);
	// The window is still open: the close has not reached its release.
	expect(built.g.find(built.memberId)).toBeDefined();
	replyQuery();
	await settle();
	expect(await disposing).toEqual(["in-flight work", "driver.close"]);
	expect(outcomes).toHaveLength(1);
	expect(statuses.map((status) => status.status)).toEqual(["requested", "started", "canceled"]);
});

it("postgresql-tool-provider: a plan host error once the close aborted the run ends it canceled once, naming the error's kind (D201 (2))", async () => {
	const { outcomes, admitted, planDisposing } = await harness({ disposeThenThrowInPlan: true });
	admitted.set(run({ runId: "run:plan-dispose" }));
	await settle();
	await planDisposing();
	expect(outcomes).toEqual([
		expect.objectContaining({
			kind: "canceled",
			reason: "runtime-disposed",
			metadata: expect.objectContaining({ errorType: "PlanHostLostError" }),
		}),
	]);
});

it("postgresql-tool-provider: a run's own timer ends the run at once with its timeout, though its query never settles (D203 (2))", async () => {
	const { built, outcomes, statuses, admitted, replyQuery } = await harness({
		statementTimeoutMs: 20,
	});
	admitted.set(run({ runId: "run:timer-at-once" }));
	await settle();
	await new Promise<void>((resolve) => setTimeout(resolve, 150));
	expect(outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	expect(statuses.map((status) => status.status)).toContain("timeout");
	// A later answer is past the run's own limit and records nothing.
	replyQuery();
	await settle();
	expect(outcomes).toHaveLength(1);
	await built.dispose();
});

it("postgresql-tool-provider: a query error whose properties cannot be read is classified provider-unknown, not a release failure (EXECUTOR-CLOSE-FOLLOW-UPS-3-TS)", async () => {
	const hostile = () => {
		const error = new Error("hostile");
		for (const key of ["kind", "retryable"])
			Object.defineProperty(error, key, {
				get() {
					throw new Error("unreadable");
				},
			});
		return error;
	};
	const { built, outcomes } = await harness({ queryError: hostile });
	const work = await built.answeredInFlight!();
	work.failReply!();
	await settle();
	expect(outcomes).toEqual([
		expect.objectContaining({
			kind: "failure",
			error: expect.objectContaining({ code: "postgresql-provider-unknown" }),
		}),
	]);
	await built.dispose();
});

it("postgresql-tool-provider: a statement's timeout fires when the graph's timers do, not with the host's time (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock();
	const { built, outcomes, admitted, replyQuery } = await harness({
		statementTimeoutMs: 20,
		timers: clock.timers,
	});
	admitted.set(run({ runId: "run:graph-timers" }));
	await settle();
	// The host's time passes the limit several times over: the graph's clock has not moved.
	await new Promise<void>((resolve) => setTimeout(resolve, 120));
	expect(outcomes).toEqual([]);
	clock.advance(20);
	await settle();
	expect(outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	// The query answers, so the close has no in-flight work to wait a bound for.
	replyQuery();
	await settle();
	await built.dispose();
});

// The re-review of 2026-12-09, finding F5: a host clock may give a released handle to the next
// timer set, so a statement timer that has fired is never cleared.
it("postgresql-tool-provider: a statement timer that fired leaves a timer set after it with its handle (graphrefly-ts:D223 (1))", async () => {
	const clock = manualClock({ reuse: true });
	const { built, outcomes, admitted, replyQuery } = await harness({
		statementTimeoutMs: 20,
		timers: clock.timers,
	});
	admitted.set(run({ runId: "run:reused-handle" }));
	await settle();
	clock.advance(20); // the statement timer fires and its handle is released
	let fired = false;
	clock.timers.set(() => {
		fired = true;
	}, 5);
	await settle();
	expect(outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	replyQuery(); // the query ends after its timeout
	await settle();
	clock.advance(5);
	expect(fired).toBe(true);
	await built.dispose();
});

// Codex's fifth re-review, 2026-12-12, F3's neighbour: stopping an input may advance the graph's clock
// while the run's timer is still set.
it("postgresql-tool-provider: a graph timer that fires while the close stops its inputs writes no timeout (D199 (1))", async () => {
	for (const reply of [true, false]) {
		const clock = manualClock();
		const { built, outcomes } = await harness({
			statementTimeoutMs: 20,
			timers: clock.timers,
			onInputStopped: () => clock.advance(20),
		});
		const work = await built.answeredInFlight!();
		const disposing = built.dispose();
		if (reply) work.reply();
		else work.failReply!();
		await disposing;
		expect(outcomes).toEqual([
			reply
				? expect.objectContaining({ kind: "result" })
				: expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
		]);
	}
});
