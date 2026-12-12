/**
 * graphrefly-ts:EXECUTOR-CLOSE-FOLLOW-UPS-TS: the shared closing suite against the HTTP tool
 * provider runtime of executors/tool-provider-adapters.ts, which now closes through the shared
 * closing flow (graphrefly-ts:D195) and ends every run its close stops canceled
 * (graphrefly-ts:D199 (1)).
 */
import { describe, expect, it } from "vitest";
import type { DataIssue } from "../data/index.js";
import {
	type HttpToolArguments,
	type HttpToolProviderDriver,
	httpToolProviderRuntime,
} from "../executors/tool-provider-adapters.js";
import { graph } from "../graph/graph.js";
import type { Timers } from "../graph/timers.js";
import type { Node } from "../node/node.js";
import type { ExecutorOutcome, ToolProviderAdapterInput } from "../orchestration/index.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";
import { manualClock } from "./helpers/manual-clock.js";

const NAME = "httpToolProvider";
const ORIGIN = "https://api.example.test";
const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

function readyInput(id: string, url: string): ToolProviderAdapterInput<HttpToolArguments> {
	return {
		kind: "tool-provider-adapter-input",
		adapterInputId: `http:${id}:input`,
		status: "ready",
		requestId: `http:${id}:request`,
		operationId: `http:${id}:op`,
		routeId: `http:${id}:route`,
		providerId: "http",
		executorId: "http:tool-executor",
		profileId: "http:tool-profile",
		toolName: "http.fetch",
		toolCall: { kind: "tool-call", toolName: "http.fetch", arguments: { url } },
	} as ToolProviderAdapterInput<HttpToolArguments>;
}

interface HttpBuilt extends Built {
	readonly outcomes: ExecutorOutcome[];
	readonly statuses: { status: string }[];
}

async function build(
	opts: BuildOptions & { timeoutMs?: number; closeStepBoundMs?: number; timers?: Timers } = {},
): Promise<HttpBuilt> {
	const g = graph(opts.timers === undefined ? {} : { timers: opts.timers });
	const calls: string[] = [];
	const held: Array<{
		resolve(): void;
		abort(): void;
		fail(): void;
		rejectWith(error: unknown): void;
	}> = [];
	let hold = false;
	const inputs = g.node<ToolProviderAdapterInput<HttpToolArguments>>([], null, { name: "inputs" });
	// The suite's input stands beside the module's first subscribed input: the module subscribes
	// to its inputs node first, and that node is also a graph dependency of its run projector, so
	// the node stays and only the module's own subscription is joined by the suite's.
	const firstInput = opts.firstInput;
	if (firstInput !== undefined) {
		const target = inputs as unknown as {
			subscribe(sink: (msgs: unknown) => void): () => void;
		};
		const subscribe = target.subscribe.bind(target);
		let joined = false;
		target.subscribe = (sink) => {
			const real = subscribe(sink);
			if (joined) return real;
			joined = true;
			const suite = firstInput.subscribe(sink);
			return () => {
				real();
				suite();
			};
		};
	}
	const respond = (url: string) => ({
		url,
		status: 200,
		statusText: "OK",
		headers: { "content-type": "application/json" },
		bodyText: '{"ok":true}',
	});
	const driver: HttpToolProviderDriver = {
		fetch(request) {
			calls.push("driver.fetch");
			if (!hold) return respond(request.url);
			// Waits on the host's reply, ignoring the abort signal.
			return new Promise((resolve, reject) => {
				held.push({
					resolve: () => resolve(respond(request.url)),
					abort: () => {
						const error = new Error("aborted");
						error.name = "AbortError";
						reject(error);
					},
					fail: () =>
						reject(Object.assign(new Error("connection reset"), { name: "ConnectionResetError" })),
					rejectWith: (error: unknown) => reject(error),
				});
			});
		},
	};
	const runtime = httpToolProviderRuntime(g, {
		name: NAME,
		inputs,
		allowedOrigins: [ORIGIN],
		...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
		...(opts.closeStepBoundMs === undefined ? {} : { closeStepBoundMs: opts.closeStepBoundMs }),
		driver,
		now: () => 123,
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	const outcomes: ExecutorOutcome[] = [];
	spyWrites(runtime.outcomes as Node<ExecutorOutcome>, outcomes);
	const statuses: { status: string }[] = [];
	spyWrites(runtime.runStatus as Node<{ status: string }>, statuses);
	let runs = 0;
	const run = (url = `${ORIGIN}/data`) => {
		runs += 1;
		inputs.set(readyInput(String(runs), url));
	};
	const inFlight = async () => {
		hold = true;
		run();
		await settle();
		if (!calls.includes("driver.fetch")) throw new Error("the in-flight work did not start");
		return {
			reply: () =>
				held.splice(0).forEach((fetch) => {
					fetch.resolve();
				}),
			abortReply: () =>
				held.splice(0).forEach((fetch) => {
					fetch.abort();
				}),
			failReply: () =>
				held.splice(0).forEach((fetch) => {
					fetch.fail();
				}),
			failErrorType: "ConnectionResetError",
			rejectWith: (error: unknown) =>
				held.splice(0).forEach((fetch) => {
					fetch.rejectWith(error);
				}),
		};
	};
	return {
		g,
		outcomes,
		statuses,
		dispose: () => runtime.dispose(),
		memberId: `${NAME}/issues`,
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		// The runtime owns no external resource: its driver has only fetch, with no close.
		closeCalls: () => [],
		// A ready input runs at once (no run requests are given) and reaches driver.fetch.
		lateInput: () => run(),
		inFlight,
		// The fetch is underway once inFlight returns: its reply is the driver's answer.
		answeredInFlight: inFlight,
		allOutcomes: () => outcomes,
		canceledMarks: () => [
			...outcomes.filter((outcome) => outcome.kind === "canceled"),
			...statuses.filter((status) => status.status === "canceled"),
		],
		canceledRuns: () => ({
			outcomes: outcomes.filter((outcome) => outcome.kind === "canceled"),
			statuses: statuses.filter((status) => status.status === "canceled"),
		}),
		// A fetch to an origin the runtime does not allow is blocked, with an issue.
		provokeIssue: () => run("https://elsewhere.example.test/data"),
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "http-tool-provider-runtime",
	build,
	notApplicable: {
		"hung transport":
			"no transport: the runtime's driver has only fetch, with no close; each run's fetch is the bounded in-flight wait",
		"hung store":
			"no store: the runtime keeps no store; its run records are in-memory maps dropped when the close ends",
	},
});

describe("http-tool-provider-runtime: what a run the close stops ends with (graphrefly-ts:D199 (1))", () => {
	it("a fetch that answers with a response once closing has begun keeps that response", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const disposing = built.dispose();
		await settle();
		work.reply();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(built.statuses.map((status) => status.status)).not.toContain("canceled");
	});

	it("a fetch whose own timer fired before closing began ends with its timeout", async () => {
		const built = await build({ timeoutMs: 20 });
		const work = await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		const disposing = built.dispose();
		await settle();
		work.abortReply!();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	});
});

describe("http-tool-provider-runtime: the run's own timer and the close (graphrefly-ts:D199 (1))", () => {
	it("a run timer that fires after the close's abort does not make the run a timeout", async () => {
		const clock = manualClock();
		const built = await build({ timeoutMs: 20, timers: clock.timers });
		const work = await built.inFlight!();
		const disposing = built.dispose();
		// The fetch ignores the close's abort; the run's timer fires meanwhile.
		clock.advance(20);
		work.abortReply!();
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
		]);
	});

	// Codex's fifth re-review, 2026-12-12, F3's neighbour.
	it("a run timer that fires while the close stops its inputs does not make the run a timeout", async () => {
		const clock = manualClock();
		const built = await build({
			timeoutMs: 20,
			timers: clock.timers,
			// An unsubscribe that advances the graph's clock, as a computed node's abort listener may.
			firstInput: {
				subscribe: () => () => clock.advance(20),
			} as unknown as NonNullable<BuildOptions["firstInput"]>,
		});
		const work = await built.inFlight!();
		const disposing = built.dispose();
		work.abortReply!();
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
		]);
	});

	it("a run whose own timer fired before closing began ends with its timeout when the bound expires", async () => {
		const built = await build({ timeoutMs: 20, closeStepBoundMs: 30 });
		await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		const result = await Promise.resolve(built.dispose()).then(
			() => "resolved",
			(error: { name?: string }) => error.name,
		);
		expect(result).toBe("DisposeTimedOutError");
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	});
});

describe("http-tool-provider-runtime: a response after the run's own timeout (graphrefly-ts:D199 (1))", () => {
	it("a run whose own timer fired before closing began ends with its timeout, even when its fetch answers later", async () => {
		const built = await build({ timeoutMs: 20 });
		const work = await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		const disposing = built.dispose();
		await settle();
		work.reply();
		await disposing;
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
	});
});

describe("http-tool-provider-runtime: the run's own timer with no close (graphrefly-ts:D201 (1))", () => {
	it("a run whose own timer fired ends timeout, even when its fetch answers with a response later", async () => {
		const built = await build({ timeoutMs: 20 });
		const work = await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		work.reply();
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(built.statuses.map((status) => status.status)).toContain("timeout");
		await built.dispose();
	});

	it("a run whose own timer fired ends timeout, even when its fetch fails with another error later", async () => {
		const built = await build({ timeoutMs: 20 });
		const work = await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		work.failReply!();
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		await built.dispose();
	});
});

describe("http-tool-provider-runtime: what a canceled record carries (graphrefly-ts:D201 (2))", () => {
	it("a fetch that rejects with an abort error once the close aborted it ends canceled, naming AbortError", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const disposing = built.dispose();
		await settle();
		work.abortReply!();
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "runtime-disposed",
				metadata: expect.objectContaining({ errorType: "AbortError" }),
			}),
		]);
		expect(built.issues.map((issue) => issue.code)).not.toContain("http-fetch-failed");
	});

	it("a run the close's expired bound ended carries no errorType: no error was seen", async () => {
		const built = await build({ closeStepBoundMs: 30 });
		await built.inFlight!();
		await Promise.resolve(built.dispose()).catch(() => undefined);
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "canceled" })]);
		expect(
			(built.outcomes[0] as { metadata?: Record<string, unknown> }).metadata?.errorType,
		).toBeUndefined();
	});
});

describe("http-tool-provider-runtime: an error whose name cannot be read (graphrefly-ts:D201 (2))", () => {
	it("a fetch that rejects, once the close aborted it, with an error whose name getter throws still ends canceled, once", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const hostile = new Error("hostile");
		Object.defineProperty(hostile, "name", {
			get() {
				throw new Error("no name");
			},
		});
		const disposing = built.dispose();
		await settle();
		(work as unknown as { rejectWith(error: unknown): void }).rejectWith(hostile);
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				reason: "runtime-disposed",
				metadata: expect.objectContaining({ errorType: "object" }),
			}),
		]);
	});
});

describe("http-tool-provider-runtime: an error kind that is not a readable string (graphrefly-ts:D201 (2))", () => {
	it("an error whose name is not a string, once the close aborted the fetch: canceled, naming its typeof", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const odd = Object.assign(new Error("odd"), { name: {} as unknown as string });
		const disposing = built.dispose();
		await settle();
		(work as unknown as { rejectWith(error: unknown): void }).rejectWith(odd);
		await disposing;
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "canceled",
				metadata: expect.objectContaining({ errorType: "object" }),
			}),
		]);
	});

	it("with no close, a fetch that rejects with an error whose name getter throws still ends with one failure", async () => {
		const built = await build();
		const work = await built.inFlight!();
		const hostile = new Error("hostile");
		Object.defineProperty(hostile, "name", {
			get() {
				throw new Error("no name");
			},
		});
		(work as unknown as { rejectWith(error: unknown): void }).rejectWith(hostile);
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "failure",
				metadata: expect.objectContaining({ errorType: "object" }),
			}),
		]);
		await built.dispose();
	});
});

describe("http-tool-provider-runtime: a stray abort and a run's own timeout (graphrefly-ts:D203)", () => {
	it("with no close and no timer fired, a fetch that rejects with an AbortError ends failure, naming AbortError (D203 (1))", async () => {
		const built = await build();
		const work = await built.inFlight!();
		work.abortReply!();
		await settle();
		expect(built.outcomes).toEqual([
			expect.objectContaining({
				kind: "failure",
				metadata: expect.objectContaining({ errorType: "AbortError" }),
			}),
		]);
		await built.dispose();
	});

	it("a run's own timer ends the run at once with its timeout, though its fetch never settles (D203 (2))", async () => {
		const built = await build({ timeoutMs: 20 });
		const work = await built.inFlight!();
		await new Promise<void>((resolve) => setTimeout(resolve, 150));
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(built.statuses.map((status) => status.status)).toContain("timeout");
		// A later answer is past the run's own limit and records nothing.
		work.reply();
		await settle();
		expect(built.outcomes).toHaveLength(1);
		await built.dispose();
	});
});

describe("http-tool-provider-runtime: its time limits run on the graph's timers (graphrefly-ts:D223)", () => {
	const realTime = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

	it("a run's own timeout fires when the graph's timers do, not with the host's time (D223 (1))", async () => {
		const clock = manualClock();
		const built = await build({ timeoutMs: 20, timers: clock.timers });
		const work = await built.inFlight!();
		expect(clock.running).toBe(1);
		// The host's time passes the limit several times over: the graph's clock has not moved.
		await realTime(120);
		expect(built.outcomes).toEqual([]);
		clock.advance(20);
		await settle();
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		expect(clock.running).toBe(0);
		// The fetch answers, so the close has no in-flight work to wait a bound for.
		work.reply();
		await settle();
		await built.dispose();
	});

	it("a close step's bound expires when the graph's timers do, not with the host's time (D223 (2))", async () => {
		const clock = manualClock();
		const built = await build({ closeStepBoundMs: 30, timers: clock.timers });
		await built.inFlight!();
		let ended: "resolved" | "rejected" | undefined;
		const disposing = Promise.resolve(built.dispose()).then(
			() => {
				ended = "resolved";
			},
			() => {
				ended = "rejected";
			},
		);
		await realTime(120);
		expect(ended).toBeUndefined();
		expect(built.issues.map((issue) => issue.code)).not.toContain("dispose-timed-out");
		clock.advance(30);
		await disposing;
		expect(ended).toBe("rejected");
		expect(built.issues.map((issue) => issue.code)).toContain("dispose-timed-out");
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "canceled" })]);
	});
});

// The re-review of 2026-12-09, finding F5: a host clock may give a released handle to the next
// timer set (graphrefly-ts:D197 asks no more of it), so a timer that has fired is never cleared.
describe("http-tool-provider-runtime: a timer that has fired is not cleared (graphrefly-ts:D223)", () => {
	it("a close step's bound that expired leaves a timer set after it with its handle", async () => {
		const clock = manualClock({ reuse: true });
		const built = await build({ closeStepBoundMs: 30, timers: clock.timers });
		await built.inFlight!();
		const disposing = Promise.resolve(built.dispose()).catch((error: unknown) => error);
		await settle();
		clock.advance(30); // the bound expires and its handle is released
		let fired = false;
		clock.timers.set(() => {
			fired = true;
		}, 5); // takes the released handle, before the close goes on
		expect(await disposing).toBeInstanceOf(Error);
		clock.advance(5);
		expect(fired).toBe(true);
	});

	it("a run whose own timer fired leaves a timer set after it with its handle, when its fetch ends later", async () => {
		const clock = manualClock({ reuse: true });
		const built = await build({ timeoutMs: 20, timers: clock.timers });
		const work = await built.inFlight!();
		clock.advance(20); // the run's own timer fires and its handle is released
		expect(built.outcomes).toEqual([expect.objectContaining({ kind: "timeout" })]);
		let fired = false;
		clock.timers.set(() => {
			fired = true;
		}, 5);
		work.abortReply!(); // the fetch the timer aborted ends now
		await settle();
		clock.advance(5);
		expect(fired).toBe(true);
		await built.dispose();
	});
});
