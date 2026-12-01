/** Test-only: the local-untrusted-js-compute fixtures its tests and its closing harness share. */
import { createHash } from "node:crypto";
import { vi } from "vitest";
import { NODE_LOCAL_UNTRUSTED_JS_GRAPHREFLY_PACKAGE_REVISION } from "../../executors/local-untrusted-js-compute/node.js";
import {
	LOCAL_UNTRUSTED_JS_COMPUTE_BACKEND,
	LOCAL_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
	LOCAL_UNTRUSTED_JS_COMPUTE_RUNNER_API,
	type LocalUntrustedJsComputeArguments,
	type LocalUntrustedJsComputeDriver,
	type LocalUntrustedJsComputeManifest,
	type LocalUntrustedJsComputeReadiness,
} from "../../executors/local-untrusted-js-compute.js";
import type { RenderSnapshot } from "../../graph/describe.js";
import { strictCanonicalJsonBytes } from "../../json/codec.js";
import type {
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
	ToolProviderRunAdmission,
} from "../../orchestration/index.js";

export const imageDigest = `sha256:${"1".repeat(64)}`;
export const sourceDigest = `sha256:${"2".repeat(64)}`;
export const bundle = new Uint8Array([1, 2, 3]);
export const input = { question: "count rows", rows: [{ id: 1 }, { id: 2 }] };
export const sha256 = (bytes: Uint8Array): string =>
	`sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const bundleDigest = sha256(bundle);
export const inputDigest = sha256(strictCanonicalJsonBytes(input));

export const manifest = (): LocalUntrustedJsComputeManifest => ({
	kind: "local-untrusted-js-compute-manifest",
	manifestId: "manifest:local-js:1",
	revision: "manifest-revision:1",
	fingerprint: "manifest-fingerprint:1",
	compatibilityRevision: LOCAL_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
	backend: LOCAL_UNTRUSTED_JS_COMPUTE_BACKEND,
	runnerApiRevision: LOCAL_UNTRUSTED_JS_COMPUTE_RUNNER_API,
	runnerImageDigest: imageDigest,
	runnerRevision: "runner:1",
	compilerRevision: "compiler:1",
	allowedApiRevision: "api:1",
	graphreflyPackageRevision: NODE_LOCAL_UNTRUSTED_JS_GRAPHREFLY_PACKAGE_REVISION,
	sandboxPolicyRevision: "sandbox:1",
	networkPolicyRevision: "deny-all-v1",
	filesystemPolicyRevision: "read-only-input-bounded-tmp-v1",
	resourcePolicyRevision: "resource:1",
	outputPolicyRevision: "output:1",
	executionTimeoutMs: 1_000,
	killGraceMs: 1_000,
	cleanupTimeoutMs: 1_000,
	maxBundleBytes: 8_192,
	maxInputBytes: 1_024,
	maxOutputBytes: 16_384,
	maxTopologyNodes: 8,
	maxTopologyEdges: 8,
});

export const readiness = (): LocalUntrustedJsComputeReadiness => ({
	kind: "local-untrusted-js-compute-readiness",
	manifestFingerprint: "manifest-fingerprint:1",
	state: "ready",
	observedAtMs: 100,
	expiresAtMs: 1_000,
	rootlessVerified: true,
	imageDigestVerified: true,
	runnerVerified: true,
	nonRootVerified: true,
	readOnlyRootFilesystemVerified: true,
	noNewPrivilegesVerified: true,
	capabilitiesDroppedVerified: true,
	noEngineSocketMountVerified: true,
	noHostBindMountVerified: true,
	denyNetworkVerified: true,
	resourceBoundsVerified: true,
	cancellationVerified: true,
	cleanupVerified: true,
	hostBindingDigest: `sha256:${"4".repeat(64)}`,
	attestationRefs: ["attestation:d667:1"],
});

export const args = (): LocalUntrustedJsComputeArguments => ({
	contractVersion: "1",
	runId: "run:1",
	attempt: 1,
	epoch: "epoch:1",
	sourceRevision: "source:1",
	sourceDigest,
	bundleRevision: "bundle:1",
	bundleDigest,
	compilerRevision: "compiler:1",
	allowedApiRevision: "api:1",
	graphreflyPackageRevision: NODE_LOCAL_UNTRUSTED_JS_GRAPHREFLY_PACKAGE_REVISION,
	runnerRevision: "runner:1",
	runnerImageDigest: imageDigest,
	sandboxPolicyRevision: "sandbox:1",
	networkPolicyRevision: "deny-all-v1",
	filesystemPolicyRevision: "read-only-input-bounded-tmp-v1",
	resourcePolicyRevision: "resource:1",
	outputPolicyRevision: "output:1",
	admittedInputRefs: ["input:postgresql-result:1"],
	inputDigest,
});

export const adapterInput = (): ToolProviderAdapterInput<LocalUntrustedJsComputeArguments> => ({
	kind: "tool-provider-adapter-input",
	adapterInputId: "adapter-input:1",
	status: "ready",
	requestId: "request:1",
	operationId: "operation:1",
	routeId: "route:1",
	providerId: "provider:local-untrusted-js",
	executorId: "executor:d667",
	profileId: "profile:local-v0",
	toolName: "graphrefly.local-untrusted-js-compute",
	operation: "run",
	toolCall: {
		kind: "tool-call",
		toolName: "graphrefly.local-untrusted-js-compute",
		operation: "run",
		arguments: args(),
	},
});

export const admittedRunRequest = (): ToolProviderAdapterRunRequested => ({
	kind: "tool-provider-adapter-run-requested",
	runId: "run:1",
	adapterInputId: "adapter-input:1",
	requestId: "request:1",
	operationId: "operation:1",
	routeId: "route:1",
	providerId: "provider:local-untrusted-js",
	executorId: "executor:d667",
	profileId: "profile:local-v0",
	attempt: 1,
	reason: "initial",
	sourceRefs: [
		{ kind: "tool-provider-adapter-run", id: "run:candidate:1" },
		{ kind: "tool-provider-run-admission-proposal", id: "proposal:1" },
		{ kind: "tool-provider-run-admission", id: "run-admission:1" },
	],
	metadata: {
		approval: "granted",
		approvalGranted: true,
		admissionId: "run-admission:1",
		proposalId: "proposal:1",
		approvedFromRunId: "run:candidate:1",
	},
});

export const runAdmission = (): ToolProviderRunAdmission => ({
	kind: "tool-provider-run-admission",
	admissionId: "run-admission:1",
	proposalId: "proposal:1",
	runId: "run:candidate:1",
	adapterInputId: "adapter-input:1",
	requestId: "request:1",
	operationId: "operation:1",
	state: "admitted",
	approvedRunId: "run:1",
});

export const successfulDriver = (): LocalUntrustedJsComputeDriver => ({
	compatibility: LOCAL_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
	execute: vi.fn<LocalUntrustedJsComputeDriver["execute"]>((_context, request) => ({
		outcome: "succeeded",
		cleanup: "succeeded",
		result: {
			contractVersion: "1",
			answer: { rows: 2 },
			topology: {
				name: "local-code-workgraph",
				nodes: [
					{ id: "question", name: "question", factory: "source", deps: [] },
					{ id: "answer", name: "answer", factory: "map", deps: ["question"] },
				],
				edges: [{ from: "question", to: "answer" }],
			},
			describe: {
				name: "local-code-workgraph",
				nodes: [
					{
						id: "question",
						name: "question",
						factory: "source",
						deps: [],
						status: { cache: "ready", output: "open", lifecycle: "active" },
						value: { text: "count rows" },
					},
					{
						id: "answer",
						name: "answer",
						factory: "map",
						deps: ["question"],
						status: { cache: "ready", output: "open", lifecycle: "active" },
						value: { rows: 2 },
					},
				],
				edges: [{ from: "question", to: "answer" }],
			} satisfies RenderSnapshot,
			provenance: {
				sourceRevision: request.sourceRevision,
				sourceDigest: request.sourceDigest,
				bundleRevision: request.bundleRevision,
				bundleDigest: request.bundleDigest,
				compilerRevision: request.compilerRevision,
				allowedApiRevision: request.allowedApiRevision,
				graphreflyPackageRevision: request.graphreflyPackageRevision,
				runnerRevision: request.runnerRevision,
				runnerImageDigest: request.runnerImageDigest,
				manifestFingerprint: "manifest-fingerprint:1",
				runId: request.runId,
				attempt: request.attempt,
				graphName: "local-code-workgraph",
				answerNodeId: "answer",
				admittedInputRefs: request.admittedInputRefs,
				inputDigest: request.inputDigest,
				runAdmissionId: "run-admission:1",
			},
			cleanup: { graphNodesAfterDispose: 0, graphEdgesAfterDispose: 0 },
		},
	})),
});

export const attemptOptions = (driver: LocalUntrustedJsComputeDriver) => ({
	manifest: manifest(),
	readiness: readiness(),
	args: args(),
	material: { bundle, input },
	adapterInput: adapterInput(),
	admittedRunRequest: admittedRunRequest(),
	runAdmission: runAdmission(),
	driver,
	signal: new AbortController().signal,
	now: () => 200,
});

export const eventually = async (predicate: () => boolean): Promise<void> => {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		if (predicate()) return;
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
	}
	throw new Error("Timed out waiting for local untrusted JS compute evidence.");
};
