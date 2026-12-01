/** Test-only: the local-container-postgresql fixtures its tests and its closing harness share. */
import {
	LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY,
	LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
	type LocalContainerPostgresqlDockerEngineApiV0Preflight,
	type LocalContainerPostgresqlDriver,
	type LocalContainerPostgresqlManifest,
	type LocalContainerPostgresqlReadiness,
	localContainerPostgresqlManifest,
} from "../../executors/local-container-postgresql.js";
import { postgresqlToolProviderInputFromIntent } from "../../executors/postgresql-tool-provider.js";
import type { ToolProviderAdapterRunRequested } from "../../orchestration/index.js";

const digest = `sha256:${"a".repeat(64)}`;
export const d613DockerEngineApiV0ProofRefs = [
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
] as const;
export const d613DockerEngineApiV0AttestationRefs = [
	{ kind: "attestation", id: "docker-engine-api-v0:readiness:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:containment:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:network:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:cancellation-cleanup:1" },
] as const;
export const manifest = (
	patch: Partial<LocalContainerPostgresqlManifest> = {},
): LocalContainerPostgresqlManifest =>
	localContainerPostgresqlManifest({
		kind: "local-container-postgresql-manifest",
		manifestId: "manifest:pg",
		revision: "revision:1",
		fingerprint: "fingerprint:pg:1",
		imageDigest: digest,
		engineCompatibilityRevision: LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
		backendFamily: LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY,
		backendCertificationRevision: "docker-certification:linux-desktop:v0",
		recipeRevision: "postgresql-read-only-query-v1",
		sandboxRevision: "sandbox:1",
		mountPolicyRevision: "mount:1",
		networkPolicyRevision: "network:deny:1",
		resourcePolicyRevision: "resources:1",
		stopGraceMs: 10,
		attestationRefs: [{ kind: "attestation", id: "attestation:1" }],
		...patch,
	});
export const readiness = (
	patch: Partial<LocalContainerPostgresqlReadiness> = {},
): LocalContainerPostgresqlReadiness => ({
	kind: "local-container-postgresql-readiness",
	manifestFingerprint: "fingerprint:pg:1",
	backendCertificationRevision: "docker-certification:linux-desktop:v0",
	state: "ready",
	observedAtMs: 1,
	expiresAtMs: 1000,
	backendFamily: LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY,
	hostPlatform: "darwin/arm64",
	engineApiRevision: "docker-api:1.44",
	engineRevision: "docker-engine:24.0",
	runtimeRevision: "docker-desktop:4.27",
	guestPlatform: "linux/arm64",
	vmRuntimeRevision: "docker-desktop-vm:linuxkit:1",
	engineReachable: true,
	compatibilityVerified: true,
	backendFamilyVerified: true,
	hostPlatformVerified: true,
	imageDigestPresent: true,
	imageDigestVerified: true,
	recipeVerified: true,
	isolationVerified: true,
	nonRootUserVerified: true,
	noNewPrivilegesVerified: true,
	readOnlyRootFilesystemVerified: true,
	boundedFilesystemImportVerified: true,
	noEngineSocketMountVerified: true,
	noHostNetworkVerified: true,
	noHostBindMountVerified: true,
	destinationPinnedEgressDenyVerified: true,
	metadataEgressDenyVerified: true,
	linkLocalEgressDenyVerified: true,
	loopbackEgressDenyVerified: true,
	hostGatewayEgressDenyVerified: true,
	dnsRebindingResistanceVerified: true,
	cpuMemoryPidsTimeBoundsVerified: true,
	cancellationVerified: true,
	cleanupVerified: true,
	artifactResolverReady: true,
	credentialResolverReady: true,
	secretDestructionVerified: true,
	limitationRefs: d613DockerEngineApiV0ProofRefs,
	attestationRefs: d613DockerEngineApiV0AttestationRefs,
	...patch,
});
export const dockerPreflight = (
	patch: Partial<LocalContainerPostgresqlDockerEngineApiV0Preflight> = {},
): LocalContainerPostgresqlDockerEngineApiV0Preflight => ({
	kind: "local-container-postgresql-docker-engine-api-v0-preflight",
	manifestFingerprint: "fingerprint:pg:1",
	backendCertificationRevision: "docker-certification:linux-desktop:v0",
	detectedBackend: "docker-engine",
	observedAtMs: 1,
	expiresAtMs: 1000,
	hostPlatform: "darwin/arm64",
	engineApiRevision: "docker-api:1.44",
	engineRevision: "docker-engine:24.0",
	runtimeRevision: "docker-desktop:4.27",
	guestPlatform: "linux/arm64",
	vmRuntimeRevision: "docker-desktop-vm:linuxkit:1",
	engineReachable: true,
	compatibilityVerified: true,
	hostPlatformVerified: true,
	imageDigestPresent: true,
	imageDigestVerified: true,
	recipeVerified: true,
	isolationVerified: true,
	nonRootUserVerified: true,
	noNewPrivilegesVerified: true,
	readOnlyRootFilesystemVerified: true,
	boundedFilesystemImportVerified: true,
	noEngineSocketMountVerified: true,
	noHostNetworkVerified: true,
	noHostBindMountVerified: true,
	destinationPinnedEgressDenyVerified: true,
	metadataEgressDenyVerified: true,
	linkLocalEgressDenyVerified: true,
	loopbackEgressDenyVerified: true,
	hostGatewayEgressDenyVerified: true,
	dnsRebindingResistanceVerified: true,
	cpuMemoryPidsTimeBoundsVerified: true,
	cancellationVerified: true,
	cleanupVerified: true,
	artifactResolverReady: true,
	credentialResolverReady: true,
	secretDestructionVerified: true,
	limitationRefs: d613DockerEngineApiV0ProofRefs,
	attestationRefs: d613DockerEngineApiV0AttestationRefs,
	...patch,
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
	metadata: {
		executionEnvironmentId: "environment:container",
		executionEnvironmentRevision: "environment-revision:1",
		executionEnvironmentLocality: "local",
		executionEnvironmentBindingKind: "local-container",
		executionSessionEpoch: "epoch:1",
		executionManifestFingerprint: "fingerprint:pg:1",
	},
});
export const settle = async () => {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};

export function inertDriver(onPrepare: () => void = () => {}): LocalContainerPostgresqlDriver {
	return {
		compatibility: LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
		prepare: onPrepare,
		create() {
			return {};
		},
		start() {},
		wait() {
			return { columns: [], rows: [] };
		},
		stop() {},
		kill() {},
		remove() {},
		cleanup() {},
	};
}
