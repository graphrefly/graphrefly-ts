/**
 * Test-only: the shared closing suite of graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS. One
 * set of situations runs against every module through a harness each module's test file gives.
 * A module that cannot take a situation names the reason (`notApplicable`), and the suite checks
 * that every situation is either taken or named.
 */

import type { Node } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import type { Graph } from "@graphrefly/ts/graph";
import { afterEach, describe, expect, it, vi } from "vitest";

export const SITUATIONS = [
	"dispose twice",
	"concurrent dispose",
	"re-entrant dispose",
	"throwing unsubscribe",
	"hung transport",
	"hung store",
	"reply after close",
	"refused release then retry",
	"dispose inside a batch",
	"expired bound",
	"run stopped within its bound",
	"run answering once closing began",
	"run failing once closing began",
	"internal write after a holder ended a state",
] as const;
export type Situation = (typeof SITUATIONS)[number];

/** An input the suite hands a module in place of its first subscribed input. */
export interface SuiteInput {
	subscribe(sink: (msgs: unknown) => void): () => void;
}

export interface BuildOptions {
	/** Runs when the close stops the module's adapter inputs; see {@link stopping}. */
	readonly onInputStopped?: () => void;
	/** Replaces the input the module subscribes to first. */
	readonly firstInput?: SuiteInput | Node<unknown>;
	/** Makes one external close never settle. */
	readonly hang?: "transport" | "store";
}

/** A piece of the module's work waiting on an external reply. */
export interface InFlight {
	/** Delivers the reply the work waits on. */
	reply(): void;
	/**
	 * Ends the work the way a driver that honours the close's abort does (rejects with an abort
	 * error). Absent when {@link reply} already ends it that way once the close has aborted it.
	 */
	abortReply?(): void;
	/** Ends the work with a driver error that is not an abort error. */
	failReply?(): void;
	/**
	 * With {@link failReply}: the errorType the canceled record carries for that error, the error's
	 * name or the failed answer's code (graphrefly-ts:D201 (2)).
	 */
	readonly failErrorType?: string;
}

export interface Built {
	readonly g: Graph;
	dispose(): Promise<void> | void;
	/** A member of the module's group: present in `g.find(memberId)` until the group is released. */
	readonly memberId: string;
	readonly member: Node<unknown>;
	/** Every issue the module wrote, in order (a spy on its issue state's writes). */
	readonly issues: DataIssue[];
	/** Every external call the module made (store, transport, driver, close), in order. */
	readonly calls: string[];
	/**
	 * The calls the close itself makes to shut an external resource; a close runs each once. The
	 * suite does not count these as late work, so a harness names only the close's own calls: a call
	 * of the same kind that other work makes (a worker stop by a late reply) is tagged apart.
	 */
	closeCalls(): string[];
	/** Writes a later input of the module that would start work (an admitted run, a message). */
	lateInput?(): void;
	/** Starts work waiting on an external reply (claim, prepare, settle, run). */
	inFlight?(): Promise<InFlight>;
	/**
	 * Starts a run whose driver call is underway (past any check of the abort before the call):
	 * `reply()` has the driver answer with a result, `failReply()` with an error.
	 */
	answeredInFlight?(): Promise<InFlight>;
	/** Every outcome the module wrote, in order. */
	allOutcomes?(): unknown[];
	/** What the module wrote to mark running work canceled (an outcome, a run status). */
	canceledMarks?(): unknown[];
	/**
	 * Of {@link canceledMarks}, the outcomes and the run statuses apart, for a module whose runs
	 * end with both (graphrefly-ts:D199 (1)).
	 */
	canceledRuns?(): { readonly outcomes: unknown[]; readonly statuses: unknown[] };
	/** Has the module write one internal issue (an invalid message, a refused input). */
	provokeIssue?(): Promise<void> | void;
	/** The module's issue state, to end it as a holder would. */
	readonly issueState?: { complete(): void };
}

export interface ClosingHarness {
	readonly module: string;
	build(opts?: BuildOptions): Promise<Built> | Built;
	/** Each situation the module cannot take, with the reason. */
	readonly notApplicable: Partial<Record<Situation, string>>;
	/** Whether dispose() is synchronous (the execution gate): its results are thrown, not rejected. */
	readonly sync?: boolean;
	/** The step a hung transport or store is named by in the timed-out issue. */
	readonly hangStep?: Partial<Record<"transport" | "store", string>>;
}

/** Spy on a state's writes: every value the module sets is recorded before it lands. */
export function spyWrites<T>(node: Node<T>, into: T[]): void {
	const target = node as unknown as { set(value: T): void };
	const set = target.set.bind(target);
	target.set = (value: T) => {
		into.push(value);
		set(value);
	};
}

const settle = async (turns = 5) => {
	for (let k = 0; k < turns; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

/** Unhandled rejections seen while `run` runs and for a few turns after. */
async function unhandled(run: () => Promise<void>): Promise<unknown[]> {
	const seen: unknown[] = [];
	const listener = (reason: unknown) => seen.push(reason);
	process.on("unhandledRejection", listener);
	try {
		await run();
		vi.useRealTimers();
		await settle();
	} finally {
		process.off("unhandledRejection", listener);
	}
	return seen;
}

async function disposeResult(built: Built): Promise<unknown> {
	try {
		await built.dispose();
		return "resolved";
	} catch (error) {
		return error;
	}
}

const released = (built: Built) => built.g.find(built.memberId) === undefined;

/** Advances fake time in small slices so chained timers fire. */
async function advance(ms: number): Promise<void> {
	for (let left = ms; left > 0; left -= 500) await vi.advanceTimersByTimeAsync(Math.min(500, left));
}

/** Runs the shared closing suite against one module. */
export function closingSuite(harness: ClosingHarness): void {
	const take = (situation: Situation) =>
		harness.notApplicable[situation] === undefined ? it : it.skip;
	describe(`shared closing flow: ${harness.module}`, () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it("takes every situation or names why it cannot", () => {
			for (const situation of SITUATIONS) {
				const reason = harness.notApplicable[situation];
				if (reason !== undefined) expect(reason.length).toBeGreaterThan(10);
			}
		});

		take("dispose twice")(
			"dispose twice: both resolve, the close runs once, the group is released",
			async () => {
				const built = await harness.build();
				await built.dispose();
				const closes = built.closeCalls().length;
				await built.dispose();
				expect(released(built)).toBe(true);
				expect(built.closeCalls().length).toBe(closes);
			},
		);

		take("concurrent dispose")(
			"concurrent dispose: every caller awaits the one close and its release",
			async () => {
				const built = await harness.build();
				const ended: string[] = [];
				const first = Promise.resolve(built.dispose()).then(() => {
					ended.push(`first released=${released(built)}`);
				});
				const second = Promise.resolve(built.dispose()).then(() => {
					ended.push(`second released=${released(built)}`);
				});
				await Promise.all([first, second]);
				expect(ended.sort()).toEqual(["first released=true", "second released=true"]);
				expect(built.closeCalls().length).toBe(new Set(built.closeCalls()).size);
			},
		);

		take("re-entrant dispose")(
			"re-entrant dispose: a dispose() from the module's own unsubscribe joins the one close",
			async () => {
				let builtRef: Built | undefined;
				const inner: Array<Promise<void> | void> = [];
				let subscribed = 0;
				const firstInput: SuiteInput = {
					subscribe() {
						subscribed += 1;
						return () => {
							if (builtRef !== undefined) inner.push(builtRef.dispose());
						};
					},
				};
				const built = await harness.build({ firstInput });
				builtRef = built;
				expect(subscribed).toBe(1);
				const outer = built.dispose();
				await outer;
				await Promise.all(inner);
				expect(inner.length).toBe(1);
				expect(released(built)).toBe(true);
				expect(built.closeCalls().length).toBe(new Set(built.closeCalls()).size);
			},
		);

		take("throwing unsubscribe")(
			"throwing unsubscribe: the inputs after it are stopped and no later input starts work",
			async () => {
				const firstInput: SuiteInput = {
					subscribe() {
						return () => {
							throw new Error("unsubscribe failure");
						};
					},
				};
				const built = await harness.build({ firstInput });
				const seen = await unhandled(async () => {
					expect(await disposeResult(built)).toBe("resolved");
					const before = built.calls.length;
					built.lateInput?.();
					await settle();
					expect(built.calls.slice(before)).toEqual([]);
				});
				expect(seen).toEqual([]);
				expect(released(built)).toBe(true);
				expect(built.issues.map((issue) => issue.code)).toContain("dispose-step-failed");
			},
		);

		for (const hang of ["transport", "store"] as const) {
			const situation: Situation = hang === "transport" ? "hung transport" : "hung store";
			take(situation)(
				`${situation}: the close goes on past its bound, writes the timed-out issue, releases and rejects`,
				async () => {
					const built = await harness.build({ hang });
					vi.useFakeTimers();
					const result = disposeResult(built);
					await advance(30_000);
					const error = (await result) as { name?: string; timedOutSteps?: string[] };
					vi.useRealTimers();
					const step = harness.hangStep?.[hang] ?? `${hang}.close`;
					expect(error).toMatchObject({ name: "DisposeTimedOutError" });
					expect(error.timedOutSteps).toEqual([step]);
					expect(released(built)).toBe(true);
					const timedOut = built.issues.filter((issue) => issue.code === "dispose-timed-out");
					expect(timedOut.map((issue) => issue.message)).toEqual([expect.stringContaining(step)]);
					if (hang === "transport")
						expect(built.closeCalls().some((call) => call.startsWith("store"))).toBe(
							harness.notApplicable["hung store"] === undefined,
						);
				},
			);
		}

		take("reply after close")(
			"reply after close: a reply that lands once closing began makes no external call but the close's own, each once",
			async () => {
				const built = await harness.build();
				const work = await built.inFlight!();
				const seen = await unhandled(async () => {
					const disposing = disposeResult(built);
					await settle();
					const before = built.calls.length;
					work.reply();
					await settle();
					const after = built.calls
						.slice(before)
						.filter((call) => !built.closeCalls().includes(call));
					expect(after).toEqual([]);
					await disposing;
				});
				// A close call the late reply repeated (a second worker stop, a second close) shows here.
				expect(built.closeCalls().length).toBe(new Set(built.closeCalls()).size);
				expect(seen).toEqual([]);
				expect(released(built)).toBe(true);
			},
		);

		take("refused release then retry")(
			"refused release then retry: dispose rejects with ReleaseRefusedError; a later dispose only releases",
			async () => {
				const built = await harness.build();
				const hold = built.member.subscribe(() => {});
				const refused = (await disposeResult(built)) as { name?: string };
				expect(refused).toMatchObject({ name: "ReleaseRefusedError" });
				expect(released(built)).toBe(false);
				const closes = built.closeCalls().length;
				const calls = built.calls.length;
				const again = (await disposeResult(built)) as { name?: string };
				expect(again).toMatchObject({ name: "ReleaseRefusedError" });
				hold();
				expect(await disposeResult(built)).toBe("resolved");
				expect(released(built)).toBe(true);
				expect(built.closeCalls().length).toBe(closes);
				expect(built.calls.length).toBe(calls);
			},
		);

		take("dispose inside a batch")(
			"dispose inside a batch: a same-batch input starts nothing; the close releases after the batch",
			async () => {
				const built = await harness.build();
				const before = built.calls.length;
				let disposing: Promise<unknown> | undefined;
				built.g.batch(() => {
					built.lateInput?.();
					disposing = disposeResult(built);
				});
				expect(await disposing).toBe("resolved");
				await settle();
				const after = built.calls
					.slice(before)
					.filter((call) => !built.closeCalls().includes(call));
				expect(after).toEqual([]);
				expect(released(built)).toBe(true);
			},
		);

		take("expired bound")(
			"expired bound: in-flight work past its bound leaves an issue and a canceled mark, then rejects",
			async () => {
				const built = await harness.build();
				const work = await built.inFlight!();
				vi.useFakeTimers();
				const result = disposeResult(built);
				await advance(60_000);
				const error = (await result) as { name?: string; timedOutSteps?: string[] };
				vi.useRealTimers();
				// A driver answer after the close writes nothing and throws nothing. (An answer inside the
				// window between the expired bound and the release is tested per module, where a close
				// step can hold that window open.)
				if (built.allOutcomes !== undefined) {
					const recorded = built.allOutcomes().length;
					const seen = await unhandled(async () => {
						work.reply();
						await settle();
					});
					expect(seen).toEqual([]);
					expect(built.allOutcomes().length).toBe(recorded);
				}
				expect(error).toMatchObject({ name: "DisposeTimedOutError" });
				expect(error.timedOutSteps?.[0]).toBe("in-flight work");
				expect(released(built)).toBe(true);
				expect(built.issues.map((issue) => issue.code)).toContain("dispose-timed-out");
				if (built.canceledMarks !== undefined)
					expect(built.canceledMarks().length).toBeGreaterThan(0);
				// A module whose runs end with an outcome and a run status writes both (D199 (1)).
				if (built.canceledRuns !== undefined) {
					const runs = built.canceledRuns();
					expect(runs.outcomes.length).toBeGreaterThan(0);
					expect(runs.statuses.length).toBe(runs.outcomes.length);
				}
			},
		);

		take("run stopped within its bound")(
			"run stopped within its bound: the run the close stops ends canceled, outcome and run status, before the release",
			async () => {
				const built = await harness.build();
				const work = await built.inFlight!();
				const seen = await unhandled(async () => {
					const disposing = disposeResult(built);
					await settle();
					(work.abortReply ?? work.reply)();
					expect(await disposing).toBe("resolved");
				});
				expect(seen).toEqual([]);
				expect(released(built)).toBe(true);
				expect(built.issues.map((issue) => issue.code)).not.toContain("dispose-timed-out");
				// A canceled outcome and a canceled run status for each run the close stopped (the
				// in-flight one, and any other the harness had running), written while the states were
				// open (a write after the release is dropped).
				const runs = built.canceledRuns!();
				expect(runs.outcomes.length).toBeGreaterThan(0);
				expect(runs.statuses.length).toBe(runs.outcomes.length);
				// One of each per run: no run is marked twice.
				const ids = runs.outcomes.map((outcome) => (outcome as { outcomeId?: string }).outcomeId);
				expect(new Set(ids).size).toBe(ids.length);
				const runIds = runs.statuses.map((status) => (status as { runId?: string }).runId);
				expect(new Set(runIds).size).toBe(runIds.length);
			},
		);

		for (const [situation, answer, kind] of [
			["run answering once closing began", "reply", "result"],
			["run failing once closing began", "failReply", "canceled"],
		] as const)
			take(situation)(
				`${situation}: a driver ${kind === "result" ? "result" : "error"} after the close's abort ends the run ${kind}, once (D199 (1))`,
				async () => {
					const built = await harness.build();
					const work = await built.answeredInFlight!();
					const before = built.allOutcomes!().length;
					const seen = await unhandled(async () => {
						const disposing = disposeResult(built);
						await settle();
						work[answer]!();
						expect(await disposing).toBe("resolved");
					});
					expect(seen).toEqual([]);
					expect(released(built)).toBe(true);
					expect(built.allOutcomes!().slice(before)).toEqual([expect.objectContaining({ kind })]);
					// A canceled record made from the driver's error names the error's kind, with no
					// issue and no message (D201 (2)).
					if (kind === "canceled") {
						expect(work.failErrorType).toEqual(expect.any(String));
						const outcome = built.allOutcomes!().slice(before)[0] as {
							metadata?: Record<string, unknown>;
						};
						expect(outcome.metadata?.errorType).toBe(work.failErrorType);
					}
				},
			);

		take("internal write after a holder ended a state")(
			"a holder ended the issue state: the module's next internal issue is dropped, nothing throws",
			async () => {
				const built = await harness.build();
				// The provoked issue reaches the issue state while it is open...
				const before = built.issues.length;
				await built.provokeIssue!();
				await settle();
				expect(built.issues.length).toBeGreaterThan(before);
				// ...and is dropped, without a throw, once a holder ended it.
				const seen = await unhandled(async () => {
					built.issueState!.complete();
					await built.provokeIssue!();
					await settle();
				});
				expect(seen).toEqual([]);
				expect(await disposeResult(built)).toBe("resolved");
			},
		);
	});
}

/** The node as an input whose unsubscribe also runs onStop, as a computed node's abort listener would. */
export function stopping<T>(node: Node<T>, onStop: (() => void) | undefined): Node<T> {
	if (onStop === undefined) return node;
	return {
		subscribe(sink: Parameters<Node<T>["subscribe"]>[0]) {
			const unsubscribe = node.subscribe(sink);
			return () => {
				unsubscribe();
				onStop();
			};
		},
	} as unknown as Node<T>;
}
