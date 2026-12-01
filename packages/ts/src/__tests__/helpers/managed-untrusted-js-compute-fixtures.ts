/**
 * Test-only: the inputs of managed-untrusted-js-compute that its tests share (D612), used by
 * managed-untrusted-js-compute.test.ts and the shared closing suite's harness.
 */
import {
	MANAGED_UNTRUSTED_JS_COMPUTE_BACKEND,
	MANAGED_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
	type ManagedUntrustedJsComputeArguments,
	type ManagedUntrustedJsComputeCancellationRequested,
	type ManagedUntrustedJsComputeManifest,
	type ManagedUntrustedJsComputeMovementEvidence,
	type ManagedUntrustedJsComputeReadiness,
	managedUntrustedJsComputeArguments,
	managedUntrustedJsComputeManifest,
	managedUntrustedJsComputeReadiness,
} from "../../executors/managed-untrusted-js-compute.js";
import type {
	SourceRef,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "../../orchestration/index.js";

export const digest = `sha256:${"b".repeat(64)}`;
export const ref = (kind: string, id: string): SourceRef => ({ kind, id });

export const args = (
	patch: Partial<ManagedUntrustedJsComputeArguments> = {},
): ManagedUntrustedJsComputeArguments =>
	managedUntrustedJsComputeArguments({
		contractVersion: "1",
		bundleDigest: digest,
		bundleRevision: "bundle:orders:1",
		templateBuildId: "e2b-template:orders:1",
		runnerRevision: "runner:js:1",
		inputRefs: [ref("artifact", "compute-input-1")],
		artifactRefs: [ref("artifact", "compute-support-1")],
		resourcePolicyRevision: "resource-policy:js:1",
		outputPolicyRevision: "output-policy:js:1",
		networkPolicyRevision: "deny-all-external-v1",
		...patch,
	});

export const manifest = (
	patch: Partial<ManagedUntrustedJsComputeManifest> = {},
): ManagedUntrustedJsComputeManifest =>
	managedUntrustedJsComputeManifest({
		kind: "managed-untrusted-js-compute-manifest",
		manifestId: "manifest:js-compute",
		revision: "revision:1",
		fingerprint: "fingerprint:js-compute:1",
		compatibilityRevision: MANAGED_UNTRUSTED_JS_COMPUTE_COMPATIBILITY,
		backend: MANAGED_UNTRUSTED_JS_COMPUTE_BACKEND,
		templateBuildId: "e2b-template:orders:1",
		runnerRevision: "runner:js:1",
		resourcePolicyRevision: "resource-policy:js:1",
		outputPolicyRevision: "output-policy:js:1",
		networkPolicyRevision: "deny-all-external-v1",
		sandboxPolicyRevision: "sandbox-policy:js:1",
		cleanupPolicyRevision: "cleanup-policy:js:1",
		executionTimeoutMs: 30_000,
		killGraceMs: 1,
		cleanupTimeoutMs: 100,
		attestationRefs: [ref("attestation", "js-compute:1")],
		...patch,
	});

export const readiness = (
	patch: Partial<ManagedUntrustedJsComputeReadiness> = {},
): ManagedUntrustedJsComputeReadiness =>
	managedUntrustedJsComputeReadiness({
		kind: "managed-untrusted-js-compute-readiness",
		manifestFingerprint: "fingerprint:js-compute:1",
		state: "ready",
		observedAtMs: 1,
		expiresAtMs: 1_000,
		e2bReachable: true,
		templateVerified: true,
		runnerVerified: true,
		denyNetworkVerified: true,
		freshSandboxReady: true,
		artifactResolverReady: true,
		quotaReady: true,
		attestationRefs: [ref("attestation", "js-compute-ready:1")],
		...patch,
	});

export const input = (
	patch: Partial<ToolProviderAdapterInput<ManagedUntrustedJsComputeArguments>> = {},
): ToolProviderAdapterInput<ManagedUntrustedJsComputeArguments> => ({
	kind: "tool-provider-adapter-input",
	adapterInputId: "adapter-input:js-compute:1",
	status: "ready",
	requestId: "request:js-compute:1",
	operationId: "operation:js-compute:1",
	routeId: "route:js-compute:1",
	providerId: "managed-untrusted-js-compute",
	executorId: "executor:e2b:1",
	profileId: "profile:js-compute:1",
	toolCall: { kind: "tool-call", toolName: "managed-untrusted-js-compute", arguments: args() },
	sourceRefs: [ref("query-result", "trusted-connector-output:1")],
	...patch,
});

export const run = (
	patch: Partial<ToolProviderAdapterRunRequested> = {},
): ToolProviderAdapterRunRequested => ({
	kind: "tool-provider-adapter-run-requested",
	runId: "run:js-compute:1",
	adapterInputId: "adapter-input:js-compute:1",
	requestId: "request:js-compute:1",
	operationId: "operation:js-compute:1",
	routeId: "route:js-compute:1",
	providerId: "managed-untrusted-js-compute",
	executorId: "executor:e2b:1",
	profileId: "profile:js-compute:1",
	attempt: 1,
	reason: "manual",
	sourceRefs: [ref("tool-provider-run-admission", "admission:js-compute:1")],
	metadata: {
		executionEnvironmentId: "environment:managed-js-compute",
		executionEnvironmentRevision: "environment-revision:js-compute:1",
		executionEnvironmentLocality: "managed-cloud",
		executionEnvironmentBindingKind: "remote-session",
		executionSessionEpoch: "epoch:js-compute:1",
		executionManifestFingerprint: "fingerprint:js-compute:1",
	},
	...patch,
});

/** The n-th input and its run, distinct in every coordinate that names an attempt. */
export function nthRun(n: number): {
	readonly input: ToolProviderAdapterInput<ManagedUntrustedJsComputeArguments>;
	readonly run: ToolProviderAdapterRunRequested;
} {
	const adapterInput = input({
		adapterInputId: `adapter-input:js-compute:${n}`,
		requestId: `request:js-compute:${n}`,
		operationId: `operation:js-compute:${n}`,
	});
	return {
		input: adapterInput,
		run: run({
			runId: `run:js-compute:${n}`,
			adapterInputId: adapterInput.adapterInputId,
			requestId: adapterInput.requestId,
			operationId: adapterInput.operationId,
		}),
	};
}

export const movement = (): ManagedUntrustedJsComputeMovementEvidence => ({
	kind: "managed-untrusted-js-compute-movement-evidence",
	runId: "run:js-compute:1",
	attempt: 1,
	epoch: "epoch:js-compute:1",
	direction: "sandbox-to-host",
	classification: "result-artifact",
	bytes: 42,
	truncated: false,
	artifactRefs: [ref("artifact", "compute-result-1")],
});

export const cancellation = (
	patch: Partial<ManagedUntrustedJsComputeCancellationRequested> = {},
): ManagedUntrustedJsComputeCancellationRequested => ({
	kind: "managed-untrusted-js-compute-cancellation-requested",
	cancellationId: "cancel:js-compute:1",
	runId: "run:js-compute:1",
	adapterInputId: "adapter-input:js-compute:1",
	requestId: "request:js-compute:1",
	operationId: "operation:js-compute:1",
	routeId: "route:js-compute:1",
	executorId: "executor:e2b:1",
	profileId: "profile:js-compute:1",
	runAdmissionId: "admission:js-compute:1",
	attempt: 1,
	environmentId: "environment:managed-js-compute",
	environmentRevision: "environment-revision:js-compute:1",
	manifestFingerprint: "fingerprint:js-compute:1",
	epoch: "epoch:js-compute:1",
	...patch,
});
