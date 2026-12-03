/**
 * Package smoke for @graphrefly/ts-executors (graphrefly-ts:D209, under graphrefly:D833), run by its
 * build: every export target exists, there is no package root, the built files reach
 * @graphrefly/ts only through its public subpaths and bundle none of it, and each binding subpath
 * loads in ESM and CJS beside a built @graphrefly/ts with the names it must and must not export.
 * The per-subpath expectations moved here from scripts/check-ts-package-exports.mjs with the
 * bindings.
 */
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = join(ROOT, "packages", "ts-executors");
const CORE = join(ROOT, "packages", "ts");
const NAME = "@graphrefly/ts-executors";
const packageJson = JSON.parse(readFileSync(join(PKG, "package.json"), "utf8"));
const coreJson = JSON.parse(readFileSync(join(CORE, "package.json"), "utf8"));
const nodeBuiltins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

function fail(message) {
	console.error(`check-ts-executors-package-exports: ${message}`);
	process.exit(1);
}
function assert(condition, message) {
	if (!condition) fail(message);
}

const expectedSubpaths = {
	"./local-container-postgresql-docker-engine-api-v0": {
		present: [
			"certifyDockerEngineApiV0LocalContainerPostgresql",
			"dockerEngineApiV0CertifiedHostMatrixEntry",
			"dockerEngineApiV0LocalContainerPostgresqlDriver",
		],
		absent: [],
	},
	"./local-container-postgresql-docker-engine-api-v0/node": {
		present: ["certifyDockerEngineApiV0LocalContainerPostgresqlWithNodeLocalDocker"],
		absent: [],
	},
	"./local-container-postgresql-podman-libpod-api-v0-rootless": {
		present: ["podmanLibpodApiV0RootlessLocalContainerPostgresqlDriver"],
		absent: [],
	},
	"./local-container-postgresql-podman-libpod-api-v0-rootless/node": {
		present: ["certifyPodmanLibpodApiV0RootlessLocalContainerPostgresqlWithNode"],
		absent: [],
	},
	"./local-untrusted-js-compute": {
		present: [
			"localUntrustedJsComputeManifest",
			"localUntrustedJsComputeReadiness",
			"localUntrustedJsComputeArguments",
			"localUntrustedJsComputeDriverOutcome",
			"localUntrustedJsComputeRuntime",
		],
		absent: [],
	},
	"./local-untrusted-js-compute/node": {
		present: [
			"nodeLocalUntrustedJsComputeDriver",
			"nodeLocalUntrustedJsComputeHostBindingAttestation",
			"certifyNodeLocalUntrustedJsCompute",
		],
		absent: [],
	},
	"./managed-untrusted-js-compute": {
		present: ["managedUntrustedJsComputeRuntime"],
		absent: ["toolProviderRunAdmissionProjector"],
	},
	"./solutions/clickhouse-trusted-query-evaluation": {
		present: [
			"createClickHouseTrustedQueryCampaignRevision",
			"createClickHouseTrustedQueryAdapterInput",
			"clickHouseTrustedQueryRuntime",
			"createClickHouseTrustedQueryScenarioResultFromOutcome",
		],
		absent: [],
	},
	"./execution-environment": {
		present: [
			"executionEnvironmentTarget",
			"environmentPinnedExecutorProfile",
			"environmentPinnedExecutorRoute",
			"requestEnvironmentPinnedToolProviderRun",
			"localHostExecutionGate",
		],
		absent: [
			"nodeProcessDriver",
			"postgresqlToolProviderRuntime",
			"toolProviderRunAdmissionProjector",
		],
	},
	"./local-container-postgresql": {
		present: [
			"LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY",
			"localContainerPostgresqlDockerEngineApiV0PreflightReadiness",
			"localContainerPostgresqlManifest",
			"localContainerPostgresqlReadiness",
			"localContainerPostgresqlRuntime",
		],
		absent: [
			"DockerClient",
			"LocalSandboxDriver",
			"PodmanDriver",
			"containerId",
			"dockerClient",
			"dockerSocket",
			"engineClient",
			"hostPath",
			"mountSource",
			"postgresqlToolProviderRuntime",
			"providerRegistry",
			"secretHandle",
			"selectLocalSandbox",
			"toolProviderRunAdmissionProjector",
		],
	},
	"./managed-cloud-postgresql": {
		present: [
			"MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY",
			"MANAGED_CLOUD_POSTGRESQL_DEPLOYMENT_PROFILE",
			"managedCloudPostgresqlManifest",
			"managedCloudPostgresqlReadiness",
			"managedCloudPostgresqlRuntime",
			"postgresql16ManagedCloudControlStore",
			"authenticatedWssManagedCloudTransport",
		],
		absent: [
			"executeManagedCloudPostgresqlClaim",
			"toolProviderRunAdmissionProjector",
			"postgresqlToolProviderRuntime",
		],
	},
	"./customer-hosted-postgresql": {
		present: [
			"CUSTOMER_HOSTED_POSTGRESQL_COMPATIBILITY",
			"customerHostedPostgresqlRelease",
			"customerHostedPostgresqlEnrollment",
			"customerHostedPostgresqlReadiness",
			"customerHostedPostgresqlRuntime",
			"postgresql16CustomerHostedControlStore",
			"authenticatedOutboundCustomerHostedTransport",
			"customerHostedPostgresqlEvidenceOutbox",
		],
		absent: ["toolProviderRunAdmissionProjector", "postgresqlToolProviderRuntime"],
	},
	"./postgresql-run-operations": {
		present: [
			"POSTGRESQL_RUN_OPERATIONS_COMPATIBILITY",
			"postgresql16RunOperationsStore",
			"postgresqlRunOperationEligibility",
			"postgresqlRunOperationMaterialization",
		],
		absent: ["postgresqlToolProviderRuntime", "customerHostedPostgresqlRuntime"],
	},
	"./solutions/shared-control-panel-authority": {
		present: [
			"SHARED_CONTROL_PANEL_AUTHORITY_COMPATIBILITY",
			"createSharedControlPanelAuthority",
			"sharedControlPanelCapabilitySupported",
			"sharedControlPanelAdmissionFingerprint",
			"sharedControlPanelAdmitCanvasSubscriptionIntent",
		],
		absent: [
			"POSTGRESQL_SHARED_CONTROL_PANEL_COMPATIBILITY",
			"POSTGRESQL_SHARED_CONTROL_PANEL_SCHEMA",
			"postgresql16SharedControlPanelStore",
			"createSharedControlPanelMemoryPersistence",
			"canonical",
			"snapshot",
			"validateOccurrence",
			"validateSubscription",
			"validateRecordedTerminalOutcome",
		],
	},
	"./testing/shared-control-panel-memory-persistence": {
		present: ["createSharedControlPanelMemoryPersistence"],
		absent: ["createSharedControlPanelAuthority", "postgresql16SharedControlPanelStore"],
	},
	"./solutions/production-evaluation-authority": {
		present: [
			"PRODUCTION_EVALUATION_AUTHORITY_COMPATIBILITY",
			"createProductionEvaluationAuthority",
			"sameProductionCandidate",
		],
		absent: [
			"createProductionEvaluationMemoryPersistence",
			"productionEvaluationCanonical",
			"productionEvaluationSnapshot",
		],
	},
	"./testing/production-evaluation-memory-persistence": {
		present: ["createProductionEvaluationMemoryPersistence"],
		absent: ["createProductionEvaluationAuthority"],
	},
	"./postgresql-tool-provider": {
		present: ["postgresqlToolProviderCatalog", "postgresqlToolProviderRuntime"],
		absent: [
			"attachToolProviderAdapterRuntime",
			"toolProviderExecutionRecipe",
			"httpToolProviderRuntime",
		],
	},
};

const constants = {
	LOCAL_CONTAINER_POSTGRESQL_COMPATIBILITY: "graphrefly-local-container-postgresql-v1",
	MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY: "graphrefly-managed-cloud-postgresql-v2",
	MANAGED_CLOUD_POSTGRESQL_DEPLOYMENT_PROFILE: "control-plane-managed-kubernetes",
	CUSTOMER_HOSTED_POSTGRESQL_COMPATIBILITY: "customer-hosted-postgresql-v1",
	POSTGRESQL_RUN_OPERATIONS_COMPATIBILITY: "postgresql-run-operations-v1",
	SHARED_CONTROL_PANEL_AUTHORITY_COMPATIBILITY: "shared-control-panel-authority-v1",
	PRODUCTION_EVALUATION_AUTHORITY_COMPATIBILITY: "production-evaluation-authority-v1",
};

// 1. Export targets exist; no package root; every expectation names a published subpath.
assert(
	packageJson.exports?.["."] === undefined,
	`${NAME} must have no package root (graphrefly:D833)`,
);
const targets = [];
function collectTargets(value, path) {
	if (typeof value === "string") {
		assert(value.startsWith("./"), `${path} must be a package-relative target`);
		targets.push(value);
		return;
	}
	for (const [key, inner] of Object.entries(value ?? {})) collectTargets(inner, `${path}.${key}`);
}
collectTargets(packageJson.exports, "exports");
for (const target of targets)
	assert(existsSync(join(PKG, target)), `${target} missing; run pnpm --filter ${NAME} build`);
for (const subpath of Object.keys(expectedSubpaths))
	assert(packageJson.exports?.[subpath] !== undefined, `${subpath} missing from package exports`);

// 2. Built files reach @graphrefly/ts only through its public subpaths, and bundle none of it.
const corePublic = new Set(
	Object.keys(coreJson.exports).map((subpath) =>
		subpath === "." ? "@graphrefly/ts" : `@graphrefly/ts${subpath.slice(1)}`,
	),
);
// Module specifiers only: `... } from "x"`, `import * as y from "x"`, `export * from "x"`,
// `import "x"`, `import("x")`,
// `require("x")`; a string such as ["from", "to"] in the code is not one.
const specifierPattern =
	/(?:(?:\}|\*(?:\s+as\s+[\w$]+)?|\b[\w$]+)\s+from\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([@\w][\w@./:-]*)["']/g;
function builtFiles(dir, out) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) builtFiles(path, out);
		else if (/\.(?:js|cjs)$/.test(entry.name)) out.push(path);
	}
	return out;
}
const distFiles = builtFiles(join(PKG, "dist"), []);
assert(distFiles.length > 0, "dist has no built files");
let coreImports = 0;
for (const file of distFiles) {
	const rel = file.slice(PKG.length + 1);
	const text = readFileSync(file, "utf8");
	for (const [, specifier] of text.matchAll(specifierPattern)) {
		if (specifier.startsWith(".") || nodeBuiltins.has(specifier)) continue;
		assert(
			corePublic.has(specifier),
			`${rel} imports ${specifier}, not a public @graphrefly/ts subpath`,
		);
		coreImports += 1;
	}
	// Core's graph classes are defined only in core's build: a copy here would split its batch state.
	assert(
		!/\bclass StateNode\b|\bStateNode\s*=\s*class\b/.test(text),
		`${rel} bundles @graphrefly/ts`,
	);
}
assert(coreImports > 0, "no built file imports @graphrefly/ts; the bindings must use core from it");

// 3. ESM, CJS and declaration smoke beside a built @graphrefly/ts.
assert(existsSync(join(CORE, "dist", "index.js")), "@graphrefly/ts dist missing; build it first");
const tmp = mkdtempSync(join(tmpdir(), "graphrefly-ts-executors-export-smoke-"));
try {
	const scope = join(tmp, "node_modules", "@graphrefly");
	mkdirSync(join(scope, "ts"), { recursive: true });
	cpSync(join(CORE, "package.json"), join(scope, "ts", "package.json"));
	cpSync(join(CORE, "dist"), join(scope, "ts", "dist"), { recursive: true });
	mkdirSync(join(scope, "ts-executors"), { recursive: true });
	cpSync(join(PKG, "package.json"), join(scope, "ts-executors", "package.json"));
	cpSync(join(PKG, "dist"), join(scope, "ts-executors", "dist"), { recursive: true });
	cpSync(join(PKG, "runners"), join(scope, "ts-executors", "runners"), { recursive: true });
	writeFileSync(
		join(tmp, "package.json"),
		JSON.stringify({ type: "module", private: true }, null, "\t"),
	);

	const checks = Object.entries(expectedSubpaths)
		.map(([subpath, { present, absent }]) => {
			const specifier = `${NAME}${subpath.slice(1)}`;
			const presentChecks = present.map((name) =>
				name in constants
					? `assert(mod[${JSON.stringify(name)}] === ${JSON.stringify(constants[name])}, ${JSON.stringify(`${specifier}.${name}`)});`
					: `assert(typeof mod[${JSON.stringify(name)}] === "function", ${JSON.stringify(`${specifier}.${name}`)});`,
			);
			const absentChecks = absent.map(
				(name) =>
					`assert(!Object.hasOwn(mod, ${JSON.stringify(name)}), ${JSON.stringify(`${specifier} must not export ${name}`)});`,
			);
			return [
				"{",
				`\tconst mod = await load(${JSON.stringify(specifier)});`,
				...presentChecks.map((line) => `\t${line}`),
				...absentChecks.map((line) => `\t${line}`),
				"}",
			].join("\n");
		})
		.join("\n");
	// Integration smoke: a binding from @graphrefly/ts-executors builds its nodes in a graph made by
	// @graphrefly/ts, in ESM and CJS. It does not by itself prove one graph core; the specifier and
	// bundling checks above do (only public @graphrefly/ts imports, no copy of its classes).
	const shared = (load) =>
		[
			"{",
			`\tconst { graph } = ${load("@graphrefly/ts")};`,
			`\tconst { localHostExecutionGate } = ${load(`${NAME}/execution-environment`)};`,
			"\tconst g = graph();",
			'\tconst input = (name) => g.node([], null, { name: "input/" + name });',
			"\tlocalHostExecutionGate(g, {",
			'\t\tinputs: input("inputs"),',
			'\t\tprofiles: [input("profiles")],',
			'\t\troutes: [input("routes")],',
			'\t\tadmittedRunRequests: [input("admittedRunRequests")],',
			"\t});",
			'\tconst built = g.describe().filter((node) => !node.id.startsWith("input/"));',
			'\tassert.ok(built.length > 0, "a binding must build its nodes in the core graph it is given");',
			"}",
		].join("\n");
	writeFileSync(
		join(tmp, "esm-smoke.mjs"),
		`import assert from "node:assert/strict";\nconst load = (specifier) => import(specifier);\n${checks}\n${shared((s) => `await import(${JSON.stringify(s)})`)}\n`,
	);
	writeFileSync(
		join(tmp, "cjs-smoke.cjs"),
		`const assert = require("node:assert/strict");\nconst load = (specifier) => require(specifier);\n${checks.replaceAll("await load", "load")}\n${shared((s) => `require(${JSON.stringify(s)})`)}\n`,
	);
	for (const file of ["esm-smoke.mjs", "cjs-smoke.cjs"])
		execFileSync(process.execPath, [join(tmp, file)], { cwd: tmp, stdio: "inherit" });

	const typeImports = Object.entries(expectedSubpaths)
		.map(
			([subpath, { present }], index) =>
				`import { ${present[0]} as name${index} } from "${NAME}${subpath.slice(1)}";\nvoid name${index};`,
		)
		.join("\n");
	writeFileSync(join(tmp, "types-smoke.mts"), `${typeImports}\n`);
	writeFileSync(
		join(tmp, "tsconfig.json"),
		JSON.stringify(
			{
				compilerOptions: {
					target: "ES2022",
					module: "NodeNext",
					moduleResolution: "NodeNext",
					strict: true,
					noEmit: true,
					skipLibCheck: false,
					types: [],
				},
				files: ["types-smoke.mts"],
			},
			null,
			"\t",
		),
	);
	execFileSync(join(ROOT, "node_modules", ".bin", "tsc"), ["-p", join(tmp, "tsconfig.json")], {
		cwd: tmp,
		stdio: "inherit",
	});
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
console.log("check-ts-executors-package-exports: package ESM/CJS/DTS subpath smoke passed");
