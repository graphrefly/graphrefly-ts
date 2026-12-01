/** Test-only: the profile, execution arguments and adapter input of the ClickHouse trusted-query tests. */
import {
	CLICKHOUSE_TRUSTED_QUERY_ADAPTER_ID,
	CLICKHOUSE_TRUSTED_QUERY_EVALUATION_CONTRACT_VERSION,
	CLICKHOUSE_TRUSTED_QUERY_PROFILE_KIND,
	type ClickHouseTrustedQueryEvaluationProfile,
	createClickHouseTrustedQueryAdapterInput,
} from "../../solutions/clickhouse-trusted-query-evaluation.js";
import type { ProductionCandidatePins } from "../../solutions/production-evaluation-authority.js";

export const ref = (id: string, revision = "r1") => ({ id, revision });
export const scope = { tenantId: "tenant-1", workspaceId: "workspace-1" };
export const candidate: ProductionCandidatePins = {
	adapter: ref(CLICKHOUSE_TRUSTED_QUERY_ADAPTER_ID, "adapter-r1"),
	runtime: ref("clickhouse-runtime-profile", "runtime-r1"),
	configurationFingerprint: "clickhouse-config-fingerprint-r1",
};
export const profile = (at = 100): ClickHouseTrustedQueryEvaluationProfile => ({
	kind: CLICKHOUSE_TRUSTED_QUERY_PROFILE_KIND,
	contractVersion: CLICKHOUSE_TRUSTED_QUERY_EVALUATION_CONTRACT_VERSION,
	scope,
	campaign: ref("clickhouse-campaign", "campaign-r1"),
	previousCampaignRevision: null,
	candidate,
	scenarioPack: ref("trusted-query-scenarios", "pack-r1"),
	criteria: ref("trusted-query-criteria", "criteria-r1"),
	scenarios: [
		{ scenarioId: "latency-and-correctness", revision: "scenario-r1", dependencyIds: [] },
	],
	environmentRefs: [ref("environment-profile")],
	dataRefs: [ref("dataset-snapshot")],
	sourceRefs: [ref("source-catalog")],
	schemaRefs: [ref("schema-fingerprint")],
	policyRefs: [ref("query-policy")],
	queryPlanRefs: [ref("query-plan-fingerprint")],
	createdBy: "actor",
	createdAtMs: at,
});
export const executionArguments = () => ({
	contractVersion: CLICKHOUSE_TRUSTED_QUERY_EVALUATION_CONTRACT_VERSION,
	profile: profile(),
	scenario: ref("latency-and-correctness", "scenario-r1"),
	queryPlan: ref("query-plan-fingerprint"),
	source: ref("source-catalog"),
	schema: ref("schema-fingerprint"),
	policy: ref("query-policy"),
});

export const adapterInput = (mode: "auto" | "require" | "never" = "require") =>
	createClickHouseTrustedQueryAdapterInput({
		requestId: "request-1",
		operationId: "operation-1",
		effectRunId: "effect-run-1",
		routeId: "route-clickhouse-evaluation",
		executorId: "clickhouse-evaluation-executor",
		profileId: "clickhouse-evaluation-profile-r1",
		arguments: executionArguments(),
		approval: { policyId: "clickhouse-evaluation-approval", mode },
	});
