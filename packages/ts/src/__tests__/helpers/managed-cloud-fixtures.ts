import {
	MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
	MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
	MANAGED_CLOUD_POSTGRESQL_DEPLOYMENT_PROFILE,
	MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
	type ManagedCloudPostgresqlAttemptCredentialDriver,
	type ManagedCloudPostgresqlAuthorizationRecheckDriver,
	type ManagedCloudPostgresqlAuthorizationRecheckResult,
	type ManagedCloudPostgresqlCancellationRequested,
	type ManagedCloudPostgresqlControlMessage,
	type ManagedCloudPostgresqlControlStoreDriver,
	type ManagedCloudPostgresqlCredentialLifecycleFact,
	type ManagedCloudPostgresqlLeaseCoordinates,
	type ManagedCloudPostgresqlLifecycleFact,
	type ManagedCloudPostgresqlManifest,
	type ManagedCloudPostgresqlReadiness,
	type ManagedCloudPostgresqlStoreResult,
	type ManagedCloudPostgresqlTransportDriver,
	managedCloudPostgresqlManifest,
	managedCloudPostgresqlReadiness,
} from "../../executors/managed-cloud-postgresql.js";
import { postgresqlToolProviderInputFromIntent } from "../../executors/postgresql-tool-provider.js";
import { compoundTupleKey } from "../../identity.js";
import type {
	ExecutorOutcome,
	ToolProviderAdapterRunRequested,
} from "../../orchestration/index.js";

export const manifest = (
	patch: Partial<ManagedCloudPostgresqlManifest> = {},
): ManagedCloudPostgresqlManifest =>
	managedCloudPostgresqlManifest({
		kind: "managed-cloud-postgresql-manifest",
		manifestId: "manifest:cloud:pg",
		revision: "revision:1",
		fingerprint: "fingerprint:cloud:pg:1",
		compatibilityRevision: MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
		controlStoreCompatibility: MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
		controlStoreSchemaRevision: MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
		workerProtocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
		recipeRevision: "postgresql-read-only-query-v1",
		queuePolicyRevision: "queue:fifo:1",
		leasePolicyRevision: "lease:1",
		credentialBindingRevision: "credential-binding:1",
		deploymentRevision: "deployment:1",
		deploymentProfile: MANAGED_CLOUD_POSTGRESQL_DEPLOYMENT_PROFILE,
		workerRevision: "worker-runtime:1",
		leaseDurationMs: 1000,
		heartbeatDurationMs: 500,
		attestationRefs: [{ kind: "attestation", id: "attestation:cloud:1" }],
		...patch,
	});
export const readiness = (
	patch: Partial<ManagedCloudPostgresqlReadiness> = {},
): ManagedCloudPostgresqlReadiness =>
	managedCloudPostgresqlReadiness({
		kind: "managed-cloud-postgresql-readiness",
		manifestFingerprint: "fingerprint:cloud:pg:1",
		state: "ready",
		observedAtMs: 1,
		expiresAtMs: 1000,
		deploymentProfile: MANAGED_CLOUD_POSTGRESQL_DEPLOYMENT_PROFILE,
		controlStoreReachable: true,
		schemaVerified: true,
		transportReady: true,
		workerPoolReady: true,
		quotaReady: true,
		artifactResolverReady: true,
		credentialResolverReady: true,
		attestationRefs: [{ kind: "attestation", id: "attestation:ready:1" }],
		...patch,
	});
export const canonicalAdmissionProposalId = compoundTupleKey(
	"tool-provider-run-admission-proposal",
	["candidate:run:1"],
);
export const run = (): ToolProviderAdapterRunRequested => ({
	kind: "tool-provider-adapter-run-requested",
	runId: "run:1",
	adapterInputId: input().adapterInputId,
	requestId: "request:1",
	operationId: "operation:1",
	routeId: "route:1",
	providerId: "postgresql",
	executorId: "executor:pg",
	profileId: "profile:pg",
	attempt: 1,
	reason: "manual",
	sourceRefs: [
		{ kind: "tool-provider-run-admission-proposal", id: canonicalAdmissionProposalId },
		{ kind: "tool-provider-run-admission", id: "admission:1" },
		{ kind: "tool-provider-run-admission-decision", id: "admission-decision:1" },
	],
	metadata: {
		principalId: "principal:1",
		principalSessionRevision: "principal-session:1",
		tenantId: "tenant:1",
		workspaceId: "workspace:1",
		resourceKind: "managed-postgresql-connection",
		resourceId: "connection:1",
		resourceRevision: "connection-revision:1",
		policyRevision: "policy:1",
		modelRevision: "model:1",
		admissionId: "admission:1",
		proposalId: canonicalAdmissionProposalId,
		decisionId: "admission-decision:1",
		executionEnvironmentId: "environment:managed",
		executionEnvironmentRevision: "environment-revision:1",
		executionEnvironmentLocality: "managed-cloud",
		executionEnvironmentBindingKind: "remote-session",
		executionSessionEpoch: "epoch:admission:1",
		executionManifestFingerprint: "fingerprint:cloud:pg:1",
	},
});
export const input = () =>
	postgresqlToolProviderInputFromIntent(
		{
			contractVersion: "1",
			intentId: "intent:1",
			idempotencyKey: "idem:1",
			source: { id: "source:1", revision: "r:1" },
			sourceProfile: { id: "source-profile:1", revision: "r:1" },
			queryPlan: { id: "plan:1", revision: "r:1" },
			executorProfile: { id: "profile-ref:1", revision: "r:1" },
			schemaRef: "schema:1",
		},
		{
			requestId: "request:1",
			operationId: "operation:1",
			effectRunId: "effect:1",
			routeId: "route:1",
			executorId: "executor:pg",
			profileId: "profile:pg",
		},
	);
export const lease = {
	runId: "run:1",
	attempt: 1,
	environmentRevision: "environment-revision:1",
	manifestFingerprint: "fingerprint:cloud:pg:1",
	leaseId: "lease:1",
	fencingToken: 1,
	workerId: "worker:1",
	sessionEpoch: "epoch:worker:1",
	deploymentRevision: "deployment:1",
	workerRevision: "worker-runtime:1",
} as const;
export const exactAuthorityCoordinates = {
	principalId: "principal:1",
	principalSessionRevision: "principal-session:1",
	tenantId: "tenant:1",
	workspaceId: "workspace:1",
	resourceKind: "managed-postgresql-connection",
	resourceId: "connection:1",
	resourceRevision: "connection-revision:1",
	policyRevision: "policy:1",
	modelRevision: "model:1",
} as const;
export const admissionEnvelope = {
	...exactAuthorityCoordinates,
	admissionId: "admission:1",
	admissionProposalId: canonicalAdmissionProposalId,
	admissionDecisionId: "admission-decision:1",
} as const;
export const admissionSourceRefs = [
	{ kind: "tool-provider-run-admission-proposal", id: canonicalAdmissionProposalId },
	{ kind: "tool-provider-run-admission", id: "admission:1" },
	{ kind: "tool-provider-run-admission-decision", id: "admission-decision:1" },
] as const;
export const lifecycle = (
	state: ManagedCloudPostgresqlLifecycleFact["state"],
): ManagedCloudPostgresqlLifecycleFact => ({
	kind: "managed-cloud-postgresql-lifecycle-fact",
	state,
	runId: "run:1",
	attempt: 1,
	leaseId: "lease:1",
	fencingToken: 1,
	workerId: "worker:1",
	sessionEpoch: "epoch:worker:1",
	environmentRevision: "environment-revision:1",
	manifestFingerprint: "fingerprint:cloud:pg:1",
	deploymentRevision: "deployment:1",
	workerRevision: "worker-runtime:1",
	occurredAtMs: 10,
});
export const credentialFact = (
	state: ManagedCloudPostgresqlCredentialLifecycleFact["state"],
	patch: Partial<ManagedCloudPostgresqlCredentialLifecycleFact> = {},
): ManagedCloudPostgresqlCredentialLifecycleFact => ({
	kind: "managed-cloud-postgresql-credential-lifecycle-fact",
	state,
	...lease,
	credentialBindingRevision: "credential-binding:1",
	occurredAtMs: 20,
	...(["issued", "injected", "revoking"].includes(state) ? { expiresAtMs: 1010 } : {}),
	evidenceRefs: [{ kind: "evidence", id: `managed-cloud-attempt-${state}` }],
	issueRefs: [],
	...patch,
});
export const credentialLifecycleSequence = () => [
	credentialFact("issue-requested"),
	credentialFact("issued"),
	credentialFact("injected"),
	credentialFact("revoking"),
	credentialFact("revoked"),
];
export const readyCredentialDriver = (
	onPrepare?: (
		context: Parameters<
			ManagedCloudPostgresqlAttemptCredentialDriver["prepareAttemptCredential"]
		>[0],
	) => void,
	onCleanup?: () => void,
): ManagedCloudPostgresqlAttemptCredentialDriver => ({
	compatibility: MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
	async prepareAttemptCredential(context) {
		onPrepare?.(context);
		return { ready: true, lifecycle: credentialLifecycleSequence().slice(0, 3) };
	},
	async cleanupAttemptCredential() {
		onCleanup?.();
		return { lifecycle: credentialLifecycleSequence() };
	},
});
export const authorizationRecheck = (
	stage: ManagedCloudPostgresqlAuthorizationRecheckResult["stage"],
	patch: Partial<ManagedCloudPostgresqlAuthorizationRecheckResult> = {},
): ManagedCloudPostgresqlAuthorizationRecheckResult => ({
	kind: "managed-cloud-postgresql-authorization-recheck-result",
	stage,
	state: "allowed",
	runId: "run:1",
	attempt: 1,
	environmentRevision: "environment-revision:1",
	manifestFingerprint: "fingerprint:cloud:pg:1",
	leaseId: "lease:1",
	fencingToken: 1,
	workerId: "worker:1",
	sessionEpoch: "epoch:worker:1",
	deploymentRevision: "deployment:1",
	workerRevision: "worker-runtime:1",
	requestId: "request:1",
	operationId: "operation:1",
	routeId: "route:1",
	executorId: "executor:pg",
	profileId: "profile:pg",
	adapterInputId: input().adapterInputId,
	...admissionEnvelope,
	decisionRef: `authorization-decision:${stage}:1`,
	authorizationRevisionRef: "authorization-revision:31",
	authorizationExpiresAtMs: 10_100,
	grantGeneration: 11,
	grantHighWater: 31,
	observedAtMs: 10,
	issueRefs: [],
	auditRefs: [{ kind: "audit", id: `authorization-audit:${stage}:1` }],
	...(stage === "credential-issuance" ? { credentialBindingRevision: "credential-binding:1" } : {}),
	...patch,
});
export const allowAuthorizationRecheckDriver =
	(): ManagedCloudPostgresqlAuthorizationRecheckDriver => ({
		compatibility: MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
		async authorizeClaim(request) {
			return authorizationRecheck("claim", leaseCoordinatesPatch(request.lease));
		},
		async authorizeCredentialIssuance(context) {
			return authorizationRecheck("credential-issuance", {
				...leaseCoordinatesPatch(context),
				credentialBindingRevision: context.credentialBindingRevision,
			});
		},
	});
export const leaseCoordinatesPatch = (
	value: ManagedCloudPostgresqlLeaseCoordinates,
): Pick<
	ManagedCloudPostgresqlAuthorizationRecheckResult,
	| "runId"
	| "attempt"
	| "environmentRevision"
	| "manifestFingerprint"
	| "leaseId"
	| "fencingToken"
	| "workerId"
	| "sessionEpoch"
	| "deploymentRevision"
	| "workerRevision"
> => ({
	runId: value.runId,
	attempt: value.attempt,
	environmentRevision: value.environmentRevision,
	manifestFingerprint: value.manifestFingerprint,
	leaseId: value.leaseId,
	fencingToken: value.fencingToken,
	workerId: value.workerId,
	sessionEpoch: value.sessionEpoch,
	deploymentRevision: value.deploymentRevision,
	workerRevision: value.workerRevision,
});

export class Store implements ManagedCloudPostgresqlControlStoreDriver {
	readonly compatibility = MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE;
	readonly schemaRevision = MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION;
	calls: string[] = [];
	envelope?: Parameters<ManagedCloudPostgresqlControlStoreDriver["admit"]>[0];
	/** The cancellations persisted and not acknowledged while their lease is claimed. */
	pending = new Map<string, ManagedCloudPostgresqlCancellationRequested>();
	async admit(
		envelope: Parameters<ManagedCloudPostgresqlControlStoreDriver["admit"]>[0],
		_nowMs?: number,
	) {
		this.calls.push("admit");
		this.envelope = envelope;
		return { accepted: true, code: "admitted", lifecycle: lifecycle("queued") };
	}
	async claim() {
		this.calls.push("claim");
		return {
			accepted: true,
			code: "claimed",
			lifecycle: lifecycle("claimed"),
			lease: {
				...lease,
				envelope: this.envelope!,
				leaseExpiresAtMs: 1010,
				heartbeatExpiresAtMs: 510,
			},
		};
	}
	async rejectClaim(lease: NonNullable<ManagedCloudPostgresqlStoreResult["lease"]>, code: string) {
		this.calls.push(`reject-claim:${code}`);
		const {
			envelope: _envelope,
			heartbeatExpiresAtMs: _heartbeat,
			leaseExpiresAtMs: _lease,
			...coordinates
		} = lease;
		return {
			accepted: true,
			code,
			lifecycle: { ...lifecycle("rejected"), ...coordinates, code },
		};
	}
	async heartbeat(input: Parameters<ManagedCloudPostgresqlControlStoreDriver["heartbeat"]>[0]) {
		this.calls.push(`heartbeat:${input.fencingToken}`);
		return input.fencingToken === 1
			? { accepted: true, code: "renewed", lifecycle: lifecycle("heartbeat-current") }
			: { accepted: false, code: "stale-fence" };
	}
	async persistCancellation(input?: ManagedCloudPostgresqlCancellationRequested) {
		this.calls.push("persist-cancel");
		if (input !== undefined) this.pending.set(input.cancellationId, input);
		return { accepted: true, code: "cancel-persisted", lifecycle: lifecycle("cancel-pending") };
	}
	async acknowledgeCancellation(input?: { readonly cancellationId: string }) {
		this.calls.push("cancel-ack");
		if (input !== undefined) this.pending.delete(input.cancellationId);
		return { accepted: true, code: "cancel-ack", lifecycle: lifecycle("cancel-acknowledged") };
	}
	async pendingCancellations(_nowMs?: number) {
		return [...this.pending.values()];
	}
	async settle(
		input: Parameters<ManagedCloudPostgresqlControlStoreDriver["settle"]>[0],
	): Promise<ManagedCloudPostgresqlStoreResult> {
		this.calls.push(`settle:${input.settlementId}`);
		this.pending.clear();
		const base = {
			outcomeId: "outcome:1",
			executorId: "executor:pg",
			profileId: "profile:pg",
			requestId: "request:1",
			operationId: "operation:1",
			routeId: "route:1",
			attempt: 1,
			inputId: this.envelope!.adapterInputId,
			inputKind: "tool-call" as const,
			metadata: {
				runId: input.runId,
				sessionEpoch: input.sessionEpoch,
				fencingToken: input.fencingToken,
				issueRefs: input.issueRefs,
			},
			evidenceRefs: input.outcomeRefs,
		};
		const failureError = {
			kind: "issue" as const,
			code: "managed-cloud-worker-failure",
			message: "Managed-cloud worker reported failure.",
			severity: "error" as const,
			sourceRefs: input.issueRefs,
		};
		const outcome: ExecutorOutcome =
			input.outcome === "succeeded"
				? {
						...base,
						kind: "result",
						result: {
							kind: "managed-cloud-result-refs",
							value: { outcomeRefs: input.outcomeRefs },
						},
					}
				: input.outcome === "failed"
					? {
							...base,
							kind: "failure",
							// TODO(review-2.21): the runtime accepts `error.sourceRefs` on a failure
							// envelope (snapshotOutcome), but ExecutorOutcome's error type (DataIssue)
							// has no sourceRefs, so the object is built outside the literal.
							error: failureError,
							retryable: false,
						}
					: { ...base, kind: "canceled", reason: "admitted-managed-cloud-cancellation" };
		return {
			accepted: true,
			code: "settled",
			lifecycle: lifecycle("settled"),
			outcome,
		};
	}
	async expire() {
		this.calls.push("expire");
		this.pending.clear();
		return [{ ...lifecycle("expired"), fencingToken: 2 }];
	}
	async disconnect() {
		this.calls.push("disconnect");
		this.pending.clear();
		return [{ ...lifecycle("lost"), fencingToken: 2 }];
	}
	async close() {
		this.calls.push("close");
	}
}
export class Transport implements ManagedCloudPostgresqlTransportDriver {
	readonly protocolRevision = MANAGED_CLOUD_POSTGRESQL_PROTOCOL;
	sent: ManagedCloudPostgresqlControlMessage[] = [];
	onMessage?: (message: unknown) => void;
	onDisconnect?: (workerId: string, epoch: string) => void;
	async start(
		onMessage: (message: unknown) => void,
		onDisconnect: (workerId: string, epoch: string) => void,
	) {
		this.onMessage = onMessage;
		this.onDisconnect = onDisconnect;
	}
	async send(_workerId: string, _epoch: string, message: ManagedCloudPostgresqlControlMessage) {
		this.sent.push(message);
	}
	async close() {}
}
