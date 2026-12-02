/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against the
 * execution-environment gate (localHostExecutionGate). The gate has no asynchronous work, no
 * subscribed input and no external resource: its close is mark closing, release, report, and
 * its dispose() is synchronous.
 */
import { describe, expect, it } from "vitest";
import {
	type EnvironmentPinnedExecutorProfile,
	type EnvironmentPinnedExecutorRoute,
	environmentPinnedExecutorProfile,
	environmentPinnedExecutorRoute,
	executionEnvironmentTarget,
	localHostExecutionGate,
	requestEnvironmentPinnedToolProviderRun,
} from "../executors/execution-environment.js";
import { postgresqlToolProviderInputFromIntent } from "../executors/postgresql-tool-provider.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type {
	ToolProviderAdapterInput,
	ToolProviderAdapterRunRequested,
} from "../orchestration/index.js";
import { type Built, closingSuite } from "./helpers/closing-suite.js";

const target = () =>
	executionEnvironmentTarget({
		kind: "execution-environment-target",
		environmentId: "environment:local-primary",
		revision: "environment-revision:1",
		locality: "local",
		bindingKind: "local-host-process",
		capabilities: ["postgresql-read-only"],
		limits: { concurrency: 4 },
		policyRefs: [{ kind: "environment-policy", id: "policy:local-primary" }],
		movementPolicyRefs: [{ kind: "movement-policy", id: "movement:local-only" }],
		readiness: {
			state: "ready",
			observedAtMs: 100,
			expiresAtMs: 1_000,
			attestationRefs: [{ kind: "environment-attestation", id: "attestation:local:1" }],
		},
	});

const profile = (): EnvironmentPinnedExecutorProfile =>
	environmentPinnedExecutorProfile({
		profileId: "postgresql:read-only:1.0.0",
		executorId: "postgresql:tool-executor",
		kind: "tool",
		acceptedInputKinds: ["tool-call"],
		requiredEnvironmentCapabilities: ["postgresql-read-only"],
		executionEnvironment: target(),
	});

function input(): ToolProviderAdapterInput {
	return postgresqlToolProviderInputFromIntent(
		{
			contractVersion: "1",
			intentId: "intent:orders",
			idempotencyKey: "idem:orders:1",
			source: { id: "source:orders", revision: "revision:1" },
			sourceProfile: { id: "source-profile:postgresql", revision: "revision:1" },
			queryPlan: { id: "query-plan:orders", revision: "revision:1" },
			executorProfile: { id: "executor-profile:postgresql", revision: "revision:1" },
			schemaRef: "schema:orders:v1",
		},
		{
			requestId: "request:1",
			operationId: "operation:1",
			effectRunId: "effect-run:1",
			routeId: "route:postgresql:local:1",
			executorId: "postgresql:tool-executor",
			profileId: "postgresql:read-only:1.0.0",
		},
	) as ToolProviderAdapterInput;
}

const route = (): EnvironmentPinnedExecutorRoute =>
	environmentPinnedExecutorRoute({
		kind: "executor-route",
		routeId: "route:postgresql:local:1",
		requestId: "request:1",
		operationId: "operation:1",
		inputId: input().adapterInputId,
		inputKind: "tool-call",
		executorId: "postgresql:tool-executor",
		profileId: "postgresql:read-only:1.0.0",
		executionEnvironment: {
			environmentId: "environment:local-primary",
			revision: "environment-revision:1",
		},
	});

function fixture() {
	const g = graph();
	const inputs = g.node<ToolProviderAdapterInput>([], null, { name: "inputs" });
	const profiles = g.node<EnvironmentPinnedExecutorProfile>([], null, { name: "profiles" });
	const routes = g.node<EnvironmentPinnedExecutorRoute>([], null, { name: "routes" });
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null, { name: "admitted" });
	const gate = localHostExecutionGate(g, {
		inputs,
		profiles: [profiles],
		routes: [routes],
		admittedRunRequests: [admitted],
		now: () => 200,
	});
	inputs.set(input());
	profiles.set(profile());
	routes.set(route());
	let runs = 0;
	return {
		g,
		gate,
		admitRun() {
			runs += 1;
			admitted.set(
				requestEnvironmentPinnedToolProviderRun(input(), profile(), route(), {
					runId: `run:${runs}`,
				}),
			);
		},
	};
}

function build(): Built {
	const f = fixture();
	return {
		g: f.g,
		dispose: () => f.gate.dispose(),
		memberId: "localHostExecutionGate/status",
		member: f.gate.status as Node<unknown>,
		// The gate writes no state (its issues are a projection of its runtime node) and makes no
		// external call.
		issues: [],
		calls: [],
		closeCalls: () => [],
		lateInput: () => f.admitRun(),
	};
}

const noInput =
	"the gate subscribes to no input: its inputs are graph deps of its runtime node, which the release disconnects, so there is no unsubscribe to throw or re-enter from";

closingSuite({
	module: "execution-environment",
	build,
	sync: true,
	notApplicable: {
		"concurrent dispose":
			"dispose() is synchronous: no second caller can begin while a close is running",
		"re-entrant dispose": noInput,
		"throwing unsubscribe": noInput,
		"hung transport": "no transport: the gate has no external resource to close",
		"hung store": "no store: the gate has no external resource to close",
		"reply after close": "no asynchronous work: the gate waits on no external reply",
		"dispose inside a batch":
			"dispose() is synchronous, so its release runs inside the batch, where a release is refused as mid-wave (D124): it cannot release after the batch; its own test below pins what it does",
		"expired bound": "no bounded step: the gate has no in-flight work and no resource to close",
		"run stopped within its bound":
			"no run: the gate admits or refuses run requests and runs none itself, so the close stops no run",
		"run answering once closing began":
			"no run: the gate admits or refuses run requests and runs none itself, so the close stops no run",
		"run failing once closing began":
			"no run: the gate admits or refuses run requests and runs none itself, so the close stops no run",
		"internal write after a holder ended a state":
			"the gate writes no state: its outputs are projections of its runtime node, so there is no internal write to drop",
	},
});

describe("execution-environment: a refused dispose", () => {
	it("throws ReleaseRefusedError, and the gate admits no later run while a holder keeps it", () => {
		const f = fixture();
		const admittedRuns: unknown[] = [];
		const stop = f.gate.admittedRunRequests.subscribe((incoming) => {
			for (const m of incoming) if (m[0] === "DATA") admittedRuns.push(m[1]);
		});
		f.admitRun();
		expect(admittedRuns).toHaveLength(1);
		expect(() => f.gate.dispose()).toThrow(
			expect.objectContaining({ name: "ReleaseRefusedError" }),
		);
		expect(f.g.find("localHostExecutionGate/runtime")).toBeDefined();
		f.admitRun();
		expect(admittedRuns).toHaveLength(1);
		stop();
		f.gate.dispose();
		expect(f.g.find("localHostExecutionGate/runtime")).toBeUndefined();
	});
});

describe("execution-environment: dispose inside a batch", () => {
	it("is refused as mid-wave, admits nothing from the same batch, and a dispose after the batch releases", () => {
		const f = fixture();
		const admittedRuns: unknown[] = [];
		const stop = f.gate.admittedRunRequests.subscribe((incoming) => {
			for (const m of incoming) if (m[0] === "DATA") admittedRuns.push(m[1]);
		});
		let refused: unknown;
		f.g.batch(() => {
			f.admitRun();
			try {
				f.gate.dispose();
			} catch (error) {
				refused = error;
			}
		});
		expect(refused).toMatchObject({
			name: "ReleaseRefusedError",
			cause: expect.objectContaining({ message: expect.stringContaining("mid-wave") }),
		});
		// The run written in the same batch reaches the gate after its close began: nothing is admitted.
		expect(admittedRuns).toEqual([]);
		stop();
		f.gate.dispose();
		expect(f.g.find("localHostExecutionGate/runtime")).toBeUndefined();
	});
});
