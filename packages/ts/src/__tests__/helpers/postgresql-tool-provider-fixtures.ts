/** Test-only: the adapter input and admitted run fixtures of the PostgreSQL tool provider tests. */
import {
	type PostgresqlQueryToolArguments,
	postgresqlQueryToolArgumentsFromIntent,
	postgresqlToolProviderInputFromIntent,
} from "../../executors/postgresql-tool-provider.js";
import type {
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "../../orchestration/index.js";

export const catalogOptions = {
	adapterVersion: "1.0.0",
	driverCompatibility: "postgresql-wire>=14<18",
	argumentSchemaRef: "schema:postgresql-query-args:v1",
	resultSchemaRef: "schema:postgresql-query-result:v1",
	supportTier: "certified" as const,
	limitations: ["read-only", "single-statement"],
	rolloutCohort: "cohort:stable",
	maxRows: 3,
	maxColumns: 3,
	maxCellChars: 20,
	maxInlineRows: 2,
	maxResultBytes: 1000,
	statementTimeoutMs: 50,
};

const coordinate = (id: string) => ({ id, revision: "rev:1" });

export function args(): PostgresqlQueryToolArguments {
	const canvasIntent = {
		kind: "workspace-production-data-query-intent",
		contractVersion: "1",
		intentId: "intent:orders",
		idempotencyKey: "idem:orders:1",
		source: coordinate("source:orders"),
		sourceProfile: coordinate("source-profile:postgresql"),
		queryPlan: coordinate("query-plan:weekly-orders"),
		executorProfile: coordinate("executor-profile:postgresql-read-only"),
		schemaRef: "schema:orders:v1",
		parameters: ["west", 7],
	} as const;
	return postgresqlQueryToolArgumentsFromIntent(canvasIntent);
}

export function input(
	overrides: Partial<ToolProviderAdapterInput<PostgresqlQueryToolArguments>> = {},
): ToolProviderAdapterInput<PostgresqlQueryToolArguments> {
	return {
		...postgresqlToolProviderInputFromIntent(
			{
				...args(),
				intentId: "intent:orders",
				idempotencyKey: "idem:orders:1",
			},
			{
				requestId: "request:1",
				operationId: "operation:1",
				effectRunId: "effect-run:1",
				routeId: "route:postgresql:1",
				executorId: "postgresql:tool-executor",
				profileId: "postgresql:read-only:1.0.0",
			},
		),
		requestId: "request:1",
		operationId: "operation:1",
		effectRunId: "effect-run:1",
		routeId: "route:postgresql:1",
		providerId: "postgresql",
		executorId: "postgresql:tool-executor",
		profileId: "postgresql:read-only:1.0.0",
		toolName: "postgresql.query",
		operation: "read-query",
		toolCall: {
			kind: "tool-call",
			toolName: "postgresql.query",
			operation: "read-query",
			arguments: args(),
		},
		sourceRefs: [{ kind: "query-plan", id: "query-plan:weekly-orders@rev:1" }],
		...overrides,
	};
}

export const defaultAdapterInputId = input().adapterInputId;

export function run(
	overrides: Partial<ToolProviderAdapterRunRequested> = {},
): ToolProviderAdapterRunRequested {
	return {
		kind: "tool-provider-adapter-run-requested",
		runId: "run:1",
		adapterInputId: defaultAdapterInputId,
		requestId: "request:1",
		operationId: "operation:1",
		routeId: "route:postgresql:1",
		providerId: "postgresql",
		executorId: "postgresql:tool-executor",
		profileId: "postgresql:read-only:1.0.0",
		attempt: 1,
		reason: "initial",
		sourceRefs: [{ kind: "run-admission", id: "admission:1" }],
		...overrides,
	};
}
