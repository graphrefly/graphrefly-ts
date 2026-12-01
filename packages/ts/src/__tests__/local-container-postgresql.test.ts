import { describe, expect, it, vi } from "vitest";
import {
	LOCAL_CONTAINER_POSTGRESQL_BACKEND_FAMILY,
	LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
	type LocalContainerPostgresqlCancellationDecision,
	type LocalContainerPostgresqlCancellationRequested,
	type LocalContainerPostgresqlDockerEngineApiV0Preflight,
	type LocalContainerPostgresqlDriver,
	type LocalContainerPostgresqlManifest,
	type LocalContainerPostgresqlReadiness,
	localContainerPostgresqlDockerEngineApiV0PreflightReadiness,
	localContainerPostgresqlManifest,
	localContainerPostgresqlReadiness,
	localContainerPostgresqlRuntime,
} from "../executors/local-container-postgresql.js";
import { postgresqlToolProviderInputFromIntent } from "../executors/postgresql-tool-provider.js";
import { graphTopology } from "../graph/blueprint.js";
import { graph } from "../graph/graph.js";
import { StateNode } from "../node/node.js";
import type { ToolProviderAdapterRunRequested } from "../orchestration/index.js";
import { collectData } from "./helpers/collect.js";

const digest = `sha256:${"a".repeat(64)}`;
const d613DockerEngineApiV0ProofRefs = [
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
const d613DockerEngineApiV0AttestationRefs = [
	{ kind: "attestation", id: "docker-engine-api-v0:readiness:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:containment:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:network:1" },
	{ kind: "attestation", id: "docker-engine-api-v0:cancellation-cleanup:1" },
] as const;
const manifest = (): LocalContainerPostgresqlManifest =>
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
	});
const readiness = (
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
const dockerPreflight = (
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
const input = () =>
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
const run = (): ToolProviderAdapterRunRequested => ({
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
const settle = async () => {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};

describe("local-container PostgreSQL runtime (D604)", () => {
	it("derives Docker Engine API v0 readiness from preflight and rejects Podman masquerade", () => {
		expect(
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness(dockerPreflight()),
		).toMatchObject({
			state: "ready",
			backendFamilyVerified: true,
			engineReachable: true,
		});
		const podman = localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
			dockerPreflight({ detectedBackend: "podman" }),
		);
		expect(podman).toMatchObject({
			state: "unavailable",
			backendFamilyVerified: false,
			engineReachable: false,
		});
		expect(podman.limitationRefs).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: "unsupported-podman-backend" })]),
		);
		expect(
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
				dockerPreflight({ noHostNetworkVerified: false }),
			),
		).toMatchObject({
			state: "unavailable",
			backendFamilyVerified: true,
			noHostNetworkVerified: false,
		});
		expect(() =>
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness({
				...dockerPreflight(),
				detectedBackend: "containerd" as never,
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness({
				...dockerPreflight(),
				engineReachable: "yes" as never,
			}),
		).toThrow(/preflight proof/);
	});

	it("requires D613 proof refs before Docker Engine API v0 preflight or readiness can be ready", () => {
		for (const missingRef of d613DockerEngineApiV0ProofRefs) {
			const limitationRefs = d613DockerEngineApiV0ProofRefs.filter(
				(ref) => !(ref.kind === missingRef.kind && ref.id === missingRef.id),
			);
			expect(
				localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
					dockerPreflight({ limitationRefs }),
				),
				`${missingRef.kind}:${missingRef.id}`,
			).toMatchObject({ state: "unavailable" });
			expect(() => localContainerPostgresqlReadiness(readiness({ limitationRefs }))).toThrow(
				/D613 proof refs/,
			);
		}
		for (const missingPrefix of [
			"docker-engine-api-v0:readiness",
			"docker-engine-api-v0:containment",
			"docker-engine-api-v0:network",
			"docker-engine-api-v0:cancellation-cleanup",
		]) {
			const attestationRefs = d613DockerEngineApiV0AttestationRefs.filter(
				(ref) => !ref.id.startsWith(missingPrefix),
			);
			expect(
				localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
					dockerPreflight({ attestationRefs }),
				),
				missingPrefix,
			).toMatchObject({ state: "unavailable" });
			expect(() => localContainerPostgresqlReadiness(readiness({ attestationRefs }))).toThrow(
				/D613 proof refs/,
			);
		}
		for (const invalidReadinessAttestation of [
			"docker-engine-api-v0:readiness:",
			"docker-engine-api-v0:readiness:   ",
			"docker-engine-api-v0:readiness:claim with spaces",
			"docker-engine-api-v0:readiness:claim:extra",
		]) {
			const attestationRefs = [
				{ kind: "attestation", id: invalidReadinessAttestation },
				{ kind: "attestation", id: "docker-engine-api-v0:containment:1" },
				{ kind: "attestation", id: "docker-engine-api-v0:network:1" },
				{ kind: "attestation", id: "docker-engine-api-v0:cancellation-cleanup:1" },
			] as const;
			expect(() =>
				localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
					dockerPreflight({ attestationRefs }),
				),
			).toThrow(/attestation ref/);
			expect(() => localContainerPostgresqlReadiness(readiness({ attestationRefs }))).toThrow(
				/attestation ref/,
			);
		}
		expect(
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
				dockerPreflight({
					limitationRefs: [
						...d613DockerEngineApiV0ProofRefs,
						{ kind: "limitation", id: "docker-desktop-vm-backed" },
					],
				}),
			),
		).toMatchObject({ state: "ready" });
	});

	it("rejects mutable image identity and private manifest/readiness material", () => {
		expect(() =>
			localContainerPostgresqlManifest({ ...manifest(), imageDigest: "postgres:latest" }),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({ ...manifest(), backendFamily: "podman" } as never),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({
				...manifest(),
				backendCertificationRevision: "docker-socket-/var/run/docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({
				...manifest(),
				backendCertificationRevision: "var/run/docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({
				...manifest(),
				backendCertificationRevision: "docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({
				...manifest(),
				backendCertificationRevision: "secretHandle:abc",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlManifest({ ...manifest(), argv: ["private"] } as never),
		).toThrow(/private|unsupported/);
		expect(() =>
			localContainerPostgresqlReadiness({ ...readiness(), credential: "private" } as never),
		).toThrow(/private|unsupported/);
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				backendFamily: "podman" as never,
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				hostPlatform: "docker-socket-/var/run/docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				hostPlatform: "linux/var/run/docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				engineRevision: "docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness({
				...dockerPreflight(),
				hostPlatform: "linux/var/run/docker.sock",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				hostPlatform: "darwin/arm64",
				vmRuntimeRevision: undefined,
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				hostPlatform: "linux/amd64",
				vmRuntimeRevision: "docker-desktop-vm:linuxkit:1",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				hostPlatform: "freebsd/amd64",
				vmRuntimeRevision: "docker-desktop-vm:linuxkit:1",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				guestPlatform: "windows/amd64",
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				limitationRefs: [{ kind: "limitation", id: "host-path-var-run-docker-sock" }],
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				limitationRefs: [{ kind: "limitation", id: "var/run/docker.sock" }],
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				limitationRefs: [{ kind: "limitation", id: "docker.sock" }],
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				attestationRefs: [
					{ kind: "attestation", id: "docker-engine-api-v0:readiness:docker.sock" },
					{ kind: "attestation", id: "docker-engine-api-v0:containment:1" },
					{ kind: "attestation", id: "docker-engine-api-v0:network:1" },
					{ kind: "attestation", id: "docker-engine-api-v0:cancellation-cleanup:1" },
				],
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				limitationRefs: [{ kind: "limitation", id: "handle:abc" }],
			}),
		).toThrow();
		expect(() =>
			localContainerPostgresqlReadiness({
				...readiness(),
				limitationRefs: [{ kind: "limitation", id: "vm-id:abc" }],
			}),
		).toThrow();
	});
	it("runs ordered fresh lifecycle, settles only after exactly-once cleanup, and leaks no private material", async () => {
		const g = graph({ name: "container-success" });
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const calls: string[] = [];
		const privateBinding = { containerId: "private-container-id", argv: ["private-sql"] };
		const driver: LocalContainerPostgresqlDriver = {
			compatibility: LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY,
			prepare() {
				calls.push("prepare");
			},
			create() {
				calls.push("create");
				return privateBinding;
			},
			start(binding) {
				expect(binding).toBe(privateBinding);
				calls.push("start");
			},
			wait() {
				calls.push("wait");
				return { columns: ["id"], rows: [[1]], rowCount: 1, byteLength: 3 };
			},
			stop() {
				calls.push("stop");
			},
			kill() {
				calls.push("kill");
			},
			remove() {
				calls.push("remove");
			},
			cleanup() {
				calls.push("cleanup");
			},
		};
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver,
			now: () => 10,
		});
		const outcomes = collectData(runtime.outcomes);
		const cleanup = collectData<{ state: string }>(runtime.cleanup);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		expect(calls).toEqual(["prepare", "create", "start", "wait", "remove", "cleanup"]);
		expect(outcomes).toHaveLength(1);
		expect(cleanup).toEqual([expect.objectContaining({ state: "succeeded" })]);
		const visible = JSON.stringify({ topology: graphTopology(g), outcomes, cleanup });
		expect(visible).not.toContain("private-container-id");
		expect(visible).not.toContain("private-sql");
		await runtime.dispose();
		await runtime.dispose();
		expect(calls.filter((v) => v === "remove")).toHaveLength(1);
	});

	it("rejects private Docker socket material in driver result refs before visible movement", async () => {
		const g = graph({ name: "container-private-result-ref" });
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const driver: LocalContainerPostgresqlDriver = {
			...inertDriver(),
			wait() {
				return {
					columns: ["id"],
					rows: [[1]],
					resultRef: { kind: "artifact", id: "var/run/docker.sock" },
				};
			},
		};
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver,
			now: () => 10,
		});
		const outcomes = collectData<{ kind: string; error?: { code: string } }>(runtime.outcomes);
		const movement = collectData<{ artifactRefs?: readonly unknown[] }>(runtime.movement);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		expect(outcomes).toEqual([
			expect.objectContaining({
				kind: "failure",
				error: expect.objectContaining({ code: "local-container-execution-failed" }),
			}),
		]);
		expect(movement).toEqual([expect.not.objectContaining({ artifactRefs: expect.anything() })]);
		expect(JSON.stringify({ outcomes, movement })).not.toContain("docker.sock");
		await runtime.dispose();
	});

	it("fails closed before driver preparation when digest readiness is missing or stale", async () => {
		for (const patch of [
			{ engineReachable: false },
			{ compatibilityVerified: false },
			{ backendFamilyVerified: false },
			{ hostPlatformVerified: false },
			{ imageDigestPresent: false },
			{ imageDigestVerified: false },
			{ recipeVerified: false },
			{ isolationVerified: false },
			{ nonRootUserVerified: false },
			{ noNewPrivilegesVerified: false },
			{ readOnlyRootFilesystemVerified: false },
			{ boundedFilesystemImportVerified: false },
			{ noEngineSocketMountVerified: false },
			{ noHostNetworkVerified: false },
			{ noHostBindMountVerified: false },
			{ destinationPinnedEgressDenyVerified: false },
			{ metadataEgressDenyVerified: false },
			{ linkLocalEgressDenyVerified: false },
			{ loopbackEgressDenyVerified: false },
			{ hostGatewayEgressDenyVerified: false },
			{ dnsRebindingResistanceVerified: false },
			{ cpuMemoryPidsTimeBoundsVerified: false },
			{ cancellationVerified: false },
			{ cleanupVerified: false },
			{ artifactResolverReady: false },
			{ credentialResolverReady: false },
			{ secretDestructionVerified: false },
			{ state: "stale" as const },
			{ expiresAtMs: 10 },
			{ observedAtMs: 11 },
		]) {
			const g = graph();
			const inputs = g.node([], null);
			const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
			const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
			const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
			let prepared = 0;
			const driver = inertDriver(() => {
				prepared++;
			});
			const runtime = localContainerPostgresqlRuntime(g, {
				inputs: inputs as never,
				admittedRunRequests: [admitted],
				manifests: [manifests],
				readiness: [postures],
				driver,
				now: () => 10,
			});
			const issues = collectData<{ code: string }>(runtime.issues);
			inputs.set(input());
			manifests.set(manifest());
			postures.set(readiness(patch));
			admitted.set(run());
			await settle();
			expect(prepared).toBe(0);
			expect(issues.at(-1)?.code).toBe("local-container-admission-blocked");
			await runtime.dispose();
		}
	});

	it("fails closed before driver preparation when preflight detects Podman", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let prepared = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: inertDriver(() => {
				prepared++;
			}),
			now: () => 10,
		});
		const issues = collectData<{ code: string }>(runtime.issues);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(
			localContainerPostgresqlDockerEngineApiV0PreflightReadiness(
				dockerPreflight({ detectedBackend: "podman" }),
			),
		);
		admitted.set(run());
		await settle();
		expect(prepared).toBe(0);
		expect(issues.at(-1)?.code).toBe("local-container-admission-blocked");
		await runtime.dispose();
	});

	it("fails closed before driver preparation when admitted metadata contains private Docker material", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let prepared = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: inertDriver(() => {
				prepared++;
			}),
			now: () => 10,
		});
		const issues = collectData<{ code: string }>(runtime.issues);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set({
			...run(),
			metadata: {
				...run().metadata,
				executionEnvironmentId: "docker-socket-var-run",
			},
		});
		await settle();
		expect(prepared).toBe(0);
		expect(issues.at(-1)?.code).toBe("local-container-admission-blocked");
		await runtime.dispose();
	});

	it("fails closed when readiness belongs to a different certified backend revision", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let prepared = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: inertDriver(() => {
				prepared++;
			}),
			now: () => 10,
		});
		const issues = collectData<{ code: string }>(runtime.issues);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness({ backendCertificationRevision: "docker-certification:other:v0" }));
		admitted.set(run());
		await settle();
		expect(prepared).toBe(0);
		expect(issues.at(-1)?.code).toBe("local-container-admission-blocked");
		await runtime.dispose();
	});

	it("requires exact cancellation admission and distinguishes acknowledgement from settlement", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const cancels = g.node<LocalContainerPostgresqlCancellationRequested>([], null);
		const decisions = g.node<LocalContainerPostgresqlCancellationDecision>([], null);
		let resolveWait!: (v: { columns: string[]; rows: never[] }) => void;
		const calls: string[] = [];
		const driver: LocalContainerPostgresqlDriver = {
			...inertDriver(),
			wait() {
				calls.push("wait");
				return new Promise((r) => {
					resolveWait = r;
				});
			},
			stop() {
				calls.push("stop");
			},
			kill() {
				calls.push("kill");
			},
		};
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			cancellationRequests: [cancels],
			cancellationDecisions: [decisions],
			driver,
			now: () => 10,
		});
		const proposals = collectData<{ proposalId: string }>(runtime.cancellationProposals);
		const admissions = collectData<{ state: string }>(runtime.cancellationAdmissions);
		const acks = collectData(runtime.cancellationAcknowledgements);
		const outcomes = collectData(runtime.outcomes);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		const base = {
			kind: "local-container-postgresql-cancellation-requested" as const,
			cancellationId: "cancel:1",
			runId: "run:1",
			attempt: 1,
			environmentRevision: "environment-revision:1",
			manifestFingerprint: "fingerprint:pg:1",
			sessionEpoch: "epoch:1",
		};
		cancels.set({ ...base, sessionEpoch: "epoch:stale" });
		await settle();
		expect(proposals).toHaveLength(0);
		cancels.set(base);
		await settle();
		decisions.set({
			kind: "local-container-postgresql-cancellation-decision",
			decisionId: "decision:1",
			proposalId: proposals[0]!.proposalId,
			outcome: "admit",
		});
		await settle();
		expect(acks).toHaveLength(1);
		expect(outcomes).toHaveLength(0);
		expect(calls).toContain("stop");
		cancels.set({ ...base, cancellationId: "cancel:2" });
		await settle();
		decisions.set({
			kind: "local-container-postgresql-cancellation-decision",
			decisionId: "decision:2",
			proposalId: proposals[1]!.proposalId,
			outcome: "admit",
		});
		await settle();
		expect(admissions.map((entry) => entry.state)).toEqual(["admitted", "blocked"]);
		expect(acks).toHaveLength(1);
		expect(calls.filter((call) => call === "stop")).toHaveLength(1);
		resolveWait({ columns: [], rows: [] });
		await settle();
		expect(outcomes.at(-1)).toMatchObject({ kind: "canceled" });
		await runtime.dispose();
	});

	it("rejects manifest replacement and exact provider/session conflicts before driver work", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let prepared = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: inertDriver(() => prepared++),
			now: () => 10,
		});
		const issues = collectData<{ code: string }>(runtime.issues);
		inputs.set(input());
		manifests.set(manifest());
		manifests.set({ ...manifest(), imageDigest: `sha256:${"b".repeat(64)}` });
		postures.set(readiness());
		admitted.set({ ...run(), providerId: "other-provider" });
		await settle();
		expect(prepared).toBe(0);
		expect(issues.map((issue) => issue.code)).toEqual(
			expect.arrayContaining([
				"local-container-manifest-conflict",
				"local-container-input-mismatch",
			]),
		);
		admitted.set(run());
		await settle();
		expect(prepared).toBe(1);
		admitted.set({ ...run(), runId: "run:2" });
		await settle();
		expect(prepared).toBe(1);
		expect(issues.at(-1)?.code).toBe("local-container-session-reused");
		await runtime.dispose();
	});

	it("preserves a provider outcome when exactly-once cleanup fails", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const driver = inertDriver();
		let cleanupCalls = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: {
				...driver,
				cleanup() {
					cleanupCalls++;
					throw new Error("private cleanup detail");
				},
			},
			now: () => 10,
		});
		const outcomes = collectData<{ kind: string }>(runtime.outcomes);
		const cleanup = collectData<{ state: string }>(runtime.cleanup);
		const issues = collectData<{ code: string; message: string }>(runtime.issues);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		expect(outcomes).toEqual([expect.objectContaining({ kind: "result" })]);
		expect(cleanup).toEqual([expect.objectContaining({ state: "failed" })]);
		expect(cleanupCalls).toBe(1);
		expect(JSON.stringify({ outcomes, cleanup, issues })).not.toContain("private cleanup detail");
		await runtime.dispose();
		expect(cleanupCalls).toBe(1);
	});

	it("bounds dispose through one stop-kill-cleanup owner even when wait and stop never settle", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const calls: string[] = [];
		let signal: AbortSignal | undefined;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: {
				...inertDriver(),
				prepare(context) {
					signal = context.signal;
				},
				wait() {
					return new Promise(() => {});
				},
				stop() {
					calls.push("stop");
					return new Promise(() => {});
				},
				kill() {
					calls.push("kill");
				},
				remove() {
					calls.push("remove");
				},
				cleanup() {
					calls.push("cleanup");
				},
			},
			now: () => 10,
		});
		const outcomes = collectData<{ kind: string; reason?: string }>(runtime.outcomes);
		const statuses = collectData<{ status: string }>(runtime.runStatus);
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		await runtime.dispose();
		expect(calls).toEqual(["stop", "kill", "remove", "cleanup"]);
		expect(signal?.aborted).toBe(true);
		expect(outcomes).toEqual([
			expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
		]);
		expect(statuses.at(-1)).toMatchObject({ status: "canceled" });
		await runtime.dispose();
		expect(calls).toEqual(["stop", "kill", "remove", "cleanup"]);
	});
});

/**
 * graphrefly-ts:D817-KERNEL-REPORT-TS phase 3, re-review repairs at a4921b4e: the dispose's release
 * ends the module's states, so a driver call that fails after it must not write (it failed on
 * a4921b4e with an unhandled rejection: "set: this node has ended (R-terminals)").
 */
describe("re-review repairs: a late driver failure after the release", () => {
	it("a stop request that fails after the dispose's release drops its issue", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let failStop: (error: unknown) => void = () => {};
		let endPrepare: () => void = () => {};
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: {
				...inertDriver(),
				prepare: () =>
					new Promise<void>((resolve) => {
						endPrepare = resolve;
					}),
				stop: () =>
					new Promise<void>((_resolve, reject) => {
						failStop = reject;
					}),
			},
			now: () => 10,
		});
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		const members = new Set(
			g
				.describe()
				.filter((d) => d.id.includes("/"))
				.map((d) => g.find(d.id))
				.filter((n) => n instanceof StateNode),
		);
		const seen: unknown[] = [];
		const listener = (reason: unknown) => seen.push(reason);
		const writes: unknown[] = [];
		const set = vi.spyOn(StateNode.prototype, "set");
		process.on("unhandledRejection", listener);
		try {
			await runtime.dispose();
			// The release ended the module's states and unregistered them.
			expect(g.describe().some((d) => d.id.endsWith("/issues"))).toBe(false);
			set.mockClear();
			// The stop request fails, and the preparation ends, after the release.
			failStop(new Error("late stop failure"));
			endPrepare();
			for (let k = 0; k < 3; k += 1) await settle();
			for (const call of set.mock.contexts)
				if (members.has(call as StateNode<unknown>)) writes.push(call);
		} finally {
			set.mockRestore();
			process.off("unhandledRejection", listener);
		}
		expect(seen).toEqual([]);
		expect(writes).toEqual([]);
		const issues = collectData<{ code: string }>(runtime.issues);
		expect(issues.map((issue) => issue.code)).not.toContain("local-container-stop-failed");
	});
});

/**
 * graphrefly-ts:D817-KERNEL-REPORT-TS phase 4 review repairs at 5789303f: a second dispose during
 * the first waits for the first's stop and settlement, so the release ends the states after the
 * disposed run's outcome lands (graphrefly-ts:D193 (8)).
 */
describe("phase 4 review repairs", () => {
	it("a second dispose during the first waits for the first's settlement before the release", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const calls: string[] = [];
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: {
				...inertDriver(),
				prepare: () => new Promise<void>(() => {}),
				stop: () => {
					calls.push("stop");
				},
				cleanup: () => {
					calls.push("cleanup");
				},
			},
			now: () => 10,
		});
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		const seen: unknown[] = [];
		const listener = (reason: unknown) => seen.push(reason);
		process.on("unhandledRejection", listener);
		try {
			const first = runtime.dispose().then(() => calls.push("first resolved"));
			const second = runtime.dispose().then(() => {
				calls.push("second resolved");
				expect(graphTopology(g).nodes.some((n) => n.id.endsWith("/issues"))).toBe(false);
			});
			await Promise.all([first, second]);
		} finally {
			process.off("unhandledRejection", listener);
		}
		expect(seen).toEqual([]);
		expect(calls.indexOf("second resolved")).toBeGreaterThan(calls.indexOf("stop"));
		const outcomes = collectData<{ kind: string; reason?: string }>(runtime.outcomes);
		expect(outcomes).toEqual([
			expect.objectContaining({ kind: "canceled", reason: "runtime-disposed" }),
		]);
		expect(collectData<{ status: string }>(runtime.runStatus).at(-1)?.status).toBe("canceled");
	});

	it("a release a holder refused is retried, alone, by a later dispose", async () => {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		let stops = 0;
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: {
				...inertDriver(),
				prepare: () => new Promise<void>(() => {}),
				stop: () => {
					stops += 1;
				},
			},
			now: () => 10,
		});
		inputs.set(input());
		manifests.set(manifest());
		postures.set(readiness());
		admitted.set(run());
		await settle();
		const hold = runtime.issues.subscribe(() => {});
		const registered = () => graphTopology(g).nodes.some((n) => n.id.endsWith("/issues"));
		await Promise.all([runtime.dispose(), runtime.dispose()]);
		expect(registered()).toBe(true);
		hold();
		await runtime.dispose();
		expect(registered()).toBe(false);
		expect(stops).toBe(1);
	});

	function hungRuntime(driver: Partial<LocalContainerPostgresqlDriver>) {
		const g = graph();
		const inputs = g.node([], null);
		const admitted = g.node<ToolProviderAdapterRunRequested>([], null);
		const manifests = g.node<LocalContainerPostgresqlManifest>([], null);
		const postures = g.node<LocalContainerPostgresqlReadiness>([], null);
		const runtime = localContainerPostgresqlRuntime(g, {
			inputs: inputs as never,
			admittedRunRequests: [admitted],
			manifests: [manifests],
			readiness: [postures],
			driver: { ...inertDriver(), prepare: () => new Promise<void>(() => {}), ...driver },
			now: () => 10,
		});
		const start = async () => {
			inputs.set(input());
			manifests.set(manifest());
			postures.set(readiness());
			admitted.set(run());
			await settle();
		};
		const registered = () => graphTopology(g).nodes.some((n) => n.id.endsWith("/issues"));
		return { runtime, start, registered };
	}

	it("a cleanup that never settles: every dispose releases after the stop grace and 5 s", async () => {
		const f = hungRuntime({ cleanup: () => new Promise<void>(() => {}) });
		await f.start();
		vi.useFakeTimers();
		try {
			const ended: string[] = [];
			const first = f.runtime.dispose().then(() => ended.push("first"));
			const second = f.runtime.dispose().then(() => ended.push("second"));
			await vi.advanceTimersByTimeAsync(4_000);
			expect(ended).toEqual([]);
			expect(f.registered()).toBe(true);
			await vi.advanceTimersByTimeAsync(1_100);
			expect(ended.sort()).toEqual(["first", "second"]);
			await Promise.all([first, second]);
		} finally {
			vi.useRealTimers();
		}
		expect(f.registered()).toBe(false);
	});

	it("a dispose whose work throws still releases", async () => {
		const f = hungRuntime({});
		await f.start();
		// A holder ended the outcomes state, so the dispose's settlement write throws.
		(f.runtime.outcomes as StateNode<unknown>).complete();
		await expect(f.runtime.dispose()).resolves.toBeUndefined();
		expect(f.registered()).toBe(false);
	});
});

function inertDriver(onPrepare: () => void = () => {}): LocalContainerPostgresqlDriver {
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
