/**
 * R-naming@1 (graphrefly-ts:D809) for the modules of @graphrefly/ts-executors, moved here from
 * @graphrefly/ts's module-naming.d809.test.ts with the modules (graphrefly-ts:EXECUTORS-PACKAGE-SPLIT-TS):
 * each public module builds compliant default node and group names and validates a supplied local
 * scope.
 */
import type { Node } from "@graphrefly/ts";
import { type Graph, graph, topology } from "@graphrefly/ts/graph";
import { describe, expect, it, vi } from "vitest";
import { customerHostedPostgresqlRuntime } from "../customer-hosted-postgresql.js";
import { localHostExecutionGate } from "../execution-environment.js";
import { localContainerPostgresqlRuntime } from "../local-container-postgresql.js";
import { localUntrustedJsComputeRuntime } from "../local-untrusted-js-compute.js";
import { managedCloudPostgresqlRuntime } from "../managed-cloud-postgresql.js";
import { managedUntrustedJsComputeRuntime } from "../managed-untrusted-js-compute.js";
import { postgresqlToolProviderRuntime } from "../postgresql-tool-provider.js";
import { clickHouseTrustedQueryRuntime } from "../solutions/clickhouse-trusted-query-evaluation.js";

type Input = (name: string) => Node<any>;
type Build = (g: Graph, input: Input, suppliedName?: string) => unknown;
function cold(): never {
	throw new Error("cold naming scan must not execute a host callback");
}
const constructors: [string, Build][] = [
	[
		"clickHouseTrustedQueryRuntime",
		(g, input, suppliedName) =>
			clickHouseTrustedQueryRuntime(g, {
				inputs: input("inputs"),
				admittedRunRequests: [input("admittedRunRequests")],
				capability: { execute: cold },
				name: suppliedName,
			}),
	],
	[
		"customerHostedPostgresqlRuntime",
		(g, input, suppliedName) =>
			customerHostedPostgresqlRuntime(g, {
				expirySweepNodes: [],
				inputs: input("inputs"),
				approvedRunRequestNodes: [],
				releaseNodes: [],
				enrollmentNodes: [],
				readinessNodes: [],
				store: {
					compatibility: "postgresql-16-customer-hosted-cas-v1",
					schemaRevision: "customer-hosted-postgresql-control-v1",
					upsertEnrollment: cold,
					admit: cold,
					claim: cold,
					heartbeat: cold,
					persistCancellation: cold,
					acknowledgeCancellation: cold,
					settle: cold,
					acceptOfflineEvidence: cold,
					revoke: cold,
					disconnect: cold,
					expire: cold,
					close: cold,
				},
				transport: {
					protocolRevision: "customer-hosted-postgresql-outbound-wss-v1",
					// Construction opens the transport contract; this inert stub owns no I/O.
					start: () => undefined,
					send: cold,
					close: cold,
				},
				trust: { verifyServer: cold, verifyEnrollment: cold },
				workerDriver: {
					execute: cold,
					stop: cold,
					kill: cold,
					close: cold,
				},
				name: suppliedName,
			}),
	],
	[
		"localContainerPostgresqlRuntime",
		(g, input, suppliedName) =>
			localContainerPostgresqlRuntime(g, {
				inputs: input("inputs"),
				admittedRunRequests: [input("admittedRunRequests")],
				manifests: [input("manifests")],
				readiness: [input("readiness")],
				driver: {
					compatibility: "graphrefly-local-container-postgresql-v1",
					prepare: cold,
					create: cold,
					start: cold,
					wait: cold,
					stop: cold,
					kill: cold,
					remove: cold,
					cleanup: cold,
				},
				name: suppliedName,
			}),
	],
	[
		"localHostExecutionGate",
		(g, input, suppliedName) =>
			localHostExecutionGate(g, {
				inputs: input("inputs"),
				profiles: [input("profiles")],
				routes: [input("routes")],
				admittedRunRequests: [input("admittedRunRequests")],
				name: suppliedName,
			}),
	],
	[
		"localUntrustedJsComputeRuntime",
		(g, input, suppliedName) =>
			localUntrustedJsComputeRuntime(g, {
				inputs: input("inputs"),
				admittedRunRequests: [],
				runAdmissions: [],
				manifests: [],
				readiness: [],
				driver: {
					compatibility: "graphrefly-local-untrusted-js-compute-v1",
					execute: cold,
				},
				loadMaterial: cold,
				name: suppliedName,
			}),
	],
	[
		"managedCloudPostgresqlRuntime",
		(g, input, suppliedName) =>
			managedCloudPostgresqlRuntime(g, {
				expirySweeps: [],
				cancellationRedeliveries: [],
				admittedRunRequests: [],
				inputs: input("inputs"),
				manifests: [],
				readiness: [],
				store: {
					compatibility: "postgresql-16-atomic-control-store-v1",
					schemaRevision: "managed-cloud-postgresql-control-schema-v2",
					admit: cold,
					claim: cold,
					heartbeat: cold,
					persistCancellation: cold,
					pendingCancellations: cold,
					acknowledgeCancellation: cold,
					settle: cold,
					expire: cold,
					disconnect: cold,
					close: cold,
				},
				transport: {
					protocolRevision: "graphrefly-managed-cloud-wss-json-v2",
					start: cold,
					send: cold,
					close: cold,
				},
				authorizationRecheck: {
					compatibility: "graphrefly-managed-cloud-postgresql-v2",
					authorizeClaim: cold,
					authorizeCredentialIssuance: cold,
				},
				name: suppliedName,
			}),
	],
	[
		"managedUntrustedJsComputeRuntime",
		(g, input, suppliedName) =>
			managedUntrustedJsComputeRuntime(g, {
				inputs: input("inputs"),
				admittedRunRequests: [],
				manifests: [],
				readiness: [],
				driver: {
					compatibility: "graphrefly-managed-untrusted-js-compute-v2",
					createSandbox: cold,
					upload: cold,
					run: cold,
					kill: cold,
					destroy: cold,
					fenceAllocation: cold,
				},
				name: suppliedName,
			}),
	],
	[
		"postgresqlToolProviderRuntime",
		(g, input, suppliedName) =>
			postgresqlToolProviderRuntime(g, {
				inputs: input("inputs"),
				admittedRunRequests: [input("admittedRunRequests")],
				resolvePlan: cold,
				driver: { compatibility: "compatibility", acquire: cold },
				adapterVersion: "adapterVersion",
				driverCompatibility: "driverCompatibility",
				argumentSchemaRef: "argumentSchemaRef",
				resultSchemaRef: "resultSchemaRef",
				supportTier: "certified",
				rolloutCohort: "rolloutCohort",
				name: suppliedName,
			}),
	],
];

function words(segment: string): string[] {
	return (segment.replace(/\d+$/, "").match(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z]|$)/g) ?? []).map((word) =>
		word.toLowerCase(),
	);
}
function checkName(name: string) {
	const segments = name.split("/");
	for (const segment of segments) expect(segment, name).toMatch(/^[a-z][a-zA-Z0-9]*$/);
	for (let i = 1; i < segments.length; i++) {
		const prefix = new Set(words(segments[i - 1]!));
		const repeated = words(segments[i]!).filter((word) => prefix.has(word));
		// Keep qualifiers that separate existing outputs or stages with identical child roles.
		const qualified =
			(segments[i] === "runtimeStatus" && prefix.has("runtime")) ||
			(segments[i - 1] === "agenticMemoryConsolidationApplication" &&
				["consolidation", "application", "applicationInput"].includes(segments[i]!));
		if (!qualified) expect(repeated, name).toEqual([]);
	}
}
describe("R-naming@1 public module default names", () => {
	it.each(constructors)("%s builds compliant node and group names", async (_name, build) => {
		const g = graph();
		const inputs = new Set<string>();
		const input: Input = (name) => {
			const id = `input/${name}`;
			inputs.add(id);
			return g.find(id) ?? g.node([], null, { name: id });
		};
		const groups: string[] = [];
		const original = topology.group;
		const spy = vi.spyOn(topology, "group").mockImplementation((host, opts) => {
			if (opts?.name) groups.push(opts.name);
			return original(host, opts);
		});
		try {
			await build(g, input);
			const nodes = g.describe().filter((node) => !inputs.has(node.id));
			expect(nodes.length).toBeGreaterThan(0);
			for (const node of nodes) {
				if (!node.id.startsWith("~")) checkName(node.id);
			}
			for (const name of groups) checkName(name);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("public module input names", () => {
	it.each(constructors)("%s validates raw local scopes", async (_name, build) => {
		for (const suppliedName of ["bad::name", ":bad", "bad:"]) {
			const g = graph();
			const input: Input = (name) =>
				g.find(`input/${name}`) ?? g.node([], null, { name: `input/${name}` });
			const error = suppliedName.includes("::")
				? "name must not contain '::'"
				: "name must not start or end with ':'";
			await expect(async () => {
				await build(g, input, suppliedName);
			}).rejects.toThrow(new Error(error));
		}
	});
});
