/** Concrete, host-injected local-container PostgreSQL binding (D604). */

import type { Node } from "@graphrefly/ts";
import type { DataIssue } from "@graphrefly/ts/data";
import type { Graph } from "@graphrefly/ts/graph";
import { topology } from "@graphrefly/ts/graph";
import {
	canonicalTupleKey,
	DEFAULT_CLOSE_STEP_BOUND_MS,
	driverErrorType,
	moduleClosing,
	moduleName,
	moduleWrite,
} from "@graphrefly/ts/module-authoring";
import type {
	AgentRuntimeAuditRecord,
	ExecutorOutcome,
	ExecutorUsage,
	SourceRef,
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
	ToolProviderAdapterRunStatus,
} from "@graphrefly/ts/orchestration";
import type {
	PostgresqlDriverQueryResult,
	PostgresqlQueryToolArguments,
} from "./postgresql-tool-provider.js";
import { postgresqlQueryToolArgumentsFromIntent } from "./postgresql-tool-provider.js";

export const LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY =
	"graphrefly-local-container-postgresql-v1" as const;
export const LOCAL_CONTAINER_POSTGRESQL_DOCKER_ENGINE_API_V0_BACKEND_FAMILY =
	"docker-engine-api-v0" as const;
export const LOCAL_CONTAINER_POSTGRESQL_PODMAN_LIBPOD_API_V0_ROOTLESS_BACKEND_FAMILY =
	"podman-libpod-api-v0-rootless" as const;
/** @deprecated Prefer the explicit Docker-family constant. */
export const LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY =
	LOCAL_CONTAINER_POSTGRESQL_DOCKER_ENGINE_API_V0_BACKEND_FAMILY;
export type LocalContainerPostgresqlBackendFamily =
	| typeof LOCAL_CONTAINER_POSTGRESQL_DOCKER_ENGINE_API_V0_BACKEND_FAMILY
	| typeof LOCAL_CONTAINER_POSTGRESQL_PODMAN_LIBPOD_API_V0_ROOTLESS_BACKEND_FAMILY;

export interface LocalContainerPostgresqlManifest {
	readonly kind: "local-container-postgresql-manifest";
	readonly manifestId: string;
	readonly revision: string;
	readonly fingerprint: string;
	readonly imageDigest: string;
	readonly engineCompatibilityRevision: typeof LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY;
	readonly backendFamily: LocalContainerPostgresqlBackendFamily;
	readonly backendCertificationRevision: string;
	readonly recipeRevision: "postgresql-read-only-query-v1";
	readonly sandboxRevision: string;
	readonly mountPolicyRevision: string;
	readonly networkPolicyRevision: string;
	readonly resourcePolicyRevision: string;
	readonly stopGraceMs: number;
	readonly attestationRefs: readonly SourceRef[];
}

export interface LocalContainerPostgresqlReadiness {
	readonly kind: "local-container-postgresql-readiness";
	readonly manifestFingerprint: string;
	readonly backendCertificationRevision: string;
	readonly state: "ready" | "stale" | "unavailable";
	readonly observedAtMs: number;
	readonly expiresAtMs: number;
	readonly backendFamily: LocalContainerPostgresqlBackendFamily;
	readonly hostPlatform: string;
	readonly engineApiRevision: string;
	readonly engineRevision: string;
	readonly runtimeRevision: string;
	readonly guestPlatform: string;
	readonly vmRuntimeRevision?: string;
	readonly engineReachable: boolean;
	readonly compatibilityVerified: boolean;
	readonly backendFamilyVerified: boolean;
	readonly hostPlatformVerified: boolean;
	readonly imageDigestPresent: boolean;
	readonly imageDigestVerified: boolean;
	readonly recipeVerified: boolean;
	readonly isolationVerified: boolean;
	readonly nonRootUserVerified: boolean;
	readonly noNewPrivilegesVerified: boolean;
	readonly readOnlyRootFilesystemVerified: boolean;
	readonly boundedFilesystemImportVerified: boolean;
	readonly noEngineSocketMountVerified: boolean;
	readonly noHostNetworkVerified: boolean;
	readonly noHostBindMountVerified: boolean;
	readonly destinationPinnedEgressDenyVerified: boolean;
	readonly metadataEgressDenyVerified: boolean;
	readonly linkLocalEgressDenyVerified: boolean;
	readonly loopbackEgressDenyVerified: boolean;
	readonly hostGatewayEgressDenyVerified: boolean;
	readonly dnsRebindingResistanceVerified: boolean;
	readonly cpuMemoryPidsTimeBoundsVerified: boolean;
	readonly cancellationVerified: boolean;
	readonly cleanupVerified: boolean;
	readonly artifactResolverReady: boolean;
	readonly credentialResolverReady: boolean;
	readonly secretDestructionVerified: boolean;
	readonly limitationRefs: readonly SourceRef[];
	readonly attestationRefs: readonly SourceRef[];
}

export interface LocalContainerPostgresqlDockerEngineApiV0Preflight {
	readonly kind: "local-container-postgresql-docker-engine-api-v0-preflight";
	readonly manifestFingerprint: string;
	readonly backendCertificationRevision: string;
	readonly detectedBackend: "docker-engine" | "podman" | "unknown" | "unavailable";
	readonly observedAtMs: number;
	readonly expiresAtMs: number;
	readonly hostPlatform: string;
	readonly engineApiRevision: string;
	readonly engineRevision: string;
	readonly runtimeRevision: string;
	readonly guestPlatform: string;
	readonly vmRuntimeRevision?: string;
	readonly engineReachable: boolean;
	readonly compatibilityVerified: boolean;
	readonly hostPlatformVerified: boolean;
	readonly imageDigestPresent: boolean;
	readonly imageDigestVerified: boolean;
	readonly recipeVerified: boolean;
	readonly isolationVerified: boolean;
	readonly nonRootUserVerified: boolean;
	readonly noNewPrivilegesVerified: boolean;
	readonly readOnlyRootFilesystemVerified: boolean;
	readonly boundedFilesystemImportVerified: boolean;
	readonly noEngineSocketMountVerified: boolean;
	readonly noHostNetworkVerified: boolean;
	readonly noHostBindMountVerified: boolean;
	readonly destinationPinnedEgressDenyVerified: boolean;
	readonly metadataEgressDenyVerified: boolean;
	readonly linkLocalEgressDenyVerified: boolean;
	readonly loopbackEgressDenyVerified: boolean;
	readonly hostGatewayEgressDenyVerified: boolean;
	readonly dnsRebindingResistanceVerified: boolean;
	readonly cpuMemoryPidsTimeBoundsVerified: boolean;
	readonly cancellationVerified: boolean;
	readonly cleanupVerified: boolean;
	readonly artifactResolverReady: boolean;
	readonly credentialResolverReady: boolean;
	readonly secretDestructionVerified: boolean;
	readonly limitationRefs: readonly SourceRef[];
	readonly attestationRefs: readonly SourceRef[];
}

export interface LocalContainerPostgresqlPodmanLibpodApiV0RootlessPreflight {
	readonly kind: "local-container-postgresql-podman-libpod-api-v0-rootless-preflight";
	readonly manifestFingerprint: string;
	readonly backendCertificationRevision: string;
	readonly observedAtMs: number;
	readonly expiresAtMs: number;
	readonly hostPlatform: string;
	readonly engineApiRevision: string;
	readonly engineRevision: string;
	readonly runtimeRevision: string;
	readonly guestPlatform: string;
	readonly vmRuntimeRevision?: string;
	readonly engineReachable: boolean;
	readonly compatibilityVerified: boolean;
	readonly rootlessVerified: boolean;
	readonly hostPlatformVerified: boolean;
	readonly imageDigestPresent: boolean;
	readonly imageDigestVerified: boolean;
	readonly recipeVerified: boolean;
	readonly isolationVerified: boolean;
	readonly nonRootUserVerified: boolean;
	readonly noNewPrivilegesVerified: boolean;
	readonly readOnlyRootFilesystemVerified: boolean;
	readonly boundedFilesystemImportVerified: boolean;
	readonly noEngineSocketMountVerified: boolean;
	readonly noHostNetworkVerified: boolean;
	readonly noHostBindMountVerified: boolean;
	readonly destinationPinnedEgressDenyVerified: boolean;
	readonly metadataEgressDenyVerified: boolean;
	readonly linkLocalEgressDenyVerified: boolean;
	readonly loopbackEgressDenyVerified: boolean;
	readonly hostGatewayEgressDenyVerified: boolean;
	readonly dnsRebindingResistanceVerified: boolean;
	readonly cpuMemoryPidsTimeBoundsVerified: boolean;
	readonly cancellationVerified: boolean;
	readonly cleanupVerified: boolean;
	readonly artifactResolverReady: boolean;
	readonly credentialResolverReady: boolean;
	readonly secretDestructionVerified: boolean;
	readonly limitationRefs: readonly SourceRef[];
	readonly attestationRefs: readonly SourceRef[];
}

export type LocalContainerPostgresqlPhase =
	| "preparing"
	| "creating"
	| "starting"
	| "running"
	| "stop-requested"
	| "kill-requested"
	| "waiting"
	| "removing"
	| "cleaning"
	| "settled";

export interface LocalContainerPostgresqlPhaseDetail {
	readonly kind: "local-container-postgresql-phase-detail";
	readonly runId: string;
	readonly attempt: number;
	readonly environmentRevision: string;
	readonly manifestFingerprint: string;
	readonly sessionEpoch: string;
	readonly phase: LocalContainerPostgresqlPhase;
	readonly occurredAtMs?: number;
}

export interface LocalContainerPostgresqlCleanupStatus {
	readonly kind: "local-container-postgresql-cleanup-status";
	readonly runId: string;
	readonly attempt: number;
	readonly state: "succeeded" | "failed" | "unverifiable";
	readonly issue?: DataIssue;
}

export interface LocalContainerPostgresqlMovementEvidence {
	readonly kind: "local-container-postgresql-movement-evidence";
	readonly runId: string;
	readonly direction: "container-to-host";
	readonly classification: "postgresql-query-result";
	readonly bytes: number;
	readonly truncated: boolean;
	readonly artifactRefs?: readonly SourceRef[];
}

export interface LocalContainerPostgresqlDriverContext {
	readonly runId: string;
	readonly attempt: number;
	readonly sessionEpoch: string;
	readonly manifestFingerprint: string;
	readonly signal: AbortSignal;
}

/** Values and handles accepted/returned here are runtime-private and are never graph DATA. */
export interface LocalContainerPostgresqlDriver {
	readonly compatibility: typeof LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY;
	prepare(context: LocalContainerPostgresqlDriverContext): void | PromiseLike<void>;
	create(
		context: LocalContainerPostgresqlDriverContext,
		args: PostgresqlQueryToolArguments,
	): unknown | PromiseLike<unknown>;
	start(binding: unknown, context: LocalContainerPostgresqlDriverContext): void | PromiseLike<void>;
	wait(
		binding: unknown,
		context: LocalContainerPostgresqlDriverContext,
	): PostgresqlDriverQueryResult | PromiseLike<PostgresqlDriverQueryResult>;
	stop(
		binding: unknown,
		context: LocalContainerPostgresqlDriverContext,
		graceMs: number,
	): void | PromiseLike<void>;
	kill(binding: unknown, context: LocalContainerPostgresqlDriverContext): void | PromiseLike<void>;
	remove(
		binding: unknown,
		context: LocalContainerPostgresqlDriverContext,
	): void | PromiseLike<void>;
	cleanup(context: LocalContainerPostgresqlDriverContext): void | PromiseLike<void>;
}

export interface LocalContainerPostgresqlCancellationRequested {
	readonly kind: "local-container-postgresql-cancellation-requested";
	readonly cancellationId: string;
	readonly runId: string;
	readonly attempt: number;
	readonly environmentRevision: string;
	readonly manifestFingerprint: string;
	readonly sessionEpoch: string;
}
export interface LocalContainerPostgresqlCancellationDecision {
	readonly kind: "local-container-postgresql-cancellation-decision";
	readonly decisionId: string;
	readonly proposalId: string;
	readonly outcome: "admit" | "block";
}
export interface LocalContainerPostgresqlCancellationProposal
	extends Omit<LocalContainerPostgresqlCancellationRequested, "kind"> {
	readonly kind: "local-container-postgresql-cancellation-proposal";
	readonly proposalId: string;
}
export interface LocalContainerPostgresqlCancellationAdmission {
	readonly kind: "local-container-postgresql-cancellation-admission";
	readonly proposalId: string;
	readonly decisionId: string;
	readonly runId: string;
	readonly state: "admitted" | "blocked";
}
export interface LocalContainerPostgresqlCancellationAcknowledgement {
	readonly kind: "local-container-postgresql-cancellation-acknowledgement";
	readonly proposalId: string;
	readonly runId: string;
	readonly state: "stop-requested";
}

export interface LocalContainerPostgresqlRuntimeOptions {
	readonly name?: string;
	readonly inputs: Node<ToolProviderAdapterInput<PostgresqlQueryToolArguments>>;
	readonly admittedRunRequests: readonly Node<ToolProviderAdapterRunRequested>[];
	readonly manifests: readonly Node<LocalContainerPostgresqlManifest>[];
	readonly readiness: readonly Node<LocalContainerPostgresqlReadiness>[];
	readonly cancellationRequests?: readonly Node<LocalContainerPostgresqlCancellationRequested>[];
	readonly cancellationDecisions?: readonly Node<LocalContainerPostgresqlCancellationDecision>[];
	readonly driver: LocalContainerPostgresqlDriver;
	readonly now?: () => number;
	/**
	 * The bound of each step of `dispose()`, in milliseconds; 5 s when absent. The in-flight wait
	 * (each run's stop, kill and cleanup) is bounded by this plus the longest `stopGraceMs` of the
	 * runs it stops (graphrefly-ts:D195 (1)).
	 */
	readonly closeStepBoundMs?: number;
}

export interface LocalContainerPostgresqlRuntimeBundle {
	readonly admittedRunRequests: Node<ToolProviderAdapterRunRequested>;
	readonly runStatus: Node<ToolProviderAdapterRunStatus>;
	readonly outcomes: Node<ExecutorOutcome>;
	readonly phases: Node<LocalContainerPostgresqlPhaseDetail>;
	readonly cleanup: Node<LocalContainerPostgresqlCleanupStatus>;
	readonly issues: Node<DataIssue>;
	readonly audit: Node<AgentRuntimeAuditRecord>;
	readonly usage: Node<ExecutorUsage & { readonly runId: string }>;
	readonly movement: Node<LocalContainerPostgresqlMovementEvidence>;
	readonly cancellationProposals: Node<LocalContainerPostgresqlCancellationProposal>;
	readonly cancellationAdmissions: Node<LocalContainerPostgresqlCancellationAdmission>;
	readonly cancellationAcknowledgements: Node<LocalContainerPostgresqlCancellationAcknowledgement>;
	/**
	 * Closes the runtime through the shared closing flow (graphrefly-ts:D195): stops its inputs,
	 * then stops, kills when needed, and cleans up every active run, bounded by `closeStepBoundMs`
	 * plus the longest stop grace, settles each run it stopped `canceled` (`runtime-disposed`; a run
	 * whose container had already exited keeps its own outcome, graphrefly-ts:D199 (1)), and
	 * releases its group. Rejects with `ReleaseRefusedError` when a holder keeps the group (a later
	 * call retries only the release) and with `DisposeTimedOutError` when the bound expired.
	 */
	dispose(): Promise<void>;
}

interface Active {
	readonly request: ToolProviderAdapterRunRequested;
	readonly context: LocalContainerPostgresqlDriverContext;
	readonly manifest: LocalContainerPostgresqlManifest;
	readonly abortController: AbortController;
	binding?: unknown;
	cancelled: boolean;
	/** True when an admitted user cancellation, not the close, terminated the run. */
	userCanceled?: boolean;
	settled: boolean;
	readonly startedAtMs: number;
	cleanupPromise?: Promise<void>;
	terminationPromise?: Promise<void>;
	/** True once the run's own driver work has ended: its container exited, failed or never started. */
	exited: boolean;
	/** Resolves when the run's own driver work has ended. */
	readonly exit: Promise<void>;
	readonly markExited: () => void;
	/**
	 * What the run's own driver work answered, set when it ended (graphrefly-ts:D199 (1)): whether
	 * that was before closing began, whether it failed (and the kind of the error it threw,
	 * graphrefly-ts:D201 (2)), and how to record it.
	 */
	answer?: {
		readonly beforeClosing: boolean;
		readonly failed: boolean;
		readonly errorType?: string;
		readonly publish: () => void;
	};
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const PRIVATE_COMPACT_MATERIAL = [
	"containerid",
	"dockersock",
	"engineclient",
	"hostpath",
	"mountsource",
	"secrethandle",
	"vmid",
];
const PRIVATE_TOKEN_MATERIAL = [
	"client",
	"credential",
	"daemon",
	"endpoint",
	"handle",
	"password",
	"private",
	"secret",
	"sock",
	"socket",
	"token",
];
const D613_DOCKER_ENGINE_API_V0_PROOF_REFS = Object.freeze([
	{ kind: "limitation", id: "docker-engine-api-v0-only" },
	{ kind: "limitation", id: "digest-pinned-image" },
	{ kind: "limitation", id: "host-injected-runtime-driver" },
	{ kind: "limitation", id: "non-root-no-new-privileges" },
	{ kind: "limitation", id: "read-only-bounded-filesystem" },
	{ kind: "limitation", id: "cpu-memory-pids-time-bounds" },
	{ kind: "policy", id: "deny-by-default-isolation" },
	{ kind: "policy", id: "destination-pinned-egress" },
	{ kind: "policy", id: "runtime-ephemeral-auth-material-mount" },
	{ kind: "policy", id: "remove-on-terminal-cleanup" },
	{ kind: "policy", id: "engine-api-not-mounted" },
	{ kind: "policy", id: "host-mounts-denied" },
	{ kind: "policy", id: "metadata-link-local-loopback-host-gateway-denied" },
	{ kind: "policy", id: "dns-rebinding-resistance" },
	{ kind: "readiness", id: "local-container-cleanup-removal-verified" },
	{ kind: "readiness", id: "local-container-cancellation-verified" },
	{ kind: "readiness", id: "ephemeral-auth-material-destruction-verified" },
]);
const D613_DOCKER_ENGINE_API_V0_ATTESTATION_PREFIXES = Object.freeze([
	"docker-engine-api-v0:readiness",
	"docker-engine-api-v0:containment",
	"docker-engine-api-v0:network",
	"docker-engine-api-v0:cancellation-cleanup",
]);
const D645_PODMAN_LIBPOD_API_V0_ROOTLESS_PROOF_REFS = Object.freeze([
	{ kind: "limitation", id: "podman-libpod-api-v0-rootless-only" },
	{ kind: "limitation", id: "digest-pinned-image" },
	{ kind: "limitation", id: "host-injected-runtime-driver" },
	{ kind: "limitation", id: "non-root-no-new-privileges" },
	{ kind: "limitation", id: "read-only-bounded-filesystem" },
	{ kind: "limitation", id: "cpu-memory-pids-time-bounds" },
	{ kind: "policy", id: "deny-by-default-isolation" },
	{ kind: "policy", id: "destination-pinned-egress" },
	{ kind: "policy", id: "runtime-ephemeral-auth-material-mount" },
	{ kind: "policy", id: "remove-on-terminal-cleanup" },
	{ kind: "policy", id: "engine-api-not-mounted" },
	{ kind: "policy", id: "host-mounts-denied" },
	{ kind: "policy", id: "metadata-link-local-loopback-host-gateway-denied" },
	{ kind: "policy", id: "dns-rebinding-resistance" },
	{ kind: "readiness", id: "local-container-cleanup-removal-verified" },
	{ kind: "readiness", id: "local-container-cancellation-verified" },
	{ kind: "readiness", id: "ephemeral-auth-material-destruction-verified" },
]);
const D645_PODMAN_LIBPOD_API_V0_ROOTLESS_ATTESTATION_PREFIXES = Object.freeze([
	"podman-libpod-api-v0-rootless:readiness",
	"podman-libpod-api-v0-rootless:containment",
	"podman-libpod-api-v0-rootless:network",
	"podman-libpod-api-v0-rootless:cancellation-cleanup",
]);
const BOUNDED_ATTESTATION_EVIDENCE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function localContainerPostgresqlBackendFamily(
	value: unknown,
): value is LocalContainerPostgresqlBackendFamily {
	return (
		value === LOCAL_CONTAINER_POSTGRESQL_DOCKER_ENGINE_API_V0_BACKEND_FAMILY ||
		value === LOCAL_CONTAINER_POSTGRESQL_PODMAN_LIBPOD_API_V0_ROOTLESS_BACKEND_FAMILY
	);
}

function requiredProofPolicy(family: LocalContainerPostgresqlBackendFamily): {
	readonly refs: readonly SourceRef[];
	readonly attestationPrefixes: readonly string[];
} {
	return family === LOCAL_CONTAINER_POSTGRESQL_DOCKER_ENGINE_API_V0_BACKEND_FAMILY
		? {
				refs: D613_DOCKER_ENGINE_API_V0_PROOF_REFS,
				attestationPrefixes: D613_DOCKER_ENGINE_API_V0_ATTESTATION_PREFIXES,
			}
		: {
				refs: D645_PODMAN_LIBPOD_API_V0_ROOTLESS_PROOF_REFS,
				attestationPrefixes: D645_PODMAN_LIBPOD_API_V0_ROOTLESS_ATTESTATION_PREFIXES,
			};
}

export function localContainerPostgresqlManifest(
	value: LocalContainerPostgresqlManifest,
): LocalContainerPostgresqlManifest {
	if (!plain(value) || value.kind !== "local-container-postgresql-manifest")
		throw new TypeError("Invalid local-container manifest.");
	if (
		!Object.keys(value).every((key) =>
			[
				"kind",
				"manifestId",
				"revision",
				"fingerprint",
				"imageDigest",
				"engineCompatibilityRevision",
				"backendFamily",
				"backendCertificationRevision",
				"recipeRevision",
				"sandboxRevision",
				"mountPolicyRevision",
				"networkPolicyRevision",
				"resourcePolicyRevision",
				"stopGraceMs",
				"attestationRefs",
			].includes(key),
		)
	)
		throw new TypeError("Manifest contains private or unsupported material.");
	for (const coordinate of [
		value.manifestId,
		value.revision,
		value.fingerprint,
		value.sandboxRevision,
		value.mountPolicyRevision,
		value.networkPolicyRevision,
		value.resourcePolicyRevision,
	])
		if (!publicCoordinate(coordinate))
			throw new TypeError("Invalid local-container manifest coordinate.");
	if (
		!DIGEST.test(value.imageDigest) ||
		value.engineCompatibilityRevision !== LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY ||
		!localContainerPostgresqlBackendFamily(value.backendFamily) ||
		!publicCoordinate(value.backendCertificationRevision) ||
		value.recipeRevision !== "postgresql-read-only-query-v1" ||
		!Number.isSafeInteger(value.stopGraceMs) ||
		value.stopGraceMs < 1 ||
		value.stopGraceMs > 60_000
	)
		throw new TypeError("Invalid local-container manifest contract.");
	return Object.freeze({
		kind: value.kind,
		manifestId: value.manifestId,
		revision: value.revision,
		fingerprint: value.fingerprint,
		imageDigest: value.imageDigest,
		engineCompatibilityRevision: value.engineCompatibilityRevision,
		backendFamily: value.backendFamily,
		backendCertificationRevision: value.backendCertificationRevision,
		recipeRevision: value.recipeRevision,
		sandboxRevision: value.sandboxRevision,
		mountPolicyRevision: value.mountPolicyRevision,
		networkPolicyRevision: value.networkPolicyRevision,
		resourcePolicyRevision: value.resourcePolicyRevision,
		stopGraceMs: value.stopGraceMs,
		attestationRefs: refs(value.attestationRefs),
	});
}

export function localContainerPostgresqlReadiness(
	value: LocalContainerPostgresqlReadiness,
): LocalContainerPostgresqlReadiness {
	if (
		!plain(value) ||
		value.kind !== "local-container-postgresql-readiness" ||
		!publicCoordinate(value.manifestFingerprint) ||
		!publicCoordinate(value.backendCertificationRevision) ||
		!["ready", "stale", "unavailable"].includes(value.state) ||
		!Number.isSafeInteger(value.observedAtMs) ||
		!Number.isSafeInteger(value.expiresAtMs) ||
		value.observedAtMs < 0 ||
		value.expiresAtMs <= value.observedAtMs ||
		!localContainerPostgresqlBackendFamily(value.backendFamily) ||
		!publicCoordinate(value.hostPlatform) ||
		!publicCoordinate(value.engineApiRevision) ||
		!publicCoordinate(value.engineRevision) ||
		!publicCoordinate(value.runtimeRevision) ||
		!publicCoordinate(value.guestPlatform) ||
		!value.guestPlatform.startsWith("linux/") ||
		!["linux/", "darwin/", "windows/"].some((prefix) => value.hostPlatform.startsWith(prefix)) ||
		["darwin/", "windows/"].some((prefix) => value.hostPlatform.startsWith(prefix)) !==
			(value.vmRuntimeRevision !== undefined) ||
		(value.vmRuntimeRevision !== undefined && !publicCoordinate(value.vmRuntimeRevision))
	)
		throw new TypeError("Invalid local-container readiness.");
	if (
		!Object.keys(value).every((key) =>
			[
				"kind",
				"manifestFingerprint",
				"backendCertificationRevision",
				"state",
				"observedAtMs",
				"expiresAtMs",
				"backendFamily",
				"hostPlatform",
				"engineApiRevision",
				"engineRevision",
				"runtimeRevision",
				"guestPlatform",
				"vmRuntimeRevision",
				"engineReachable",
				"compatibilityVerified",
				"backendFamilyVerified",
				"hostPlatformVerified",
				"imageDigestPresent",
				"imageDigestVerified",
				"recipeVerified",
				"isolationVerified",
				"nonRootUserVerified",
				"noNewPrivilegesVerified",
				"readOnlyRootFilesystemVerified",
				"boundedFilesystemImportVerified",
				"noEngineSocketMountVerified",
				"noHostNetworkVerified",
				"noHostBindMountVerified",
				"destinationPinnedEgressDenyVerified",
				"metadataEgressDenyVerified",
				"linkLocalEgressDenyVerified",
				"loopbackEgressDenyVerified",
				"hostGatewayEgressDenyVerified",
				"dnsRebindingResistanceVerified",
				"cpuMemoryPidsTimeBoundsVerified",
				"cancellationVerified",
				"cleanupVerified",
				"artifactResolverReady",
				"credentialResolverReady",
				"secretDestructionVerified",
				"limitationRefs",
				"attestationRefs",
			].includes(key),
		)
	)
		throw new TypeError("Readiness contains private or unsupported material.");
	for (const field of [
		"engineReachable",
		"compatibilityVerified",
		"backendFamilyVerified",
		"hostPlatformVerified",
		"imageDigestPresent",
		"imageDigestVerified",
		"recipeVerified",
		"isolationVerified",
		"nonRootUserVerified",
		"noNewPrivilegesVerified",
		"readOnlyRootFilesystemVerified",
		"boundedFilesystemImportVerified",
		"noEngineSocketMountVerified",
		"noHostNetworkVerified",
		"noHostBindMountVerified",
		"destinationPinnedEgressDenyVerified",
		"metadataEgressDenyVerified",
		"linkLocalEgressDenyVerified",
		"loopbackEgressDenyVerified",
		"hostGatewayEgressDenyVerified",
		"dnsRebindingResistanceVerified",
		"cpuMemoryPidsTimeBoundsVerified",
		"cancellationVerified",
		"cleanupVerified",
		"artifactResolverReady",
		"credentialResolverReady",
		"secretDestructionVerified",
	] as const)
		if (typeof value[field] !== "boolean")
			throw new TypeError("Invalid local-container readiness proof.");
	const allReadyProofsVerified =
		value.engineReachable &&
		value.compatibilityVerified &&
		value.backendFamilyVerified &&
		value.hostPlatformVerified &&
		value.imageDigestPresent &&
		value.imageDigestVerified &&
		value.recipeVerified &&
		value.isolationVerified &&
		value.nonRootUserVerified &&
		value.noNewPrivilegesVerified &&
		value.readOnlyRootFilesystemVerified &&
		value.boundedFilesystemImportVerified &&
		value.noEngineSocketMountVerified &&
		value.noHostNetworkVerified &&
		value.noHostBindMountVerified &&
		value.destinationPinnedEgressDenyVerified &&
		value.metadataEgressDenyVerified &&
		value.linkLocalEgressDenyVerified &&
		value.loopbackEgressDenyVerified &&
		value.hostGatewayEgressDenyVerified &&
		value.dnsRebindingResistanceVerified &&
		value.cpuMemoryPidsTimeBoundsVerified &&
		value.cancellationVerified &&
		value.cleanupVerified &&
		value.artifactResolverReady &&
		value.credentialResolverReady &&
		value.secretDestructionVerified;
	if (value.state === "ready" && !allReadyProofsVerified)
		throw new TypeError("Ready local-container readiness lacks D613 proof booleans.");
	const limitationRefs = refs(value.limitationRefs);
	const attestationRefs = refs(value.attestationRefs);
	const proofPolicy = requiredProofPolicy(value.backendFamily);
	if (
		value.state === "ready" &&
		(!includesEveryRef(limitationRefs, proofPolicy.refs) ||
			!includesEveryAttestationPrefix(attestationRefs, proofPolicy.attestationPrefixes))
	)
		throw new TypeError("Ready local-container readiness lacks D613 proof refs.");
	return Object.freeze({
		kind: value.kind,
		manifestFingerprint: value.manifestFingerprint,
		backendCertificationRevision: value.backendCertificationRevision,
		state: value.state,
		observedAtMs: value.observedAtMs,
		expiresAtMs: value.expiresAtMs,
		backendFamily: value.backendFamily,
		hostPlatform: value.hostPlatform,
		engineApiRevision: value.engineApiRevision,
		engineRevision: value.engineRevision,
		runtimeRevision: value.runtimeRevision,
		guestPlatform: value.guestPlatform,
		...(value.vmRuntimeRevision === undefined
			? {}
			: { vmRuntimeRevision: value.vmRuntimeRevision }),
		engineReachable: value.engineReachable,
		compatibilityVerified: value.compatibilityVerified,
		backendFamilyVerified: value.backendFamilyVerified,
		hostPlatformVerified: value.hostPlatformVerified,
		imageDigestPresent: value.imageDigestPresent,
		imageDigestVerified: value.imageDigestVerified,
		recipeVerified: value.recipeVerified,
		isolationVerified: value.isolationVerified,
		nonRootUserVerified: value.nonRootUserVerified,
		noNewPrivilegesVerified: value.noNewPrivilegesVerified,
		readOnlyRootFilesystemVerified: value.readOnlyRootFilesystemVerified,
		boundedFilesystemImportVerified: value.boundedFilesystemImportVerified,
		noEngineSocketMountVerified: value.noEngineSocketMountVerified,
		noHostNetworkVerified: value.noHostNetworkVerified,
		noHostBindMountVerified: value.noHostBindMountVerified,
		destinationPinnedEgressDenyVerified: value.destinationPinnedEgressDenyVerified,
		metadataEgressDenyVerified: value.metadataEgressDenyVerified,
		linkLocalEgressDenyVerified: value.linkLocalEgressDenyVerified,
		loopbackEgressDenyVerified: value.loopbackEgressDenyVerified,
		hostGatewayEgressDenyVerified: value.hostGatewayEgressDenyVerified,
		dnsRebindingResistanceVerified: value.dnsRebindingResistanceVerified,
		cpuMemoryPidsTimeBoundsVerified: value.cpuMemoryPidsTimeBoundsVerified,
		cancellationVerified: value.cancellationVerified,
		cleanupVerified: value.cleanupVerified,
		artifactResolverReady: value.artifactResolverReady,
		credentialResolverReady: value.credentialResolverReady,
		secretDestructionVerified: value.secretDestructionVerified,
		limitationRefs,
		attestationRefs,
	});
}

export function localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
	value: LocalContainerPostgresqlDockerEngineApiV0Preflight,
): LocalContainerPostgresqlReadiness {
	if (
		!plain(value) ||
		value.kind !== "local-container-postgresql-docker-engine-api-v0-preflight" ||
		!["docker-engine", "podman", "unknown", "unavailable"].includes(value.detectedBackend) ||
		!Object.keys(value).every((key) =>
			[
				"kind",
				"manifestFingerprint",
				"backendCertificationRevision",
				"detectedBackend",
				"observedAtMs",
				"expiresAtMs",
				"hostPlatform",
				"engineApiRevision",
				"engineRevision",
				"runtimeRevision",
				"guestPlatform",
				"vmRuntimeRevision",
				"engineReachable",
				"compatibilityVerified",
				"hostPlatformVerified",
				"imageDigestPresent",
				"imageDigestVerified",
				"recipeVerified",
				"isolationVerified",
				"nonRootUserVerified",
				"noNewPrivilegesVerified",
				"readOnlyRootFilesystemVerified",
				"boundedFilesystemImportVerified",
				"noEngineSocketMountVerified",
				"noHostNetworkVerified",
				"noHostBindMountVerified",
				"destinationPinnedEgressDenyVerified",
				"metadataEgressDenyVerified",
				"linkLocalEgressDenyVerified",
				"loopbackEgressDenyVerified",
				"hostGatewayEgressDenyVerified",
				"dnsRebindingResistanceVerified",
				"cpuMemoryPidsTimeBoundsVerified",
				"cancellationVerified",
				"cleanupVerified",
				"artifactResolverReady",
				"credentialResolverReady",
				"secretDestructionVerified",
				"limitationRefs",
				"attestationRefs",
			].includes(key),
		)
	)
		throw new TypeError("Invalid Docker Engine API v0 preflight.");
	for (const field of [
		"engineReachable",
		"compatibilityVerified",
		"hostPlatformVerified",
		"imageDigestPresent",
		"imageDigestVerified",
		"recipeVerified",
		"isolationVerified",
		"nonRootUserVerified",
		"noNewPrivilegesVerified",
		"readOnlyRootFilesystemVerified",
		"boundedFilesystemImportVerified",
		"noEngineSocketMountVerified",
		"noHostNetworkVerified",
		"noHostBindMountVerified",
		"destinationPinnedEgressDenyVerified",
		"metadataEgressDenyVerified",
		"linkLocalEgressDenyVerified",
		"loopbackEgressDenyVerified",
		"hostGatewayEgressDenyVerified",
		"dnsRebindingResistanceVerified",
		"cpuMemoryPidsTimeBoundsVerified",
		"cancellationVerified",
		"cleanupVerified",
		"artifactResolverReady",
		"credentialResolverReady",
		"secretDestructionVerified",
	] as const)
		if (typeof value[field] !== "boolean")
			throw new TypeError("Invalid Docker Engine API v0 preflight proof.");
	const backendVerified = value.detectedBackend === "docker-engine";
	const preflightRefs = refs(value.limitationRefs);
	const preflightAttestationRefs = refs(value.attestationRefs);
	const allRequiredProofRefsPresent =
		includesEveryRef(preflightRefs, D613_DOCKER_ENGINE_API_V0_PROOF_REFS) &&
		includesEveryAttestationPrefix(
			preflightAttestationRefs,
			D613_DOCKER_ENGINE_API_V0_ATTESTATION_PREFIXES,
		);
	const allRequiredProofsVerified =
		value.engineReachable &&
		value.compatibilityVerified &&
		value.hostPlatformVerified &&
		value.imageDigestPresent &&
		value.imageDigestVerified &&
		value.recipeVerified &&
		value.isolationVerified &&
		value.nonRootUserVerified &&
		value.noNewPrivilegesVerified &&
		value.readOnlyRootFilesystemVerified &&
		value.boundedFilesystemImportVerified &&
		value.noEngineSocketMountVerified &&
		value.noHostNetworkVerified &&
		value.noHostBindMountVerified &&
		value.destinationPinnedEgressDenyVerified &&
		value.metadataEgressDenyVerified &&
		value.linkLocalEgressDenyVerified &&
		value.loopbackEgressDenyVerified &&
		value.hostGatewayEgressDenyVerified &&
		value.dnsRebindingResistanceVerified &&
		value.cpuMemoryPidsTimeBoundsVerified &&
		value.cancellationVerified &&
		value.cleanupVerified &&
		value.artifactResolverReady &&
		value.credentialResolverReady &&
		value.secretDestructionVerified;
	const ready = backendVerified && allRequiredProofsVerified && allRequiredProofRefsPresent;
	const limitationRefs =
		value.detectedBackend === "docker-engine"
			? preflightRefs
			: [
					...preflightRefs,
					{
						kind: "limitation",
						id: `unsupported-${value.detectedBackend}-backend`,
					} satisfies SourceRef,
				];
	return localContainerPostgresqlReadiness({
		kind: "local-container-postgresql-readiness",
		manifestFingerprint: value.manifestFingerprint,
		backendCertificationRevision: value.backendCertificationRevision,
		state: ready ? "ready" : "unavailable",
		observedAtMs: value.observedAtMs,
		expiresAtMs: value.expiresAtMs,
		backendFamily: LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY,
		hostPlatform: value.hostPlatform,
		engineApiRevision: value.engineApiRevision,
		engineRevision: value.engineRevision,
		runtimeRevision: value.runtimeRevision,
		guestPlatform: value.guestPlatform,
		...(value.vmRuntimeRevision === undefined
			? {}
			: { vmRuntimeRevision: value.vmRuntimeRevision }),
		engineReachable: value.engineReachable && backendVerified,
		compatibilityVerified: value.compatibilityVerified && backendVerified,
		backendFamilyVerified: backendVerified,
		hostPlatformVerified: value.hostPlatformVerified && backendVerified,
		imageDigestPresent: value.imageDigestPresent && backendVerified,
		imageDigestVerified: value.imageDigestVerified && backendVerified,
		recipeVerified: value.recipeVerified && backendVerified,
		isolationVerified: value.isolationVerified && backendVerified,
		nonRootUserVerified: value.nonRootUserVerified && backendVerified,
		noNewPrivilegesVerified: value.noNewPrivilegesVerified && backendVerified,
		readOnlyRootFilesystemVerified: value.readOnlyRootFilesystemVerified && backendVerified,
		boundedFilesystemImportVerified: value.boundedFilesystemImportVerified && backendVerified,
		noEngineSocketMountVerified: value.noEngineSocketMountVerified && backendVerified,
		noHostNetworkVerified: value.noHostNetworkVerified && backendVerified,
		noHostBindMountVerified: value.noHostBindMountVerified && backendVerified,
		destinationPinnedEgressDenyVerified:
			value.destinationPinnedEgressDenyVerified && backendVerified,
		metadataEgressDenyVerified: value.metadataEgressDenyVerified && backendVerified,
		linkLocalEgressDenyVerified: value.linkLocalEgressDenyVerified && backendVerified,
		loopbackEgressDenyVerified: value.loopbackEgressDenyVerified && backendVerified,
		hostGatewayEgressDenyVerified: value.hostGatewayEgressDenyVerified && backendVerified,
		dnsRebindingResistanceVerified: value.dnsRebindingResistanceVerified && backendVerified,
		cpuMemoryPidsTimeBoundsVerified: value.cpuMemoryPidsTimeBoundsVerified && backendVerified,
		cancellationVerified: value.cancellationVerified && backendVerified,
		cleanupVerified: value.cleanupVerified && backendVerified,
		artifactResolverReady: value.artifactResolverReady && backendVerified,
		credentialResolverReady: value.credentialResolverReady && backendVerified,
		secretDestructionVerified: value.secretDestructionVerified && backendVerified,
		limitationRefs,
		attestationRefs: preflightAttestationRefs,
	});
}

export function localContainerPostgresqlPodmanLibpodApiV0RootlessPreflightReadiness(
	value: LocalContainerPostgresqlPodmanLibpodApiV0RootlessPreflight,
): LocalContainerPostgresqlReadiness {
	if (
		!plain(value) ||
		value.kind !== "local-container-postgresql-podman-libpod-api-v0-rootless-preflight" ||
		typeof value.rootlessVerified !== "boolean"
	)
		throw new TypeError("Invalid Podman Libpod API v0 rootless preflight.");
	const { kind: _kind, rootlessVerified, ...evidence } = value;
	const unavailable = localContainerPostgresqlReadiness({
		...evidence,
		kind: "local-container-postgresql-readiness",
		state: "unavailable",
		backendFamily: LOCAL_CONTAINER_POSTGRESQL_PODMAN_LIBPOD_API_V0_ROOTLESS_BACKEND_FAMILY,
		backendFamilyVerified: rootlessVerified,
	});
	const proofFields = [
		"engineReachable",
		"compatibilityVerified",
		"backendFamilyVerified",
		"hostPlatformVerified",
		"imageDigestPresent",
		"imageDigestVerified",
		"recipeVerified",
		"isolationVerified",
		"nonRootUserVerified",
		"noNewPrivilegesVerified",
		"readOnlyRootFilesystemVerified",
		"boundedFilesystemImportVerified",
		"noEngineSocketMountVerified",
		"noHostNetworkVerified",
		"noHostBindMountVerified",
		"destinationPinnedEgressDenyVerified",
		"metadataEgressDenyVerified",
		"linkLocalEgressDenyVerified",
		"loopbackEgressDenyVerified",
		"hostGatewayEgressDenyVerified",
		"dnsRebindingResistanceVerified",
		"cpuMemoryPidsTimeBoundsVerified",
		"cancellationVerified",
		"cleanupVerified",
		"artifactResolverReady",
		"credentialResolverReady",
		"secretDestructionVerified",
	] as const;
	if (!proofFields.every((field) => unavailable[field])) return unavailable;
	return localContainerPostgresqlReadiness({ ...unavailable, state: "ready" });
}

export function localContainerPostgresqlRuntime(
	graph: Graph,
	opts: LocalContainerPostgresqlRuntimeOptions,
): LocalContainerPostgresqlRuntimeBundle {
	if (!opts.admittedRunRequests.length || !opts.manifests.length || !opts.readiness.length)
		throw new TypeError("Container runtime requires admitted runs, manifests, and readiness.");
	if (opts.driver.compatibility !== LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY)
		throw new TypeError("Incompatible local-container driver.");
	const name = moduleName(graph, opts.name, "localContainerPostgresqlRuntime");
	const group = topology.group(graph, { name });
	const node = <T>(suffix: string) => group.node<T>([], null, { name: `${name}/${suffix}` });
	const admittedRunRequests = node<ToolProviderAdapterRunRequested>("admittedRunRequests");
	const runStatus = node<ToolProviderAdapterRunStatus>("runStatus");
	const outcomes = node<ExecutorOutcome>("outcomes");
	const phases = node<LocalContainerPostgresqlPhaseDetail>("phases");
	const cleanup = node<LocalContainerPostgresqlCleanupStatus>("cleanup");
	const issues = node<DataIssue>("issues");
	const audit = node<AgentRuntimeAuditRecord>("audit");
	const usage = node<ExecutorUsage & { readonly runId: string }>("usage");
	const movement = node<LocalContainerPostgresqlMovementEvidence>("movement");
	const cancellationProposals =
		node<LocalContainerPostgresqlCancellationProposal>("cancellationProposals");
	const cancellationAdmissions =
		node<LocalContainerPostgresqlCancellationAdmission>("cancellationAdmissions");
	const cancellationAcknowledgements = node<LocalContainerPostgresqlCancellationAcknowledgement>(
		"cancellationAcknowledgements",
	);
	const inputs = new Map<string, ToolProviderAdapterInput<PostgresqlQueryToolArguments>>();
	const manifests = new Map<string, LocalContainerPostgresqlManifest>();
	const ready = new Map<string, LocalContainerPostgresqlReadiness>();
	const active = new Map<string, Active>();
	const fingerprints = new Map<string, string>();
	const sessionOwners = new Map<string, string>();
	const proposals = new Map<string, LocalContainerPostgresqlCancellationProposal>();
	// The module's own writes end nowhere once its group is released or a holder ended the state
	// (graphrefly-ts:D193 (8)): work that ends after the release (a stop request, a driver call of
	// a run the dispose stopped) writes nothing. A holder's write is still refused by R-terminals.
	const emit = moduleWrite(group);
	const emitIssue = (code: string, message: string) =>
		emit(issues, Object.freeze({ kind: "issue", code, message, severity: "error" }));
	const closeStepBoundMs = opts.closeStepBoundMs ?? DEFAULT_CLOSE_STEP_BOUND_MS;
	// Every run active when closing began: the close settles each once.
	let closingRuns: readonly Active[] = [];
	// The shared closing flow (graphrefly-ts:D195): its signal replaces a disposed flag. The module
	// has no transport or store, and its driver no module-level close: the close's external work is
	// each active run's termination (stop, kill when the run has not settled, cleanup), which is the
	// in-flight wait. When its bound expires, each run not yet settled is settled canceled
	// (`runtime-disposed`), the outcome and run status a dispose writes for a run it stopped.
	const closing = moduleClosing({
		graph,
		group,
		name,
		release: () => group.release({ reason: `${name}:dispose` }),
		issue: emitIssue,
		stepBoundMs: opts.closeStepBoundMs,
		onClosing: () => {
			// A run whose container had already exited is only cleaned up; every other run is stopped.
			// Each is then settled once by settleDisposed (graphrefly-ts:D199 (1)).
			closingRuns = [...active.values()];
			for (const run of closingRuns)
				closing.track(
					(run.exited ? cleanupOnce(run) : terminateOnce(run)).then(() => settleDisposed(run)),
				);
		},
		inFlightBoundMs: () =>
			closeStepBoundMs + Math.max(0, ...closingRuns.map((run) => run.manifest.stopGraceMs)),
		onExpired: () => {
			for (const run of closingRuns) settleDisposed(run);
		},
		onClosed: () => {
			active.clear();
			inputs.clear();
			manifests.clear();
			ready.clear();
			proposals.clear();
			fingerprints.clear();
			sessionOwners.clear();
		},
	});
	const phase = (run: Active, value: LocalContainerPostgresqlPhase) => {
		emit(
			phases,
			Object.freeze({
				kind: "local-container-postgresql-phase-detail",
				runId: run.request.runId,
				attempt: run.request.attempt,
				environmentRevision: String(run.request.metadata?.executionEnvironmentRevision),
				manifestFingerprint: run.manifest.fingerprint,
				sessionEpoch: run.context.sessionEpoch,
				phase: value,
				occurredAtMs: opts.now?.(),
			}),
		);
		emit(
			audit,
			Object.freeze({
				id: canonicalTupleKey([
					"local-container-postgresql-audit",
					run.request.runId,
					String(run.request.attempt),
					value,
				]),
				kind: `local-container-postgresql-${value}`,
				subjectId: run.request.runId,
				metadata: Object.freeze({
					attempt: run.request.attempt,
					environmentRevision: run.request.metadata?.executionEnvironmentRevision,
					manifestFingerprint: run.manifest.fingerprint,
					sessionEpoch: run.context.sessionEpoch,
				}),
			}),
		);
	};
	const cleanupOnce = (run: Active): Promise<void> => {
		if (run.cleanupPromise) return run.cleanupPromise;
		run.cleanupPromise = (async () => {
			phase(run, "removing");
			let failed = false;
			try {
				if (run.binding !== undefined) await opts.driver.remove(run.binding, run.context);
			} catch {
				failed = true;
			}
			phase(run, "cleaning");
			try {
				await opts.driver.cleanup(run.context);
			} catch {
				failed = true;
			}
			const issue = failed
				? Object.freeze({
						kind: "issue",
						code: "local-container-cleanup-failed",
						message: "Container cleanup could not be verified.",
						severity: "error",
					} satisfies DataIssue)
				: undefined;
			emit(
				cleanup,
				Object.freeze({
					kind: "local-container-postgresql-cleanup-status",
					runId: run.request.runId,
					attempt: run.request.attempt,
					state: failed ? "failed" : "succeeded",
					...(issue ? { issue } : {}),
				}),
			);
			if (issue) emit(issues, issue);
		})();
		return run.cleanupPromise;
	};
	const terminateOnce = (run: Active): Promise<void> => {
		if (run.terminationPromise) return run.terminationPromise;
		run.cancelled = true;
		run.abortController.abort("local-container-termination");
		phase(run, "stop-requested");
		run.terminationPromise = (async () => {
			void Promise.resolve()
				.then(() => opts.driver.stop(run.binding, run.context, run.manifest.stopGraceMs))
				.catch(() => emitIssue("local-container-stop-failed", "Container stop request failed."));
			// The stop grace is waited only while the run has not settled: once its own driver work has
			// ended, the termination goes on to cleanup at once. Its expiry only makes the host kill the
			// container, so it stays on the host's timers; the kill-requested record of that act does
			// not make it the graph's (graphrefly-ts:D223 (3), D232).
			let timer: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				run.exit,
				new Promise<void>((resolve) => {
					timer = setTimeout(resolve, run.manifest.stopGraceMs);
				}),
			]);
			clearTimeout(timer);
			if (!run.exited && !run.settled) {
				phase(run, "kill-requested");
				try {
					await opts.driver.kill(run.binding, run.context);
				} catch {
					emitIssue("local-container-kill-failed", "Container kill request failed.");
				}
			}
			await cleanupOnce(run);
		})();
		return run.terminationPromise;
	};
	/**
	 * Settles a run active when closing began, once (graphrefly-ts:D199 (1)): with what its driver
	 * answered when that was a result, or any answer given before closing began; canceled
	 * (`runtime-disposed`) when the close's stop ended it with an error, or nothing answered before
	 * the bound expired.
	 */
	const settleDisposed = (run: Active) => {
		if (run.settled) return;
		const answer = run.answer;
		// What first stopped the run names its outcome: a user cancellation admitted before closing
		// keeps its own reason, whatever the driver then answered.
		if (answer !== undefined && (run.userCanceled || answer.beforeClosing || !answer.failed)) {
			answer.publish();
			return;
		}
		run.settled = true;
		phase(run, "settled");
		const outcome = Object.freeze({
			kind: "canceled" as const,
			outcomeId: canonicalTupleKey([
				"local-container-postgresql-outcome",
				run.request.runId,
				String(run.request.attempt),
			]),
			requestId: run.request.requestId,
			operationId: run.request.operationId,
			routeId: run.request.routeId ?? "route:unavailable",
			executorId: run.request.executorId ?? "postgresql:tool-executor",
			profileId: run.request.profileId ?? "postgresql:local-container",
			attempt: run.request.attempt,
			inputId: run.request.adapterInputId,
			inputKind: "tool-call" as const,
			reason: run.userCanceled ? "admitted-user-cancellation" : "runtime-disposed",
			metadata: Object.freeze({
				runId: run.request.runId,
				executionEnvironmentRevision: run.request.metadata?.executionEnvironmentRevision,
				manifestFingerprint: run.manifest.fingerprint,
				sessionEpoch: run.context.sessionEpoch,
				// The kind of the error the run's driver work threw once stopped (graphrefly-ts:D201 (2)).
				...(answer?.errorType === undefined ? {} : { errorType: answer.errorType }),
			}),
		} satisfies ExecutorOutcome);
		emit(outcomes, outcome);
		emit(
			runStatus,
			Object.freeze({
				kind: "tool-provider-adapter-run-status",
				runId: run.request.runId,
				adapterInputId: run.request.adapterInputId,
				requestId: run.request.requestId,
				operationId: run.request.operationId,
				status: "canceled",
				attempt: run.request.attempt,
				outcomeId: outcome.outcomeId,
			}),
		);
		active.delete(run.request.runId);
	};
	/** A container created after the run's cleanup read no binding: remove it on its own. */
	const removeLate = async (run: Active, binding: unknown) => {
		try {
			await opts.driver.remove(binding, run.context);
		} catch {
			emitIssue("local-container-cleanup-failed", "Container cleanup could not be verified.");
		}
	};
	const execute = (raw: ToolProviderAdapterRunRequested) => {
		// Once closing has begun, no new run starts (graphrefly-ts:D195).
		if (closing.closing) return;
		if (!plain(raw)) {
			emitIssue("local-container-run-invalid", "Admitted run was not inert plain data.");
			return;
		}
		if (
			![
				raw.runId,
				raw.adapterInputId,
				raw.requestId,
				raw.operationId,
				raw.providerId,
				raw.executorId,
				raw.profileId,
				raw.reason,
			].every(boundedText) ||
			(raw.routeId !== undefined && !boundedText(raw.routeId)) ||
			!Number.isSafeInteger(raw.attempt) ||
			raw.attempt < 1
		) {
			emitIssue("local-container-run-invalid", "Admitted run coordinates were invalid.");
			return;
		}
		const metadata = raw.metadata;
		const manifestFingerprint = metadata?.executionManifestFingerprint;
		const sessionEpoch = metadata?.executionSessionEpoch;
		const environmentId = metadata?.executionEnvironmentId;
		const environmentRevision = metadata?.executionEnvironmentRevision;
		const fingerprint = JSON.stringify([
			raw.kind,
			raw.runId,
			raw.adapterInputId,
			raw.requestId,
			raw.operationId,
			raw.routeId,
			raw.providerId,
			raw.executorId,
			raw.profileId,
			raw.attempt,
			raw.reason,
			metadata?.executionEnvironmentId,
			environmentRevision,
			metadata?.executionEnvironmentLocality,
			metadata?.executionEnvironmentBindingKind,
			manifestFingerprint,
			sessionEpoch,
		]);
		const input = inputs.get(raw.adapterInputId);
		const manifest =
			typeof manifestFingerprint === "string" ? manifests.get(manifestFingerprint) : undefined;
		const posture =
			typeof manifestFingerprint === "string" ? ready.get(manifestFingerprint) : undefined;
		if (
			!input ||
			!manifest ||
			!posture ||
			metadata?.executionEnvironmentLocality !== "local" ||
			metadata?.executionEnvironmentBindingKind !== "local-container" ||
			!publicCoordinate(environmentId) ||
			!publicCoordinate(sessionEpoch) ||
			!publicCoordinate(environmentRevision) ||
			manifest.backendFamily !== posture.backendFamily ||
			posture.backendCertificationRevision !== manifest.backendCertificationRevision ||
			posture.state !== "ready" ||
			posture.observedAtMs > (opts.now?.() ?? Date.now()) ||
			posture.expiresAtMs <= (opts.now?.() ?? Date.now()) ||
			![
				posture.engineReachable,
				posture.compatibilityVerified,
				posture.backendFamilyVerified,
				posture.hostPlatformVerified,
				posture.imageDigestPresent,
				posture.imageDigestVerified,
				posture.recipeVerified,
				posture.isolationVerified,
				posture.nonRootUserVerified,
				posture.noNewPrivilegesVerified,
				posture.readOnlyRootFilesystemVerified,
				posture.boundedFilesystemImportVerified,
				posture.noEngineSocketMountVerified,
				posture.noHostNetworkVerified,
				posture.noHostBindMountVerified,
				posture.destinationPinnedEgressDenyVerified,
				posture.metadataEgressDenyVerified,
				posture.linkLocalEgressDenyVerified,
				posture.loopbackEgressDenyVerified,
				posture.hostGatewayEgressDenyVerified,
				posture.dnsRebindingResistanceVerified,
				posture.cpuMemoryPidsTimeBoundsVerified,
				posture.cancellationVerified,
				posture.cleanupVerified,
				posture.artifactResolverReady,
				posture.credentialResolverReady,
				posture.secretDestructionVerified,
			].every(Boolean)
		) {
			emitIssue(
				"local-container-admission-blocked",
				"Exact ready local-container evidence was not available.",
			);
			return;
		}
		if (
			!plain(input) ||
			input.requestId !== raw.requestId ||
			input.operationId !== raw.operationId ||
			input.routeId !== raw.routeId ||
			input.providerId !== raw.providerId ||
			input.executorId !== raw.executorId ||
			input.profileId !== raw.profileId ||
			input.status !== "ready" ||
			input.toolName !== "postgresql.query"
		) {
			emitIssue(
				"local-container-input-mismatch",
				"Admitted run did not match a ready PostgreSQL input.",
			);
			return;
		}
		let safeArguments: PostgresqlQueryToolArguments;
		try {
			safeArguments = postgresqlQueryToolArgumentsFromIntent(
				input.toolCall?.arguments as PostgresqlQueryToolArguments,
			);
		} catch {
			emitIssue(
				"local-container-input-invalid",
				"PostgreSQL arguments were not bounded coordinate-only data.",
			);
			return;
		}
		const prior = fingerprints.get(raw.runId);
		if (prior !== undefined) {
			if (prior !== fingerprint)
				emitIssue(
					"local-container-run-conflict",
					"Run identity was reused with different immutable coordinates.",
				);
			return;
		}
		fingerprints.set(raw.runId, fingerprint);
		const sessionOwner = sessionOwners.get(sessionEpoch);
		if (sessionOwner !== undefined && sessionOwner !== fingerprint) {
			emitIssue(
				"local-container-session-reused",
				"Container session epoch was already owned by another admitted attempt.",
			);
			return;
		}
		sessionOwners.set(sessionEpoch, fingerprint);
		const abortController = new AbortController();
		const context: LocalContainerPostgresqlDriverContext = Object.freeze({
			runId: raw.runId,
			attempt: raw.attempt,
			sessionEpoch,
			manifestFingerprint: manifest.fingerprint,
			signal: abortController.signal,
		});
		const safeRequest: ToolProviderAdapterRunRequested = Object.freeze({
			kind: "tool-provider-adapter-run-requested",
			runId: raw.runId,
			adapterInputId: raw.adapterInputId,
			requestId: raw.requestId,
			operationId: raw.operationId,
			routeId: raw.routeId,
			providerId: raw.providerId,
			executorId: raw.executorId,
			profileId: raw.profileId,
			attempt: raw.attempt,
			reason: raw.reason,
			metadata: Object.freeze({
				executionEnvironmentId: environmentId,
				executionEnvironmentRevision: environmentRevision,
				executionEnvironmentLocality: "local",
				executionEnvironmentBindingKind: "local-container",
				executionSessionEpoch: sessionEpoch,
				executionManifestFingerprint: manifest.fingerprint,
			}),
		});
		let markExited!: () => void;
		const exit = new Promise<void>((resolve) => {
			markExited = resolve;
		});
		const run: Active = {
			request: safeRequest,
			context,
			manifest,
			abortController,
			cancelled: false,
			settled: false,
			startedAtMs: opts.now?.() ?? Date.now(),
			exited: false,
			exit,
			markExited,
		};
		active.set(raw.runId, run);
		emit(admittedRunRequests, run.request);
		emit(
			runStatus,
			Object.freeze({
				kind: "tool-provider-adapter-run-status",
				runId: raw.runId,
				adapterInputId: raw.adapterInputId,
				requestId: raw.requestId,
				operationId: raw.operationId,
				status: "started",
				attempt: raw.attempt,
			}),
		);
		phase(run, "preparing");
		// The run's own driver work. Its termination (a cancellation or the close) is the bounded owner
		// of the run's stop and cleanup and is what the close waits for; this task is not waited for,
		// so that a driver call that ignores the run's abort cannot hold the close once the container
		// is killed and removed. Once the run is aborted, the task makes no further create, start or
		// wait call (a late prepare or create reply starts nothing), and a container it created after
		// the run's cleanup read no binding is removed on its own.
		const task = (async () => {
			let result: PostgresqlDriverQueryResult | undefined;
			let failure: DataIssue | undefined;
			let errorType: string | undefined;
			try {
				await opts.driver.prepare(context);
				abortController.signal.throwIfAborted();
				phase(run, "creating");
				const binding = await opts.driver.create(context, safeArguments);
				if (run.cleanupPromise === undefined) run.binding = binding;
				else await removeLate(run, binding);
				abortController.signal.throwIfAborted();
				phase(run, "starting");
				await opts.driver.start(run.binding, context);
				abortController.signal.throwIfAborted();
				phase(run, "running");
				phase(run, "waiting");
				result = safeDriverResult(await opts.driver.wait(run.binding, context));
			} catch (error: unknown) {
				// The kind of a driver error once the run was aborted (graphrefly-ts:D201 (2)): not the
				// module's own abort between driver calls (throwIfAborted gives the abort's reason), and not
				// an error thrown before any abort.
				if (abortController.signal.aborted && error !== abortController.signal.reason)
					errorType = driverErrorType(error);
				failure = Object.freeze({
					kind: "issue",
					code: run.cancelled ? "local-container-canceled" : "local-container-execution-failed",
					message: run.cancelled
						? "Container execution was canceled."
						: "Container execution failed.",
					severity: "error",
				});
			}
			run.exited = true;
			// Recorded once: by this task when the run settles while open, by the close's
			// settleDisposed for a run active when closing began (graphrefly-ts:D199 (1)).
			run.answer = {
				beforeClosing: !closing.closing,
				failed: failure !== undefined,
				...(errorType === undefined ? {} : { errorType }),
				publish: () => {
					if (run.settled) return;
					run.settled = true;
					phase(run, "settled");
					const base = {
						outcomeId: canonicalTupleKey([
							"local-container-postgresql-outcome",
							raw.runId,
							String(raw.attempt),
						]),
						requestId: raw.requestId,
						operationId: raw.operationId,
						routeId: raw.routeId ?? "route:unavailable",
						executorId: raw.executorId ?? "postgresql:tool-executor",
						profileId: raw.profileId ?? "postgresql:local-container",
						attempt: raw.attempt,
						inputId: raw.adapterInputId,
						inputKind: "tool-call",
						metadata: Object.freeze({
							runId: raw.runId,
							executionEnvironmentRevision: environmentRevision,
							manifestFingerprint,
							sessionEpoch,
						}),
					} as const;
					// A canceled record made from the driver's error names its kind (graphrefly-ts:D201 (2)).
					const outcome: ExecutorOutcome = run.userCanceled
						? Object.freeze({
								...base,
								kind: "canceled",
								reason: "admitted-user-cancellation",
								...(errorType === undefined
									? {}
									: { metadata: Object.freeze({ ...base.metadata, errorType }) }),
							})
						: failure
							? Object.freeze({
									...base,
									kind: "failure",
									error: failure,
									retryable: false,
									issues: [failure],
								})
							: Object.freeze({
									...base,
									kind: "result",
									result: {
										kind: "postgresql-query-result",
										value: Object.freeze({
											columns: Object.freeze([...(result?.columns ?? [])]),
											rowCount: result?.rowCount ?? result?.rows?.length ?? 0,
										}),
									},
								});
					emit(outcomes, outcome);
					emit(runStatus, {
						kind: "tool-provider-adapter-run-status",
						runId: raw.runId,
						adapterInputId: raw.adapterInputId,
						requestId: raw.requestId,
						operationId: raw.operationId,
						status: outcome.kind,
						attempt: raw.attempt,
						outcomeId: outcome.outcomeId,
					});
					const bytes = result?.byteLength ?? 0;
					emit(
						usage,
						Object.freeze({
							runId: raw.runId,
							latencyMs: Math.max(0, (opts.now?.() ?? Date.now()) - run.startedAtMs),
						}),
					);
					emit(
						movement,
						Object.freeze({
							kind: "local-container-postgresql-movement-evidence",
							runId: raw.runId,
							direction: "container-to-host",
							classification: "postgresql-query-result",
							bytes,
							truncated: false,
							...(result?.resultRef ? { artifactRefs: [result.resultRef] } : {}),
						}),
					);
					active.delete(raw.runId);
				},
			};
			run.markExited();
			await cleanupOnce(run);
			if (run.settled || closing.closing) {
				active.delete(raw.runId);
				return;
			}
			run.answer.publish();
		})();
		void task.catch(() =>
			emitIssue("local-container-execution-failed", "Container execution failed."),
		);
	};
	const requestCancel = (request: LocalContainerPostgresqlCancellationRequested) => {
		if (
			!plain(request) ||
			!Object.keys(request).every((key) =>
				[
					"kind",
					"cancellationId",
					"runId",
					"attempt",
					"environmentRevision",
					"manifestFingerprint",
					"sessionEpoch",
				].includes(key),
			) ||
			request.kind !== "local-container-postgresql-cancellation-requested" ||
			![
				request.cancellationId,
				request.runId,
				request.environmentRevision,
				request.manifestFingerprint,
				request.sessionEpoch,
			].every((value) => typeof value === "string" && SAFE.test(value)) ||
			!Number.isSafeInteger(request.attempt) ||
			request.attempt < 1
		) {
			emitIssue(
				"local-container-cancellation-invalid",
				"Cancellation request was not strict inert data.",
			);
			return;
		}
		const run = active.get(request.runId);
		if (
			!run ||
			request.attempt !== run.request.attempt ||
			request.environmentRevision !== run.request.metadata?.executionEnvironmentRevision ||
			request.manifestFingerprint !== run.manifest.fingerprint ||
			request.sessionEpoch !== run.context.sessionEpoch ||
			!SAFE.test(request.cancellationId)
		) {
			emitIssue(
				"local-container-cancellation-coordinate-mismatch",
				"Cancellation did not exactly match the active container attempt.",
			);
			return;
		}
		const proposal = Object.freeze({
			...request,
			kind: "local-container-postgresql-cancellation-proposal" as const,
			proposalId: canonicalTupleKey([
				"local-container-postgresql-cancel",
				request.cancellationId,
				request.runId,
			]),
		});
		proposals.set(proposal.proposalId, proposal);
		emit(cancellationProposals, proposal);
	};
	const decideCancel = (decision: LocalContainerPostgresqlCancellationDecision) => {
		if (
			!plain(decision) ||
			!Object.keys(decision).every((key) =>
				["kind", "decisionId", "proposalId", "outcome"].includes(key),
			) ||
			decision.kind !== "local-container-postgresql-cancellation-decision" ||
			![decision.decisionId, decision.proposalId].every(
				(value) => typeof value === "string" && value.length > 0 && value.length <= 512,
			) ||
			!(["admit", "block"] as const).includes(decision.outcome)
		) {
			emitIssue(
				"local-container-cancellation-decision-invalid",
				"Cancellation decision was not strict inert data.",
			);
			return;
		}
		const proposal = proposals.get(decision.proposalId);
		if (!proposal) {
			emitIssue(
				"local-container-cancellation-decision-missing",
				"Cancellation decision had no proposal.",
			);
			return;
		}
		proposals.delete(decision.proposalId);
		const run = active.get(proposal.runId);
		const admitted =
			decision.outcome === "admit" &&
			run &&
			!run.terminationPromise &&
			proposal.attempt === run.request.attempt &&
			proposal.manifestFingerprint === run.manifest.fingerprint &&
			proposal.sessionEpoch === run.context.sessionEpoch;
		emit(
			cancellationAdmissions,
			Object.freeze({
				kind: "local-container-postgresql-cancellation-admission",
				proposalId: proposal.proposalId,
				decisionId: decision.decisionId,
				runId: proposal.runId,
				state: admitted ? "admitted" : "blocked",
			}),
		);
		if (admitted && run) {
			emit(
				cancellationAcknowledgements,
				Object.freeze({
					kind: "local-container-postgresql-cancellation-acknowledgement",
					proposalId: proposal.proposalId,
					runId: proposal.runId,
					state: "stop-requested",
				}),
			);
			run.userCanceled = true;
			closing.track(terminateOnce(run));
		}
	};
	// Every input goes through the closing; once closing has begun a late delivery starts nothing.
	const inputSinks = [
		opts.inputs.subscribe((incoming) => {
			if (closing.closing) return;
			for (const m of incoming) {
				if (m[0] === "DATA") {
					try {
						const v = snapshotInput(m[1] as ToolProviderAdapterInput<PostgresqlQueryToolArguments>);
						inputs.set(v.adapterInputId, v);
					} catch {
						emitIssue(
							"local-container-input-invalid",
							"PostgreSQL input was not strict inert data.",
						);
					}
				}
			}
		}),
		...opts.manifests.map((n) =>
			n.subscribe((incoming) => {
				if (closing.closing) return;
				for (const m of incoming) {
					if (m[0] === "DATA") {
						try {
							const v = localContainerPostgresqlManifest(m[1] as LocalContainerPostgresqlManifest);
							const prior = manifests.get(v.fingerprint);
							if (prior && JSON.stringify(prior) !== JSON.stringify(v)) {
								emitIssue(
									"local-container-manifest-conflict",
									"Manifest fingerprint was reused with different immutable content.",
								);
								continue;
							}
							manifests.set(v.fingerprint, v);
						} catch {
							emitIssue("local-container-manifest-invalid", "Manifest was invalid.");
						}
					}
				}
			}),
		),
		...opts.readiness.map((n) =>
			n.subscribe((incoming) => {
				if (closing.closing) return;
				for (const m of incoming) {
					if (m[0] === "DATA") {
						try {
							const v = localContainerPostgresqlReadiness(
								m[1] as LocalContainerPostgresqlReadiness,
							);
							ready.set(v.manifestFingerprint, v);
						} catch {
							emitIssue("local-container-readiness-invalid", "Readiness was invalid.");
						}
					}
				}
			}),
		),
		...opts.admittedRunRequests.map((n) =>
			n.subscribe((incoming) => {
				if (closing.closing) return;
				for (const m of incoming) {
					if (m[0] === "DATA") execute(m[1] as ToolProviderAdapterRunRequested);
				}
			}),
		),
		...(opts.cancellationRequests ?? []).map((n) =>
			n.subscribe((incoming) => {
				if (closing.closing) return;
				for (const m of incoming) {
					if (m[0] === "DATA") requestCancel(m[1] as LocalContainerPostgresqlCancellationRequested);
				}
			}),
		),
		...(opts.cancellationDecisions ?? []).map((n) =>
			n.subscribe((incoming) => {
				if (closing.closing) return;
				for (const m of incoming) {
					if (m[0] === "DATA") decideCancel(m[1] as LocalContainerPostgresqlCancellationDecision);
				}
			}),
		),
	];
	for (const unsubscribe of inputSinks) closing.input(unsubscribe);
	return Object.freeze({
		admittedRunRequests,
		runStatus,
		outcomes,
		phases,
		cleanup,
		issues,
		audit,
		usage,
		movement,
		cancellationProposals,
		cancellationAdmissions,
		cancellationAcknowledgements,
		dispose: () => closing.dispose(),
	});
}

function refs(value: readonly SourceRef[]): readonly SourceRef[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > 32)
		throw new TypeError("Invalid attestation refs.");
	return Object.freeze(
		value.map((ref) => {
			if (
				!plain(ref) ||
				!publicCoordinate(ref.kind) ||
				!publicSourceRefId(ref) ||
				ref.metadata !== undefined
			)
				throw new TypeError("Invalid attestation ref.");
			return Object.freeze({ kind: ref.kind, id: ref.id });
		}),
	);
}

function includesEveryRef(refs: readonly SourceRef[], required: readonly SourceRef[]): boolean {
	return required.every((requiredRef) =>
		refs.some((ref) => ref.kind === requiredRef.kind && ref.id === requiredRef.id),
	);
}

function includesEveryAttestationPrefix(
	refs: readonly SourceRef[],
	required: readonly string[],
): boolean {
	return required.every((prefix) =>
		refs.some((ref) => {
			const refPrefix = `${prefix}:`;
			if (ref.kind !== "attestation" || !ref.id.startsWith(refPrefix)) return false;
			return BOUNDED_ATTESTATION_EVIDENCE_SEGMENT.test(ref.id.slice(refPrefix.length));
		}),
	);
}

function publicSourceRefId(ref: SourceRef): boolean {
	if (ref.kind === "attestation" && typeof ref.id === "string") {
		for (const prefix of [
			...D613_DOCKER_ENGINE_API_V0_ATTESTATION_PREFIXES,
			...D645_PODMAN_LIBPOD_API_V0_ROOTLESS_ATTESTATION_PREFIXES,
		]) {
			const refPrefix = `${prefix}:`;
			if (ref.id.startsWith(refPrefix)) {
				return (
					BOUNDED_ATTESTATION_EVIDENCE_SEGMENT.test(ref.id.slice(refPrefix.length)) &&
					publicCoordinate(ref.id)
				);
			}
		}
		return publicCoordinate(ref.id);
	}
	return (
		publicCoordinate(ref.id) ||
		[
			...D613_DOCKER_ENGINE_API_V0_PROOF_REFS,
			...D645_PODMAN_LIBPOD_API_V0_ROOTLESS_PROOF_REFS,
		].some((required) => ref.kind === required.kind && ref.id === required.id)
	);
}

function publicCoordinate(value: unknown): value is string {
	if (typeof value !== "string" || !SAFE.test(value)) return false;
	const lower = value.toLowerCase();
	const compact = lower.replace(/[^a-z0-9]+/g, "");
	const tokens = lower.split(/[^a-z0-9]+/u).filter(Boolean);
	return (
		!PRIVATE_COMPACT_MATERIAL.some((term) => compact.includes(term)) &&
		!tokens.some((token) => PRIVATE_TOKEN_MATERIAL.includes(token))
	);
}
function plain(value: unknown, seen = new Set<object>()): boolean {
	if (value === null || ["string", "boolean", "undefined"].includes(typeof value)) return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (
		typeof value !== "object" ||
		(Array.isArray(value) &&
			(value.length > 256 ||
				Object.keys(value).length !== value.length ||
				!value.every((v) => plain(v, seen))))
	)
		return false;
	if (seen.has(value as object)) return false;
	seen.add(value as object);
	const proto = Object.getPrototypeOf(value);
	if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false;
	const descriptors = Object.values(Object.getOwnPropertyDescriptors(value));
	if (descriptors.length > 256) return false;
	for (const descriptor of descriptors) {
		if (
			descriptor.get ||
			descriptor.set ||
			!("value" in descriptor) ||
			!plain(descriptor.value, seen)
		)
			return false;
	}
	seen.delete(value as object);
	return true;
}

function snapshotInput(
	value: ToolProviderAdapterInput<PostgresqlQueryToolArguments>,
): ToolProviderAdapterInput<PostgresqlQueryToolArguments> {
	if (
		!plain(value) ||
		!boundedText(value.adapterInputId) ||
		value.toolCall?.kind !== "tool-call" ||
		!boundedText(value.toolCall.toolName) ||
		!boundedText(value.toolCall.operation) ||
		value.toolCall.arguments === undefined
	)
		throw new TypeError("Invalid input.");
	const args = postgresqlQueryToolArgumentsFromIntent(value.toolCall.arguments);
	return Object.freeze({
		...value,
		toolCall: Object.freeze({
			...value.toolCall,
			kind: "tool-call",
			toolName: value.toolCall.toolName,
			operation: value.toolCall.operation,
			arguments: args,
		}),
		policies: Object.freeze(
			[...(value.policies ?? [])].map((policy) => Object.freeze({ ...policy })),
		),
	});
}

function boundedText(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 32 || code === 127) return false;
	}
	return true;
}

function safeDriverResult(value: PostgresqlDriverQueryResult): PostgresqlDriverQueryResult {
	if (!plain(value) || !Array.isArray(value.columns) || value.columns.length > 128)
		throw new TypeError("Invalid PostgreSQL driver result.");
	const columns = value.columns.map((column) => {
		if (typeof column !== "string" || column.length === 0 || column.length > 255)
			throw new TypeError("Invalid PostgreSQL result column.");
		return column;
	});
	const rowCount = value.rowCount ?? value.rows?.length ?? 0;
	const byteLength = value.byteLength ?? 0;
	if (
		!Number.isSafeInteger(rowCount) ||
		rowCount < 0 ||
		!Number.isSafeInteger(byteLength) ||
		byteLength < 0 ||
		byteLength > 1_000_000_000
	)
		throw new TypeError("Invalid PostgreSQL result measures.");
	let resultRef: SourceRef | undefined;
	if (value.resultRef !== undefined) resultRef = refs([value.resultRef])[0];
	return Object.freeze({
		columns: Object.freeze(columns),
		rowCount,
		byteLength,
		...(resultRef ? { resultRef } : {}),
	});
}
