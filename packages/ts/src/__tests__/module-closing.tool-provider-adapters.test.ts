/**
 * graphrefly-ts:EXECUTOR-CLOSE-FOLLOW-UPS-TS: the shared closing suite against the HTTP tool
 * provider runtime of executors/tool-provider-adapters.ts, which now closes through the shared
 * closing flow (graphrefly-ts:D195) and ends every run its close stops canceled
 * (graphrefly-ts:D199 (1)).
 */
import type { DataIssue } from "../data/index.js";
import {
	type HttpToolArguments,
	type HttpToolProviderDriver,
	httpToolProviderRuntime,
} from "../executors/tool-provider-adapters.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type { ExecutorOutcome, ToolProviderAdapterInput } from "../orchestration/index.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";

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

async function build(opts: BuildOptions = {}): Promise<Built> {
	const g = graph();
	const calls: string[] = [];
	const held: Array<() => void> = [];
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
			return new Promise((resolve) => {
				held.push(() => resolve(respond(request.url)));
			});
		},
	};
	const runtime = httpToolProviderRuntime(g, {
		name: NAME,
		inputs,
		allowedOrigins: [ORIGIN],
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
	return {
		g,
		dispose: () => runtime.dispose(),
		memberId: `${NAME}/issues`,
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		// The runtime owns no external resource: its driver has only fetch, with no close.
		closeCalls: () => [],
		// A ready input runs at once (no run requests are given) and reaches driver.fetch.
		lateInput: () => run(),
		async inFlight() {
			hold = true;
			run();
			await settle();
			if (!calls.includes("driver.fetch")) throw new Error("the in-flight work did not start");
			return {
				reply: () =>
					held.splice(0).forEach((reply) => {
						reply();
					}),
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
