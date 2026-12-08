/**
 * graphrefly-ts:CHECKPOINT-COVERAGE-TS (graphrefly:D802, graphrefly-ts:D178, D180, D186, D214).
 *
 * A graph-life runtime held by retain is captured while it runs, its working copy JSON private
 * state, and a restore mid-lifetime keeps that working copy and continues from it; every other
 * module constructor is either restorable or refused as `not restorable: <id>: <reason>`.
 */
import { describe, expect, it } from "vitest";
import { frameSource } from "../adapters/bridge-wire-edge-group.js";
import { cqrsRestoreRegistry } from "../cqrs/index.js";
import { cqrsMessagingRestoreRegistry } from "../cqrs/messaging.js";
import type { GraphCheckpoint } from "../graph/checkpoint.js";
import { stratify } from "../graph/composition.js";
import { reactiveIndex } from "../graph/data-structures/reactive-index.js";
import { reactiveLog } from "../graph/data-structures/reactive-log.js";
import { type Graph, graph } from "../graph/graph.js";
import { define, filter, type Operator, scan } from "../graph/operators.js";
import { defaultRestoreRegistry, restoreGraph } from "../graph/restore.js";
import {
	fromCron,
	fromHttp,
	fromHttpWithOptions,
	fromProcess,
	fromSSE,
	fromWebhook,
	fromWebSocket,
	runProcess,
	timer,
} from "../graph/sources.js";
import { messageBus } from "../messaging/index.js";
import type { Node } from "../node/node.js";
import { breakerRestoreRegistry, processRestoreRegistry } from "../orchestration/index.js";
import {
	type AdmissionHandoffCandidate,
	type AdmissionHandoffDecision,
	admissionHandoff,
	admissionHandoffRestoreRegistry,
} from "../patterns/admission-handoff.js";
import {
	keyedRateLimitRestoreRegistry,
	localFixedWindowRateLimitRestoreRegistry,
} from "../rate-limit/index.js";
import { solutionOccurrenceJoin } from "../solutions/occurrence.js";
import {
	fromFSWatch,
	fromGitPoll,
	fromSpawn,
	runProcess as nodeRunProcess,
} from "../sources/node.js";
import { workQueue } from "../work-queue/index.js";
import { asState } from "./helpers/as-state.js";
import { constructors, type Input } from "./helpers/module-constructors.js";

function roundTrip(g: Graph): GraphCheckpoint {
	return JSON.parse(JSON.stringify(g.checkpoint())) as GraphCheckpoint;
}

/** Subscribe to each node and collect the DATA after its subscribe snapshot. */
function collect(g: Graph, ids: readonly string[]): Record<string, unknown[]> {
	const out: Record<string, unknown[]> = {};
	for (const id of ids) {
		const node = g.find(id);
		if (node === undefined) throw new Error(`no node '${id}'`);
		const seen: unknown[] = [];
		out[id] = seen;
		node.subscribe((msgs) => {
			if (msgs[0]?.[0] === "START") return;
			for (const m of msgs) if (m[0] === "DATA") seen.push(m[1]);
		});
	}
	return out;
}

function set<T>(g: Graph, id: string, value: T): void {
	asState(g.find(id) as Node<T>).set(value);
}

/** Run the same continuation on the original and the restored graph; both must emit the same. */
function continueBoth(
	original: Graph,
	restored: Graph,
	ids: readonly string[],
	step: (g: Graph) => void,
): Record<string, unknown[]> {
	const a = collect(original, ids);
	const b = collect(restored, ids);
	step(original);
	step(restored);
	expect(b).toEqual(a);
	return b;
}

function lifetimeState(checkpoint: GraphCheckpoint, id: string): unknown {
	const node = checkpoint.nodes.find((n) => n.id === id);
	if (node === undefined) throw new Error(`no node '${id}' in checkpoint`);
	return node.lifetime?.state;
}

describe("admissionHandoff: captured while it runs, restored mid-lifetime", () => {
	const candidate = (id: string, fp = `cf-${id}`): AdmissionHandoffCandidate<{ id: string }> => ({
		kind: "admission-handoff-candidate",
		candidateId: id,
		candidateFingerprint: fp,
		value: { id },
	});
	const decision = (
		id: string,
		state: "admitted" | "rejected",
		fp = `cf-${id}`,
	): AdmissionHandoffDecision<{ policy: string }> => ({
		kind: "admission-handoff-decision",
		decisionId: `d-${id}`,
		decisionFingerprint: `df-${id}-${state}`,
		candidateId: id,
		candidateFingerprint: fp,
		state,
		reason: { policy: "p" },
	});
	const ids = ["h/accepted", "h/rejected", "h/status", "h/issues", "h/cursor"] as const;

	function build(): Graph {
		const g = graph({ name: "owner" });
		const candidates = g.node<AdmissionHandoffCandidate<{ id: string }>>([], null, {
			name: "candidates",
		});
		const decisions = g.node<AdmissionHandoffDecision<{ policy: string }>>([], null, {
			name: "decisions",
		});
		admissionHandoff(g, { name: "h", candidates, decisions, maxPending: 4, maxRecent: 4 });
		// The fact projections are not retained by the bundle; a host watches them.
		collect(g, ids);
		set(g, "candidates", candidate("c1")); // pending candidate
		set(g, "decisions", decision("c2", "admitted")); // pending decision
		set(g, "candidates", candidate("c3"));
		set(g, "decisions", decision("c3", "admitted")); // accepted
		set(g, "candidates", candidate("c4"));
		set(g, "decisions", decision("c4", "rejected")); // rejected
		return g;
	}

	it("its correlation and accepted working copy are JSON private state with recipes", () => {
		const g = build();
		const checkpoint = roundTrip(g);
		const byId = new Map(checkpoint.nodes.map((n) => [n.id, n]));
		expect(byId.get("h/correlation")?.recipe).toEqual({
			ref: "admissionHandoff.correlation",
			config: { name: "h", maxPending: 4, maxRecent: 4 },
		});
		expect(byId.get("h/accepted")?.recipe).toEqual({
			ref: "admissionHandoff.accepted",
			config: { maxRecent: 4 },
		});
		for (const kind of ["admitted", "rejected", "status", "issues", "cursor"])
			expect(byId.get(`h/${kind}`)?.recipe?.ref).toBe("admissionHandoff.fact");
		const correlation = lifetimeState(checkpoint, "h/correlation") as Record<string, unknown>;
		expect(correlation).toMatchObject({
			pendingCandidates: [candidate("c1")],
			pendingDecisions: [decision("c2", "admitted")],
			sequence: 6,
			statusSequence: 6,
			issueSequence: 0,
		});
		expect(
			(correlation.terminals as { candidateId: string; state: string }[]).map((t) => [
				t.candidateId,
				t.state,
			]),
		).toEqual([
			["c3", "accepted"],
			["c4", "rejected"],
		]);
		expect(lifetimeState(checkpoint, "h/accepted")).toEqual({
			order: [JSON.stringify(["cf-c3", "df-c3-admitted"])],
		});
	});

	it("a restore keeps the working copy and continues exactly as the original", () => {
		const g = build();
		const checkpoint = roundTrip(g);
		const restored = restoreGraph(checkpoint, {
			registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry },
		});
		// A restored graph captured again before anything subscribes keeps the saved state (a host
		// input built with g.node restores as a state, so its factory name is set aside here).
		const withoutStateFactory = (c: GraphCheckpoint) =>
			c.nodes.map((n) => (n.kind === "state" ? { ...n, factory: "" } : n));
		expect(withoutStateFactory(roundTrip(restored))).toEqual(withoutStateFactory(checkpoint));
		// The bundle's own hold is not part of a checkpoint (graphrefly-ts:D194 (1)).
		restored.retain("h/accepted");
		const out = continueBoth(g, restored, ids, (x) => {
			set(x, "decisions", decision("c1", "admitted")); // settles the pending candidate
			set(x, "candidates", candidate("c2")); // settles the pending decision
			set(x, "candidates", candidate("c3")); // a replay of a terminal: no second accept
			set(x, "candidates", candidate("c4", "other")); // identity conflict
		});
		expect(out["h/accepted"]).toMatchObject([{ candidateId: "c1" }, { candidateId: "c2" }]);
		// The status numbering goes on from the saved sequence.
		expect((out["h/status"] as { statusId: string }[])[0]?.statusId).toBe("h/status/7");
		expect(out["h/issues"]).toMatchObject([{ code: "candidate-identity-conflict" }]);
		expect((out["h/cursor"] as { recentTerminals: number }[]).at(-1)).toMatchObject({
			pendingCandidates: 0,
			pendingDecisions: 0,
			recentTerminals: 4,
		});
		// The replayed terminal is recognized from the restored working copy.
		expect(out["h/status"]).toContainEqual(
			expect.objectContaining({ state: "replayed", candidateId: "c3" }),
		);
	});

	it("at its bounds a restore continues exactly as the original: pending capacity and eviction", () => {
		const g = graph({ name: "owner" });
		const candidates = g.node<AdmissionHandoffCandidate<{ id: string }>>([], null, {
			name: "candidates",
		});
		const decisions = g.node<AdmissionHandoffDecision<{ policy: string }>>([], null, {
			name: "decisions",
		});
		admissionHandoff(g, { name: "h", candidates, decisions, maxPending: 2, maxRecent: 2 });
		collect(g, ids);
		for (const id of ["t1", "t2", "t3"]) {
			set(g, "candidates", candidate(id));
			set(g, "decisions", decision(id, id === "t2" ? "rejected" : "admitted"));
		}
		set(g, "candidates", candidate("p1"));
		set(g, "candidates", candidate("p2")); // pending candidates at capacity
		const restored = restoreGraph(roundTrip(g), {
			registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry },
		});
		restored.retain("h/accepted");
		const out = continueBoth(g, restored, ids, (x) => {
			set(x, "candidates", candidate("p3")); // over capacity
			set(x, "candidates", candidate("t1")); // t1 was evicted: not a replay
			set(x, "candidates", candidate("t3")); // still recent: a replay
			set(x, "decisions", decision("p1", "admitted"));
			set(x, "decisions", decision("t4", "admitted"));
			set(x, "decisions", decision("t5", "rejected"));
			set(x, "decisions", decision("t6", "admitted")); // pending decisions over capacity
			set(x, "candidates", candidate("t4"));
		});
		expect(out["h/issues"]).toContainEqual(
			expect.objectContaining({ code: "pending-capacity-exceeded" }),
		);
		expect(out["h/status"]).toContainEqual(
			expect.objectContaining({ state: "replayed", candidateId: "t3" }),
		);
		expect(out["h/status"]).not.toContainEqual(
			expect.objectContaining({ state: "replayed", candidateId: "t1" }),
		);
		expect(out["h/accepted"]).toMatchObject([{ candidateId: "p1" }, { candidateId: "t4" }]);
		expect((out["h/cursor"] as { recentTerminals: number }[]).at(-1)).toMatchObject({
			recentTerminals: 2,
		});
	});
});

/** Every restore registry fragment the package exports (graphrefly-ts:D186 (1)). */
const packageRegistry = {
	...defaultRestoreRegistry,
	...cqrsRestoreRegistry,
	...cqrsMessagingRestoreRegistry,
	...processRestoreRegistry,
	...breakerRestoreRegistry,
	...keyedRateLimitRestoreRegistry,
	...localFixedWindowRateLimitRestoreRegistry,
	...admissionHandoffRestoreRegistry,
};

/** The exact message a call is refused with. */
function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected a refusal");
}

/**
 * Each public module constructor, built over cold inputs: either it captures and restores with
 * the package's registries ("restorable"), or capture refuses it with the shared text, naming the
 * first node in creation order that cannot be saved. graphrefly-ts:D214 keeps messageBus,
 * workQueue (graphrefly-ts:MESSAGE-BUS-WORK-QUEUE-CHECKPOINT-TS), wireBridge (graphrefly-ts:D194
 * (2)), the solutions modules (graphrefly-ts:D211) and the remaining (b) factories refused. A module
 * that gains recipes moves here from its refusal to "restorable".
 */
const CATALOGUE_OUTCOMES: Readonly<Record<string, string>> = {
	lazyCollectionMethods:
		"not restorable: reactiveList/snapshot: local-only, built or replaced without a recipe",
	lazyMessageBusProjections:
		"not restorable: messageBus/commands: local-only, built or replaced without a recipe",
	nodeCanvasTextMeasurements:
		"not restorable: text/nodeCanvasMeasureCapability: local-only, built or replaced without a recipe",
	causalOccurrenceBundle:
		"not restorable: causalOccurrence/input/occurrences: local-only, built or replaced without a recipe",
	admissionHandoff: "restorable",
	agenticMemoryApplicationEvidenceStoreFrameBundle:
		"not restorable: agenticMemoryApplicationEvidenceStoreFrame/projection: local-only, built or replaced without a recipe",
	agenticMemoryBundle:
		"not restorable: agenticMemory/projection: local-only, built or replaced without a recipe",
	agenticMemoryCommittedFactReadMaterializationBundle:
		"not restorable: agenticMemoryCommittedFactReadMaterialization/projection: local-only, built or replaced without a recipe",
	agenticMemoryConsolidationApplicationBundle:
		"not restorable: agenticMemoryConsolidationApplication/input: its private state is not JSON",
	agenticMemoryConsolidationBundle:
		"not restorable: agenticMemoryConsolidation/snapshot: local-only, built or replaced without a recipe",
	agenticMemoryContextPackingBundle:
		"not restorable: agenticMemoryContextPacking/snapshot: local-only, built or replaced without a recipe",
	agenticMemoryDurabilityGateBundle:
		"not restorable: agenticMemoryDurabilityGate/projection: local-only, built or replaced without a recipe",
	agenticMemoryKgProjectionBundle:
		"not restorable: agenticMemoryKgProjection/snapshot: local-only, built or replaced without a recipe",
	agenticMemoryMaterializedFactLogBootstrapBundle:
		"not restorable: agenticMemoryMaterializedFactLogBootstrap/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordAdmissionBundle:
		"not restorable: agenticMemoryRecordAdmission/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordAdmissionPolicySourceBundle:
		"not restorable: agenticMemoryRecordAdmissionPolicySource/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordApplicationBundle:
		"not restorable: agenticMemoryRecordApplication/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordApplicationEvidenceFactsBundle:
		"not restorable: agenticMemoryRecordApplicationEvidenceFacts/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordApplicationPriorEvidenceBundle:
		"not restorable: agenticMemoryRecordApplicationPriorEvidence/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordMaterializerBundle:
		"not restorable: agenticMemoryRecordMaterializer/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordStoreFrameBundle:
		"not restorable: agenticMemoryRecordStoreFrame/projection: local-only, built or replaced without a recipe",
	agenticMemoryRecordUseGateBundle:
		"not restorable: agenticMemoryRecordUseGate/snapshot: local-only, built or replaced without a recipe",
	agenticMemoryRetentionBundle:
		"not restorable: agenticMemoryRetention/snapshot: local-only, built or replaced without a recipe",
	agenticWorkItemMemoryApplicationRecipeBundle:
		"not restorable: agenticWorkItemMemoryApplicationRecipe/input: local-only, built or replaced without a recipe",
	agenticWorkItemMemoryBridgeBundle:
		"not restorable: agenticWorkItemMemoryBridge/projection: local-only, built or replaced without a recipe",
	agentRequestLedgerViews:
		"not restorable: agentRequests/views: local-only, built or replaced without a recipe",
	attachKeyedRateLimitAuthority:
		"not restorable: keyedRateLimitAuthority/events: local-only, built or replaced without a recipe",
	attachToolProviderAdapterRuntime:
		"not restorable: toolProviderAdapterRuntime/retentionPolicy: its retained values are not JSON",
	blockAdaptersProvider:
		"not restorable: blockAdapters: local-only, built or replaced without a recipe",
	blockMeasurementProvider:
		"not restorable: blocks/measurements: local-only, built or replaced without a recipe",
	breakerBundle: "restorable",
	canvasTextMeasurements:
		"not restorable: text/canvasMeasureCapability: its retained values are not JSON",
	capabilityAdmissionProjector:
		"not restorable: capabilityAdmissions/runtime: local-only, built or replaced without a recipe",
	capabilityTextMeasurements:
		"not restorable: text/measureCapability: local-only, built or replaced without a recipe",
	cellTextMeasurements: "not restorable: text/measureCapability: its retained values are not JSON",
	cqrs: "restorable",
	cqrsEventOutboxCommands: "restorable",
	cqrsMessageAckCommands: "restorable",
	cqrsMessagingRecipe:
		"not restorable: cqrsMessaging/runtime: local-only, built or replaced without a recipe",
	cqrsProjection: "not restorable: cqrsProjection: local-only, built or replaced without a recipe",
	cqrsWorkQueueRecipe:
		"not restorable: cqrsWorkQueue/runtime: local-only, built or replaced without a recipe",
	effectRunCompletionProjector:
		"not restorable: effectRunCompletion/runtime: local-only, built or replaced without a recipe",
	eventFlow: "not restorable: eventFlow/runtime: local-only, built or replaced without a recipe",
	eventFlowProjection:
		"not restorable: eventFlowProjection/ledger: its retained values are not JSON",
	executorOutcomeViewProjector:
		"not restorable: executorOutcomeViews/runtime: local-only, built or replaced without a recipe",
	executorWorkQueueRecipe:
		"not restorable: executorWorkQueue/runtime: local-only, built or replaced without a recipe",
	frameSource: "not restorable: frameSource: a live connection is not restored",
	httpToolProviderRuntime:
		"not restorable: httpToolProviderRuntime/runs/runtime: its private state is not JSON",
	imageSizeMeasurements:
		"not restorable: imageSizeMeasurements: local-only, built or replaced without a recipe",
	injectedTextMeasurements:
		"not restorable: text/measureCapability: its retained values are not JSON",
	keyedRateLimitAdmissionBundle: "restorable",
	knowledgeGraphReducerBundle:
		"not restorable: knowledgeGraph/snapshot: local-only, built or replaced without a recipe",
	localFixedWindowRateLimitBundle: "restorable",
	memoryRetrievalBundle:
		"not restorable: memoryRetrieval/snapshot: local-only, built or replaced without a recipe",
	mergeMeasurements: "not restorable: measurements: local-only, built or replaced without a recipe",
	messageBus: "not restorable: messageBus/commands: local-only, built or replaced without a recipe",
	openPersistentAgenticMemoryRecords: "restorable",
	openPersistentReactiveIndex: "restorable",
	openPersistentReactiveList: "restorable",
	openPersistentReactiveLog: "restorable",
	openPersistentReactiveMap: "restorable",
	orchestrationMessageAckCommands:
		"not restorable: orchestrationMessaging/ackCommands: local-only, built or replaced without a recipe",
	orchestrationMessagingRecipe:
		"not restorable: orchestrationMessaging/runtime: local-only, built or replaced without a recipe",
	orchestrationWorkQueueRecipe:
		"not restorable: orchestrationWorkQueue/runtime: local-only, built or replaced without a recipe",
	persistAgenticMemoryRecords: "restorable",
	persistReactiveCollection:
		"not restorable: reactiveList/snapshot: local-only, built or replaced without a recipe",
	precomputedTextMeasurements:
		"not restorable: text/measureCapability: its retained values are not JSON",
	processBundle: "not restorable: process/runtime: local-only, built or replaced without a recipe",
	processEffectRunner:
		"not restorable: process/runtime: local-only, built or replaced without a recipe",
	processEventOutboxCommands:
		"not restorable: orchestrationMessaging/outboxCommands: local-only, built or replaced without a recipe",
	reactiveBlockLayout:
		"not restorable: reactiveBlockLayout/measuredBlocks: local-only, built or replaced without a recipe",
	reactiveCascadingCache:
		"not restorable: reactiveCascadingCache/events: local-only, built or replaced without a recipe",
	reactiveFlowLayout:
		"not restorable: reactiveFlowLayout/segments: local-only, built or replaced without a recipe",
	reactiveIndex:
		"not restorable: reactiveIndex/snapshot: local-only, built or replaced without a recipe",
	reactiveLayout:
		"not restorable: reactiveLayout/segments: local-only, built or replaced without a recipe",
	reactiveList:
		"not restorable: reactiveList/snapshot: local-only, built or replaced without a recipe",
	reactiveLog:
		"not restorable: reactiveLog/snapshot: local-only, built or replaced without a recipe",
	reactiveMap: "not restorable: reactiveMap/apply: local-only, built or replaced without a recipe",
	reactNativeLayoutMeasurements:
		"not restorable: reactNativeLayoutMeasurements: local-only, built or replaced without a recipe",
	readinessMeasurements:
		"not restorable: readiness/measurements: local-only, built or replaced without a recipe",
	readinessTextMeasurements:
		"not restorable: text/measurements: local-only, built or replaced without a recipe",
	remoteCall: "not restorable: wireBridge/events: its private state is not JSON",
	remoteResponder: "not restorable: wireBridge/events: its private state is not JSON",
	requestSatisfactionProjector:
		"not restorable: requestSatisfaction/runtime: local-only, built or replaced without a recipe",
	retryStatusBundle: "not restorable: retry/status: local-only, built or replaced without a recipe",
	scheduledReadinessProjector:
		"not restorable: scheduledReadiness/runtime: local-only, built or replaced without a recipe",
	skiaTextMeasurements:
		"not restorable: text/measureCapability: local-only, built or replaced without a recipe",
	structuredAgentDecisionInterpreter:
		"not restorable: structuredAgentDecisionInterpreter/runtime: local-only, built or replaced without a recipe",
	svgBoundsMeasurements:
		"not restorable: svgBoundsMeasurements: local-only, built or replaced without a recipe",
	textMeasurementProvider:
		"not restorable: text/measurements: local-only, built or replaced without a recipe",
	timeoutBundle: "not restorable: timeout/status: local-only, built or replaced without a recipe",
	toHttp: "not restorable: toHttp: a live connection is not restored",
	toolProviderAdapterInputProjector:
		"not restorable: toolProviderAdapterInput/runtime: local-only, built or replaced without a recipe",
	toolProviderExecutionRecipe:
		"not restorable: toolProviderExecution/policy/runtime: its private state is not JSON",
	toolProviderPolicyResolutionProjector:
		"not restorable: toolProviderPolicyResolution/runtime: local-only, built or replaced without a recipe",
	toolProviderRunAdmissionProjector:
		"not restorable: toolProviderRunAdmission/runtime: its retained values are not JSON",
	toolProviderRunRetryProjector:
		"not restorable: toolProviderRunRetry/runtime: local-only, built or replaced without a recipe",
	toProcess: "not restorable: toProcess: a live connection is not restored",
	toTopic: "not restorable: messageBus/commands: local-only, built or replaced without a recipe",
	toWebSocket: "not restorable: toWebSocket: a live connection is not restored",
	webSocketSession: "not restorable: webSocketSession/events: a live connection is not restored",
	wireBridge: "not restorable: wireBridge/events: its private state is not JSON",
	wireBridgeAckDriver: "not restorable: wireBridge/events: its private state is not JSON",
	wireBridgeProtobuf: "not restorable: wireBridge/events: its private state is not JSON",
	wireEdgeGroupIn: "not restorable: g/in: local-only, built or replaced without a recipe",
	wireEdgeGroupOut: "not restorable: g/out: local-only, built or replaced without a recipe",
	workerDerived: "not restorable: workerDerived: a running worker is not restored",
	workItemAuthoringProjector:
		"not restorable: workItemAuthoring/runtime: local-only, built or replaced without a recipe",
	workItemDomainActionAdmissionProjector:
		"not restorable: workItemDomainActionAdmissions/runtime: local-only, built or replaced without a recipe",
	workItemDomainActionApplicationProjector:
		"not restorable: workItemDomainActionApplication/runtime: local-only, built or replaced without a recipe",
	workItemDomainActionCapabilityGuardProjector:
		"not restorable: workItemDomainActionCapabilityGuard/runtime: local-only, built or replaced without a recipe",
	workItemDomainActionProposalIntakeProjector:
		"not restorable: workItemDomainActionIntake/runtime: local-only, built or replaced without a recipe",
	workItemEffectPlanProjector:
		"not restorable: workItemEffectPlans/runtime: local-only, built or replaced without a recipe",
	workItemExecutionRecipe:
		"not restorable: workItemExecution/seeds: local-only, built or replaced without a recipe",
	workItemSeedProjector:
		"not restorable: workItemSeeds: local-only, built or replaced without a recipe",
	workItemVerificationRequestLowerer:
		"not restorable: workItemVerificationRequests/runtime: local-only, built or replaced without a recipe",
	workItemVerificationResultMapper:
		"not restorable: workItemVerificationResults/runtime: local-only, built or replaced without a recipe",
	workItemWorkQueueRecipe:
		"not restorable: workItemWorkQueue/submitCommands: local-only, built or replaced without a recipe",
	workQueue: "not restorable: messageBus/commands: local-only, built or replaced without a recipe",
	workQueueLeaseExpirationCommandProjector:
		"not restorable: workQueueLeaseExpirationCommands/runtime: local-only, built or replaced without a recipe",
	workQueueReadinessHandoffProjector:
		"not restorable: workQueueReadinessHandoff/runtime: local-only, built or replaced without a recipe",
	workQueueScheduledReadinessProjector:
		"not restorable: workQueueScheduledReadiness/runtime: local-only, built or replaced without a recipe",
	workspaceProposalDomainActionApplicationProjector:
		"not restorable: workspaceProposalDomainActionApplication/runtime: local-only, built or replaced without a recipe",
	workspaceProposalFamilyApplicationDiagnosticProjector:
		"not restorable: workspaceProposalFamilyApplicationDiagnostic/runtime: local-only, built or replaced without a recipe",
	workspaceProposalFamilyApplicationReadModelProjector:
		"not restorable: workspaceProposalFamilyApplicationReadModel/runtime: local-only, built or replaced without a recipe",
	workspaceProposalFamilyApplicationReadModelsProjector:
		"not restorable: workspaceProposalFamilyApplicationReadModels/runtime: local-only, built or replaced without a recipe",
	workspaceProposalFamilyOutcomeDetailSupplyProjector:
		"not restorable: workspaceProposalFamilyOutcomeDetailSupply/runtime: local-only, built or replaced without a recipe",
	workspaceProposalProjectionReleaseDiagnosticProjector:
		"not restorable: workspaceProposalProjectionReleaseDiagnostic/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairActionDescriptorProjector:
		"not restorable: workspaceProposalRepairActionDescriptor/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairActionDisplayPolicyAdvisoryProjector:
		"not restorable: workspaceProposalRepairActionDisplayPolicyAdvisory/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairActionIntentProjector:
		"not restorable: workspaceProposalRepairActionIntent/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairReviewDecisionRecordingProjector:
		"not restorable: workspaceProposalRepairReviewDecisionRecording/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairReviewProjector:
		"not restorable: workspaceProposalRepairReview/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairReviewStatusProjector:
		"not restorable: workspaceProposalRepairReviewStatus/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairSuccessorProposalIntakePreviewProjector:
		"not restorable: workspaceProposalRepairSuccessorProposalIntakePreview/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRepairSuccessorProposalReadyRequestPreparationProjector:
		"not restorable: workspaceProposalRepairSuccessorProposalReadyRequestPreparation/runtime: local-only, built or replaced without a recipe",
	workspaceProposalRequiredInputResponseApplicationProjector:
		"not restorable: workspaceProposalRequiredInputResponseApplication/runtime: local-only, built or replaced without a recipe",
	workspaceProposalWorkItemLinkApplicationProjector:
		"not restorable: workspaceProposalWorkItemLinkApplication/runtime: local-only, built or replaced without a recipe",
	workspaceProposalWorkItemSpawnApplicationProjector:
		"not restorable: workspaceProposalWorkItemSpawnApplication/runtime: local-only, built or replaced without a recipe",
};

describe("module catalogue: restorable, or refused with the shared text", () => {
	it("pins an outcome for every public module constructor", () => {
		expect(constructors.map(([name]) => name).sort()).toEqual(
			Object.keys(CATALOGUE_OUTCOMES).sort(),
		);
	});

	it.each(constructors)("%s", (name, build) => {
		const g = graph();
		const input: Input = (n) => g.find(`input/${n}`) ?? g.node([], null, { name: `input/${n}` });
		build(g, input);
		let outcome: string;
		try {
			const checkpoint = roundTrip(g);
			restoreGraph(checkpoint, { registry: packageRegistry });
			outcome = "restorable";
		} catch (error) {
			outcome = (error as Error).message;
			// R-checkpoint@1: one form of refusal in every package.
			expect(outcome).toMatch(/^not restorable: [^:]+: .+$/);
		}
		expect(outcome).toBe(CATALOGUE_OUTCOMES[name]);
	});
});

describe("refused classes, while they run", () => {
	it("messageBus and workQueue: closure state, no recipe (graphrefly-ts:D214 (2))", () => {
		const g = graph();
		const bus = messageBus(g, { name: "bus", topics: ["jobs"] });
		const queue = workQueue(g, { queueId: "q", topic: "jobs", subscriptionId: "w", bus });
		queue.submit({ task: "index" });
		bus.publish("jobs", { task: "other" });
		expect(refusal(() => g.checkpoint())).toBe(
			"not restorable: bus/commands: local-only, built or replaced without a recipe",
		);
	});

	it("the solutions occurrence join: Map private state, no recipe (graphrefly-ts:D211)", () => {
		const g = graph();
		const left = g.node<never>([], null, { name: "left" });
		const right = g.node<never>([], null, { name: "right" });
		const joined = solutionOccurrenceJoin(g, left, right, {
			name: "join",
			factory: "testJoin",
			maxOccurrences: 2,
			project: (l, r) => [l, r],
		});
		joined.subscribe(() => {});
		expect(refusal(() => g.checkpoint())).toBe(
			"not restorable: join/left: local-only, built or replaced without a recipe",
		);
	});

	it("an operator's plain callback is local-only; a definition makes it restorable", () => {
		const plain = graph();
		const s = plain.state(1, { name: "s" });
		plain
			.initNode(
				filter((v: number) => v > 0),
				[s],
			)
			.subscribe(() => {});
		expect(refusal(() => plain.checkpoint())).toBe(
			"not restorable: filter#0: local-only, built or replaced without a recipe",
		);
		const folded = graph();
		folded
			.initNode(
				scan((a: number, v: number) => a + v, 0),
				[folded.state(1, { name: "s" })],
			)
			.subscribe(() => {});
		expect(refusal(() => folded.checkpoint())).toBe(
			"not restorable: scan#0: local-only, built or replaced without a recipe",
		);

		const positive = define("coverage.positive", (v: number) => v > 0);
		const named = graph();
		named.initNode(filter(positive), [named.state(1, { name: "s" })]).subscribe(() => {});
		const restored = restoreGraph(roundTrip(named), {
			registry: { ...defaultRestoreRegistry, [positive.ref]: positive },
		});
		expect(restored.find("filter#0")?.cache).toBe(1);

		// A two-argument reducer is registered as it is, with no cast (DefinedFn takes any arguments).
		const sum = define("coverage.sum", (a: number, v: number) => a + v);
		const summed = graph();
		const input = summed.state(1, { name: "s" });
		summed.initNode(scan(sum, 0), [input]).subscribe(() => {});
		input.set(2);
		const again = restoreGraph(roundTrip(summed), {
			registry: { ...defaultRestoreRegistry, [sum.ref]: sum },
		});
		again.find("scan#0")?.subscribe(() => {});
		asState<number>(again.find("s") as Node<number>).set(4);
		expect(again.find("scan#0")?.cache).toBe(7);
	});

	it("stratify's branches carry the classifier as a plain function: local-only", () => {
		const g = graph();
		const routed = stratify(
			g,
			g.state(1, { name: "s" }),
			[{ name: "pos", rule: 0 }],
			(rule, v: number) => v > rule,
		);
		for (const branch of Object.values(routed.branches)) branch.subscribe(() => {});
		expect(refusal(() => g.checkpoint())).toBe(
			"not restorable: branch/pos: local-only, built or replaced without a recipe",
		);
	});

	it("a timer given an abort signal is local-only; without one it restores", () => {
		const signalled = graph();
		signalled.initNode(timer(1000, { signal: new AbortController().signal }), []);
		expect(refusal(() => signalled.checkpoint())).toBe(
			"not restorable: timer#0: local-only, built or replaced without a recipe",
		);
		const plain = graph();
		plain.initNode(timer(1000), []);
		expect(
			restoreGraph(roundTrip(plain), { registry: defaultRestoreRegistry }).find("timer#0"),
		).toBeDefined();
	});

	it("helpers built beside a collection are not saved: the host builds them again", () => {
		const g = graph();
		const log = reactiveLog(g, [1, 2, 3], { name: "log" });
		const tail = log.tail(1);
		const slice = log.slice(0, 2);
		const total = log.scan(0, (a: number, v: number) => a + v);
		const index = reactiveIndex<string, number>(g, { name: "idx" });
		const byPrimary = index.byPrimary;
		for (const n of [tail, slice, total, byPrimary]) n.subscribe(() => {});
		expect(tail.cache).toEqual([3]);
		expect(total.cache).toBe(6);
		const checkpoint = roundTrip(g);
		const saved = checkpoint.nodes.map((n) => n.id);
		expect(saved.filter((id) => /tail|slice|scan|byPrimary/i.test(id))).toEqual([]);
		const restored = restoreGraph(checkpoint, { registry: defaultRestoreRegistry });
		// The collection comes back; its views beside it do not (the host builds them again).
		expect(restored.find("log/delta")).toBeDefined();
		expect(restored.find("log/tail")).toBeUndefined();
	});
});

describe("sources whose work lives outside the graph give their own reason (graphrefly-ts:D216 (2))", () => {
	const LIVE = "a live connection is not restored";
	const WATCH = "its watch state is held outside the graph";
	const cases: readonly [string, () => Operator<never, unknown>, string][] = [
		["fromHttp", () => fromHttp("https://example.test/secret?token=t"), LIVE],
		[
			"fromHttpWithOptions",
			() =>
				fromHttpWithOptions({
					method: "POST",
					url: "https://example.test",
					headers: [["authorization", "Bearer t"]],
				}),
			LIVE,
		],
		["fromSSE", () => fromSSE("https://example.test/events"), LIVE],
		["fromWebSocket", () => fromWebSocket("wss://example.test"), LIVE],
		["fromWebhook", () => fromWebhook("hook"), LIVE],
		["fromProcess", () => fromProcess("echo", ["x"]), LIVE],
		["runProcess", () => runProcess("echo", ["x"]), LIVE],
		["nodeRunProcess", () => nodeRunProcess("echo", ["x"]), LIVE],
		["fromSpawn", () => fromSpawn("echo", ["x"]), LIVE],
		["fromCron", () => fromCron("* * * * *"), WATCH],
		["fromFSWatch", () => fromFSWatch("."), WATCH],
		["fromGitPoll", () => fromGitPoll("."), WATCH],
	];
	for (const [id, make, reason] of cases)
		it(`${id}: refused at capture as '${reason}'; nothing of its request is saved`, () => {
			const g = graph();
			g.initNode(make(), [], { name: id });
			expect(refusal(() => g.checkpoint())).toBe(`not restorable: ${id}: ${reason}`);
		});

	it("a recipe the caller gives the node sets the reason aside", () => {
		const g = graph();
		g.initNode(fromHttp("https://example.test"), [], {
			name: "h",
			recipe: { ref: "host.http" },
		});
		const checkpoint = g.checkpoint();
		expect(checkpoint.nodes.find((n) => n.id === "h")?.recipe).toEqual({ ref: "host.http" });
		expect(JSON.stringify(checkpoint)).not.toContain("example.test");
	});

	it("the reason is not a recipe: definition shows none, and a requireRecipe graph refuses the source when it is built", () => {
		const g = graph();
		g.initNode(fromHttp("https://example.test"), [], { name: "h" });
		expect(g.definition("h").recipe).toBeUndefined();
		const requiring = graph({ requireRecipe: true });
		expect(
			refusal(() => requiring.initNode(fromHttp("https://example.test"), [], { name: "h" })),
		).toBe("node: h: this graph requires a recipe on every computed node (R-node)");
	});

	it("a profiled graph gives the same reasons", () => {
		const g = graph({ profile: true });
		g.initNode(fromHttp("https://example.test"), [], { name: "h" });
		expect(refusal(() => g.checkpoint())).toBe(`not restorable: h: ${LIVE}`);
		const cron = graph({ profile: true });
		cron.initNode(fromCron("* * * * *"), [], { name: "c" });
		expect(refusal(() => cron.checkpoint())).toBe(`not restorable: c: ${WATCH}`);
	});

	it("a replace with the node's own function keeps the reason, profiled or not", () => {
		// frameSource marks its node after the graph has wrapped the function; initNode before.
		const builds: readonly [string, (g: Graph) => void][] = [
			["f", (g) => frameSource(g, () => undefined, { name: "f" })],
			["h", (g) => g.initNode(fromHttp("https://example.test"), [], { name: "h" })],
		];
		for (const profile of [false, true])
			for (const [id, build] of builds) {
				const g = graph({ profile });
				build(g);
				const own = g.definition(id).fn;
				if (own === null) throw new Error("no function");
				g.replace(id, [], own);
				expect(refusal(() => g.checkpoint())).toBe(`not restorable: ${id}: ${LIVE}`);
			}
	});

	it("a node replaced with a function of its own is local-only again", () => {
		const g = graph();
		g.initNode(fromHttp("https://example.test"), [], { name: "h" });
		g.replace("h", [], () => {});
		expect(refusal(() => g.checkpoint())).toBe(
			"not restorable: h: local-only, built or replaced without a recipe",
		);
	});

	it("a replace with another function takes the reason away for good: the factory's function back is local-only, profiled or not (graphrefly-ts:D218 (2))", () => {
		const LOCAL = "local-only, built or replaced without a recipe";
		const builds: readonly [string, (g: Graph) => void][] = [
			["f", (g) => frameSource(g, () => undefined, { name: "f" })],
			["h", (g) => g.initNode(fromHttp("https://example.test"), [], { name: "h" })],
		];
		for (const profile of [false, true])
			for (const [id, build] of builds)
				for (const captureBetween of [false, true]) {
					const g = graph({ profile });
					build(g);
					const first = g.definition(id);
					if (first.fn === null) throw new Error("no function");
					g.replace(id, [], () => {});
					if (captureBetween)
						expect(refusal(() => g.checkpoint())).toBe(`not restorable: ${id}: ${LOCAL}`);
					g.replace(id, [], first.fn);
					expect(refusal(() => g.checkpoint())).toBe(`not restorable: ${id}: ${LOCAL}`);
					// The factory's function and setup together change nothing: the mark is gone.
					g.replace(id, [], first.fn, first.setup === undefined ? {} : { setup: first.setup });
					expect(refusal(() => g.checkpoint())).toBe(`not restorable: ${id}: ${LOCAL}`);
				}
	});

	it("a replace that is refused or discarded leaves the reason (graphrefly-ts:D218 (2))", () => {
		const g = graph();
		const h = g.initNode(fromHttp("https://example.test"), [], { name: "h" });
		expect(refusal(() => g.replace(h, [h], () => {}))).toContain("replace");
		expect(refusal(() => g.checkpoint())).toBe(`not restorable: h: ${LIVE}`);
		// A batch whose body throws discards the replace it asked for.
		expect(
			refusal(() =>
				g.batch(() => {
					g.replace(h, [], () => {});
					throw new Error("the batch is dropped");
				}),
			),
		).toBe("the batch is dropped");
		expect(refusal(() => g.checkpoint())).toBe(`not restorable: h: ${LIVE}`);
	});

	it("replaces that wait for a batch take the reason away when they take effect (graphrefly-ts:D218 (2))", () => {
		const g = graph();
		const h = g.initNode(fromHttp("https://example.test"), [], { name: "h" });
		const own = g.definition(h).fn;
		if (own === null) throw new Error("no function");
		g.batch(() => {
			g.replace(h, [], () => {});
			g.replace(h, [], own);
		});
		expect(refusal(() => g.checkpoint())).toBe(
			"not restorable: h: local-only, built or replaced without a recipe",
		);
	});
});
