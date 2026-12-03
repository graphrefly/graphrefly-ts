import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// The local untrusted JS runner bundles @graphrefly/ts; the driver states the revision of the core
// it bundles (graphrefly-ts:D209), as before the split.
const coreMetadata = JSON.parse(
	readFileSync(new URL("../ts/package.json", import.meta.url), "utf8"),
);
const coreRevision = `graphrefly-ts:${coreMetadata.version}`;

export default defineConfig({
	entry: [
		"src/customer-hosted-postgresql.ts",
		"src/execution-environment.ts",
		"src/local-container-postgresql-docker-engine-api-v0.ts",
		"src/local-container-postgresql-docker-engine-api-v0/node.ts",
		"src/local-container-postgresql-podman-libpod-api-v0-rootless.ts",
		"src/local-container-postgresql-podman-libpod-api-v0-rootless/node.ts",
		"src/local-container-postgresql.ts",
		"src/local-untrusted-js-compute.ts",
		"src/local-untrusted-js-compute/node.ts",
		"src/managed-cloud-postgresql.ts",
		"src/managed-untrusted-js-compute.ts",
		"src/postgresql-run-operations.ts",
		"src/postgresql-tool-provider.ts",
		"src/solutions/clickhouse-trusted-query-evaluation.ts",
		"src/solutions/production-evaluation-authority.ts",
		"src/solutions/shared-control-panel-authority.ts",
		"src/testing/production-evaluation-memory-persistence.ts",
		"src/testing/shared-control-panel-memory-persistence.ts",
	],
	format: ["esm", "cjs"],
	// Subpaths share this package's module state; @graphrefly/ts stays external, so its batch and
	// wave state is the one the application's core holds (graphrefly:D833: public entries only).
	splitting: true,
	external: [/^@graphrefly\/ts(\/|$)/],
	define: {
		__GRAPHREFLY_TS_PACKAGE_REVISION__: JSON.stringify(coreRevision),
	},
	dts: true,
	clean: true,
	sourcemap: true,
});
