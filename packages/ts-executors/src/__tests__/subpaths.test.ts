/**
 * The published subpaths of @graphrefly/ts-executors (graphrefly-ts:D209, under graphrefly:D833): the
 * package publishes exactly its binding subpaths and no root, its docs name each of them, and each
 * source barrel exposes its binding's surface. The binding checks moved here from @graphrefly/ts's
 * subpaths.test.ts with the bindings (graphrefly-ts:EXECUTORS-PACKAGE-SPLIT-TS).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as executorCustomerHostedPostgresql from "../customer-hosted-postgresql.js";
import * as executorExecutionEnvironment from "../execution-environment.js";
import * as executorLocalContainerPostgresql from "../local-container-postgresql.js";
import * as executorLocalContainerPostgresqlDockerEngineApiV0Node from "../local-container-postgresql-docker-engine-api-v0/node.js";
import * as executorLocalContainerPostgresqlDockerEngineApiV0 from "../local-container-postgresql-docker-engine-api-v0.js";
import * as executorLocalContainerPostgresqlPodmanLibpodApiV0RootlessNode from "../local-container-postgresql-podman-libpod-api-v0-rootless/node.js";
import * as executorLocalContainerPostgresqlPodmanLibpodApiV0Rootless from "../local-container-postgresql-podman-libpod-api-v0-rootless.js";
import * as executorLocalUntrustedJsComputeNode from "../local-untrusted-js-compute/node.js";
import * as executorLocalUntrustedJsCompute from "../local-untrusted-js-compute.js";
import * as executorManagedCloudPostgresql from "../managed-cloud-postgresql.js";
import * as executorManagedUntrustedJsCompute from "../managed-untrusted-js-compute.js";
import * as executorPostgresqlRunOperations from "../postgresql-run-operations.js";
import * as executorPostgresqlToolProvider from "../postgresql-tool-provider.js";
import * as clickHouseTrustedQueryEvaluation from "../solutions/clickhouse-trusted-query-evaluation.js";
import * as productionEvaluationAuthority from "../solutions/production-evaluation-authority.js";
import * as sharedControlPanelAuthority from "../solutions/shared-control-panel-authority.js";
import * as productionEvaluationMemoryPersistence from "../testing/production-evaluation-memory-persistence.js";
import * as sharedControlPanelMemoryPersistence from "../testing/shared-control-panel-memory-persistence.js";

const here = dirname(fileURLToPath(import.meta.url));
const packageJsonPath = join(here, "..", "..", "package.json");
const exportsJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
	exports?: Record<string, unknown>;
};
const corePackageJson = JSON.parse(
	readFileSync(join(here, "..", "..", "..", "ts", "package.json"), "utf8"),
) as { exports?: Record<string, unknown> };
const matrixPath = join(
	here,
	"..",
	"..",
	"..",
	"..",
	"website",
	"src",
	"content",
	"docs",
	"integrations",
	"matrix.md",
);
const PACKAGE = "@graphrefly/ts-executors";
// A backquoted @graphrefly/ts-executors specifier, with or without a subpath.
const PATTERN_SOURCE = "`(@graphrefly\\/ts-executors(?:\\/[\\w./-]+)?)`";

describe("@graphrefly/ts-executors subpaths", () => {
	it("publishes only the binding subpaths, with no package root", () => {
		expect(Object.keys(exportsJson.exports ?? {}).sort()).toEqual([
			"./customer-hosted-postgresql",
			"./execution-environment",
			"./local-container-postgresql",
			"./local-container-postgresql-docker-engine-api-v0",
			"./local-container-postgresql-docker-engine-api-v0/node",
			"./local-container-postgresql-podman-libpod-api-v0-rootless",
			"./local-container-postgresql-podman-libpod-api-v0-rootless/node",
			"./local-untrusted-js-compute",
			"./local-untrusted-js-compute/node",
			"./local-untrusted-js-compute/runner/Containerfile",
			"./local-untrusted-js-compute/runner/local-untrusted-js-runner.mjs",
			"./managed-cloud-postgresql",
			"./managed-untrusted-js-compute",
			"./postgresql-run-operations",
			"./postgresql-tool-provider",
			"./solutions/clickhouse-trusted-query-evaluation",
			"./solutions/production-evaluation-authority",
			"./solutions/shared-control-panel-authority",
			"./testing/production-evaluation-memory-persistence",
			"./testing/shared-control-panel-memory-persistence",
		]);
	});

	it("leaves none of them on @graphrefly/ts", () => {
		for (const subpath of Object.keys(exportsJson.exports ?? {})) {
			const old =
				subpath.startsWith("./solutions/") || subpath.startsWith("./testing/")
					? subpath
					: `./executors/${subpath.slice(2)}`;
			expect(corePackageJson.exports, old).not.toHaveProperty(old);
		}
	});

	it("keeps the package docs aligned with its published subpaths", () => {
		const matrix = readFileSync(matrixPath, "utf8");
		const readme = readFileSync(join(dirname(packageJsonPath), "README.md"), "utf8");
		const pattern = new RegExp(PATTERN_SOURCE, "g");
		const documented = [
			...new Set(
				Array.from(`${matrix}\n${readme}`.matchAll(pattern), (match) =>
					match[1] === PACKAGE ? "." : `.${match[1].slice(PACKAGE.length)}`,
				),
			),
		];
		expect(documented.length).toBeGreaterThan(0);
		expect(documented).not.toContain(".");
		for (const subpath of documented) expect(exportsJson.exports, subpath).toHaveProperty(subpath);
		for (const subpath of Object.keys(exportsJson.exports ?? {}))
			expect(documented, subpath).toContain(subpath);
	});

	it("maps exactly @graphrefly/ts's public subpaths to core source for its typecheck and runner", () => {
		// The test typecheck and the runner bundle resolve core from source, so neither needs a built
		// core (CI lints before it builds); only public subpaths resolve (graphrefly:D833).
		const expected = (prefix: string) =>
			Object.fromEntries(
				Object.entries(corePackageJson.exports ?? {}).flatMap(([subpath, target]) => {
					const types = (target as { import?: { types?: string } }).import?.types;
					if (typeof types !== "string") return [];
					const name = subpath === "." ? "@graphrefly/ts" : `@graphrefly/ts${subpath.slice(1)}`;
					const source = types.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts");
					return [[name, [`${prefix}${source}`]]];
				}),
			);
		const paths = (file: string) =>
			(JSON.parse(readFileSync(file, "utf8")) as { compilerOptions: { paths: unknown } })
				.compilerOptions.paths;
		expect(paths(join(dirname(packageJsonPath), "tsconfig.tests.json"))).toEqual(
			expected("../ts/"),
		);
		expect(
			paths(join(dirname(packageJsonPath), "runners", "local-untrusted-js", "tsconfig.json")),
		).toEqual(expected("../../../ts/"));
	});

	it("exposes each binding's surface from its source barrel", () => {
		expect(typeof executorExecutionEnvironment.executionEnvironmentTarget).toBe("function");
		expect(typeof executorExecutionEnvironment.environmentPinnedExecutorProfile).toBe("function");
		expect(typeof executorExecutionEnvironment.environmentPinnedExecutorRoute).toBe("function");
		expect(typeof executorExecutionEnvironment.requestEnvironmentPinnedToolProviderRun).toBe(
			"function",
		);
		expect(typeof executorExecutionEnvironment.localHostExecutionGate).toBe("function");
		expect(typeof executorLocalContainerPostgresql.localContainerPostgresqlRuntime).toBe(
			"function",
		);
		expect(
			typeof executorLocalContainerPostgresqlDockerEngineApiV0.certifyDockerEngineApiV0LocalContainerPostgresql,
		).toBe("function");
		expect(
			typeof executorLocalContainerPostgresqlDockerEngineApiV0.dockerEngineApiV0CertifiedHostMatrixEntry,
		).toBe("function");
		expect(
			typeof executorLocalContainerPostgresqlDockerEngineApiV0.dockerEngineApiV0LocalContainerPostgresqlDriver,
		).toBe("function");
		expect(
			typeof executorLocalContainerPostgresqlDockerEngineApiV0Node.certifyDockerEngineApiV0LocalContainerPostgresqlWithNodeLocalDocker,
		).toBe("function");
		expect(
			typeof executorLocalContainerPostgresqlPodmanLibpodApiV0Rootless.podmanLibpodApiV0RootlessLocalContainerPostgresqlDriver,
		).toBe("function");
		expect(
			typeof executorLocalContainerPostgresqlPodmanLibpodApiV0RootlessNode.certifyPodmanLibpodApiV0RootlessLocalContainerPostgresqlWithNode,
		).toBe("function");
		expect(typeof executorLocalUntrustedJsCompute.localUntrustedJsComputeManifest).toBe("function");
		expect(typeof executorLocalUntrustedJsCompute.localUntrustedJsComputeReadiness).toBe(
			"function",
		);
		expect(typeof executorLocalUntrustedJsCompute.localUntrustedJsComputeArguments).toBe(
			"function",
		);
		expect(typeof executorLocalUntrustedJsCompute.localUntrustedJsComputeDriverOutcome).toBe(
			"function",
		);
		expect(typeof executorLocalUntrustedJsCompute.localUntrustedJsComputeRuntime).toBe("function");
		expect(typeof executorLocalUntrustedJsComputeNode.nodeLocalUntrustedJsComputeDriver).toBe(
			"function",
		);
		expect(
			typeof executorLocalUntrustedJsComputeNode.nodeLocalUntrustedJsComputeHostBindingAttestation,
		).toBe("function");
		expect(typeof executorLocalUntrustedJsComputeNode.certifyNodeLocalUntrustedJsCompute).toBe(
			"function",
		);
		expect(typeof executorManagedCloudPostgresql.managedCloudPostgresqlRuntime).toBe("function");
		expect(typeof executorManagedUntrustedJsCompute.managedUntrustedJsComputeRuntime).toBe(
			"function",
		);
		expect(typeof executorCustomerHostedPostgresql.customerHostedPostgresqlRuntime).toBe(
			"function",
		);
		expect(typeof executorPostgresqlRunOperations.postgresql16RunOperationsStore).toBe("function");
		expect(typeof sharedControlPanelAuthority.createSharedControlPanelAuthority).toBe("function");
		expect(typeof productionEvaluationAuthority.createProductionEvaluationAuthority).toBe(
			"function",
		);
		expect(
			typeof clickHouseTrustedQueryEvaluation.createClickHouseTrustedQueryCampaignRevision,
		).toBe("function");
		expect(typeof clickHouseTrustedQueryEvaluation.createClickHouseTrustedQueryAdapterInput).toBe(
			"function",
		);
		expect(typeof clickHouseTrustedQueryEvaluation.clickHouseTrustedQueryRuntime).toBe("function");
		expect(
			typeof clickHouseTrustedQueryEvaluation.createClickHouseTrustedQueryScenarioResultFromOutcome,
		).toBe("function");
		expect(
			typeof sharedControlPanelMemoryPersistence.createSharedControlPanelMemoryPersistence,
		).toBe("function");
		expect(
			typeof productionEvaluationMemoryPersistence.createProductionEvaluationMemoryPersistence,
		).toBe("function");
		expect(Object.hasOwn(executorPostgresqlRunOperations, "postgresqlToolProviderRuntime")).toBe(
			false,
		);
		expect(
			Object.hasOwn(executorCustomerHostedPostgresql, "toolProviderRunAdmissionProjector"),
		).toBe(false);
		expect(Object.hasOwn(executorManagedCloudPostgresql, "toolProviderRunAdmissionProjector")).toBe(
			false,
		);
		expect(
			Object.hasOwn(executorManagedUntrustedJsCompute, "toolProviderRunAdmissionProjector"),
		).toBe(false);
		expect(
			Object.hasOwn(executorLocalContainerPostgresql, "toolProviderRunAdmissionProjector"),
		).toBe(false);
		expect(typeof executorPostgresqlToolProvider.postgresqlToolProviderCatalog).toBe("function");
		expect(typeof executorPostgresqlToolProvider.postgresqlToolProviderRuntime).toBe("function");
		expect(Object.hasOwn(executorPostgresqlToolProvider, "attachToolProviderAdapterRuntime")).toBe(
			false,
		);
	});
});
