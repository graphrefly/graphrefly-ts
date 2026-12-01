/**
 * Test-only: the customer-hosted-postgresql fixtures shared by its tests and its closing-suite
 * harness (graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS).
 */
import {
	CUSTOMER_HOSTED_POSTGRESQL_AGENT_PLATFORM,
	CUSTOMER_HOSTED_POSTGRESQL_COMPATIBILITY,
	type CustomerHostedPostgresqlAdmittedEnvelope,
	type CustomerHostedPostgresqlEnrollment,
	type CustomerHostedPostgresqlLeaseCoordinates,
	type CustomerHostedPostgresqlLifecycleFact,
	type CustomerHostedPostgresqlReadiness,
	type CustomerHostedPostgresqlRelease,
	customerHostedPostgresqlAdmittedEnvelopeFromApprovedRun,
} from "../../executors/customer-hosted-postgresql.js";
import type {
	ExecutorOutcome,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "../../orchestration/index.js";

export const digest = `sha256:${"a".repeat(64)}` as const;
export const keyDigest = `sha256:${"b".repeat(64)}` as const;
export const now = 1_000;

export const release: CustomerHostedPostgresqlRelease = {
	kind: "customer-hosted-postgresql-release",
	compatibilityRevision: CUSTOMER_HOSTED_POSTGRESQL_COMPATIBILITY,
	platformRevision: CUSTOMER_HOSTED_POSTGRESQL_AGENT_PLATFORM,
	agentRevision: "agent-v1",
	agentDigest: digest,
	signatureIssuerRevision: "issuer-v1",
	signatureRef: { kind: "attestation", id: "signature-1" },
	sbomRef: { kind: "attestation", id: "sbom-1" },
	provenanceRef: { kind: "attestation", id: "provenance-1" },
};

export const enrollment: CustomerHostedPostgresqlEnrollment = {
	kind: "customer-hosted-postgresql-enrollment",
	tenantId: "tenant-1",
	endpointId: "endpoint-1",
	enrollmentRevision: "enrollment-v1",
	keyGeneration: 1,
	publicKeyFingerprint: keyDigest,
	agentRevision: "agent-v1",
	agentDigest: digest,
	policyRevision: "policy-v1",
	credentialBindingRevision: "binding-v1",
	state: "active",
	issuedAtMs: 100,
	expiresAtMs: 10_000,
	attestationRefs: [{ kind: "attestation", id: "enrollment-1" }],
};

export const readiness: CustomerHostedPostgresqlReadiness = {
	kind: "customer-hosted-postgresql-readiness",
	tenantId: enrollment.tenantId,
	endpointId: enrollment.endpointId,
	enrollmentRevision: enrollment.enrollmentRevision,
	keyGeneration: enrollment.keyGeneration,
	agentRevision: enrollment.agentRevision,
	agentDigest: enrollment.agentDigest,
	state: "ready",
	observedAtMs: 900,
	expiresAtMs: 2_000,
	signatureVerified: true,
	sbomVerified: true,
	provenanceVerified: true,
	serverTrustReady: true,
	outboundTlsReady: true,
	proxyPolicyReady: true,
	firewallPolicyReady: true,
	credentialResolverReady: true,
	artifactIngressReady: true,
	outboxKeyReady: true,
	attestationRefs: [{ kind: "attestation", id: "ready-1" }],
};

export const input: ToolProviderAdapterInput = {
	kind: "tool-provider-adapter-input",
	adapterInputId: "input-1",
	status: "ready",
	requestId: "request-1",
	operationId: "operation-1",
	routeId: "route-1",
	executorId: "executor-1",
	profileId: "profile-1",
	toolName: "postgresql.query",
	sourceRefs: [{ kind: "customer-hosted-workload", id: "artifact-workload-1" }],
};

export const approved: ToolProviderAdapterRunRequested = {
	kind: "tool-provider-adapter-run-requested",
	runId: "run-1",
	adapterInputId: input.adapterInputId,
	requestId: input.requestId,
	operationId: input.operationId,
	routeId: input.routeId,
	executorId: input.executorId,
	profileId: input.profileId,
	attempt: 1,
	reason: "initial",
	sourceRefs: [{ kind: "tool-provider-run-admission", id: "admission-1" }],
	metadata: {
		executionEnvironmentLocality: "customer-hosted",
		executionEnvironmentBindingKind: "remote-session",
		executionEnvironmentRevision: "environment-v1",
		executionManifestFingerprint: "deployment-v1",
	},
};

export const envelope = () =>
	customerHostedPostgresqlAdmittedEnvelopeFromApprovedRun(approved, input, enrollment);
export const lease = (
	value: CustomerHostedPostgresqlAdmittedEnvelope = envelope(),
): CustomerHostedPostgresqlLeaseCoordinates & {
	envelope: CustomerHostedPostgresqlAdmittedEnvelope;
	leaseExpiresAtMs: number;
	heartbeatExpiresAtMs: number;
} => ({
	...pins(value),
	leaseId: "lease-1",
	fencingToken: 1,
	sessionEpoch: "epoch-1",
	envelope: value,
	leaseExpiresAtMs: 1_500,
	heartbeatExpiresAtMs: 1_400,
});

export function pins(
	value: Pick<
		CustomerHostedPostgresqlAdmittedEnvelope,
		| "tenantId"
		| "endpointId"
		| "enrollmentRevision"
		| "keyGeneration"
		| "agentRevision"
		| "agentDigest"
		| "runId"
		| "attempt"
		| "environmentRevision"
		| "deploymentFingerprint"
	> = envelope(),
) {
	return {
		tenantId: value.tenantId,
		endpointId: value.endpointId,
		enrollmentRevision: value.enrollmentRevision,
		keyGeneration: value.keyGeneration,
		agentRevision: value.agentRevision,
		agentDigest: value.agentDigest,
		runId: value.runId,
		attempt: value.attempt,
		environmentRevision: value.environmentRevision,
		deploymentFingerprint: value.deploymentFingerprint,
	};
}

export function life(
	state: CustomerHostedPostgresqlLifecycleFact["state"],
	coordinates: CustomerHostedPostgresqlLeaseCoordinates = lease(),
): CustomerHostedPostgresqlLifecycleFact {
	return {
		...pins(coordinates),
		leaseId: coordinates.leaseId,
		fencingToken: coordinates.fencingToken,
		sessionEpoch: coordinates.sessionEpoch,
		kind: "customer-hosted-postgresql-lifecycle-fact",
		state,
		occurredAtMs: now,
	};
}

export function outcome(
	value = envelope(),
	settlement?: CustomerHostedPostgresqlLeaseCoordinates & {
		settlementId: string;
		issueRefs: readonly { kind: string; id: string }[];
	},
): ExecutorOutcome {
	return {
		kind: "result",
		outcomeId: settlement?.settlementId ?? "settlement-1",
		requestId: value.requestId,
		operationId: value.operationId,
		routeId: value.routeId,
		executorId: value.executorId,
		profileId: value.profileId,
		attempt: value.attempt,
		inputId: value.adapterInputId,
		inputKind: "tool-call",
		result: {
			kind: "customer-hosted-result-refs",
			value: { outcomeRefs: [{ kind: "artifact", id: "result-1" }] },
		},
		metadata: {
			runId: value.runId,
			tenantId: value.tenantId,
			endpointId: value.endpointId,
			enrollmentRevision: value.enrollmentRevision,
			keyGeneration: value.keyGeneration,
			agentRevision: value.agentRevision,
			agentDigest: value.agentDigest,
			leaseId: settlement?.leaseId ?? "lease-1",
			fencingToken: settlement?.fencingToken ?? 1,
			sessionEpoch: settlement?.sessionEpoch ?? "epoch-1",
			issueRefs: settlement?.issueRefs ?? [],
		},
	};
}
