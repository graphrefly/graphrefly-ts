/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * local-untrusted-js-compute.
 */
import type { DataIssue } from "../data/index.js";
import {
	type LocalUntrustedJsComputeArguments,
	type LocalUntrustedJsComputeDriver,
	type LocalUntrustedJsComputeManifest,
	type LocalUntrustedJsComputeReadiness,
	localUntrustedJsComputeRuntime,
} from "../executors/local-untrusted-js-compute.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type {
	ExecutorOutcome,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
	ToolProviderRunAdmission,
} from "../orchestration/index.js";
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

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

async function build(opts: BuildOptions = {}): Promise<Built> {
	const g = graph();
	const calls: string[] = [];
	let holdMaterial = false;
	let answerMaterial: (() => void) | undefined;
	const execute = successfulDriver().execute;
	const driver: LocalUntrustedJsComputeDriver = {
		...successfulDriver(),
		execute(...args) {
			calls.push("driver.execute");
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
		async loadMaterial() {
			calls.push("loadMaterial");
			if (holdMaterial)
				await new Promise<void>((resolve) => {
					answerMaterial = resolve;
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
