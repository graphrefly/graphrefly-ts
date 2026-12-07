import type { Ctx, NodeFn } from "../ctx/types.js";
import type { Graph } from "../graph/graph.js";
import { moduleName } from "../graph/module-naming.js";
import type { GraphRecipeFactory } from "../graph/restore.js";
import {
	restoredAll,
	restoredModuleHandle,
	restoredNode,
	restoredWithRecipe,
} from "../graph/restored-modules.js";
import type { Node } from "../node/node.js";

/** A value proposed for a correlated admission handoff (graphrefly-ts:D147). */
export interface AdmissionHandoffCandidate<T> {
	readonly kind: "admission-handoff-candidate";
	readonly candidateId: string;
	readonly candidateFingerprint: string;
	readonly value: T;
}

/** The one terminal admission decision for a candidate (graphrefly-ts:D147). */
export interface AdmissionHandoffDecision<R = unknown> {
	readonly kind: "admission-handoff-decision";
	readonly decisionId: string;
	readonly decisionFingerprint: string;
	readonly candidateId: string;
	readonly candidateFingerprint: string;
	readonly state: "admitted" | "rejected";
	readonly reason?: R;
}

/** A candidate released through the quiet accepted port. */
export interface AdmissionHandoffAccepted<T, R = unknown> {
	readonly kind: "admission-handoff-accepted";
	readonly candidateId: string;
	readonly candidateFingerprint: string;
	readonly decisionId: string;
	readonly decisionFingerprint: string;
	readonly value: T;
	readonly reason?: R;
}

/** A candidate and its correlated rejection. */
export interface AdmissionHandoffRejected<T, R = unknown> {
	readonly kind: "admission-handoff-rejected";
	readonly candidateId: string;
	readonly candidateFingerprint: string;
	readonly decisionId: string;
	readonly decisionFingerprint: string;
	readonly value: T;
	readonly reason?: R;
}

export type AdmissionHandoffIssueCode =
	| "malformed-candidate"
	| "malformed-decision"
	| "candidate-identity-conflict"
	| "decision-identity-conflict"
	| "candidate-fingerprint-mismatch"
	| "terminal-decision-conflict"
	| "pending-capacity-exceeded";

export interface AdmissionHandoffIssue {
	readonly kind: "admission-handoff-issue";
	readonly issueId: string;
	readonly code: AdmissionHandoffIssueCode;
	readonly message: string;
	readonly candidateId?: string;
	readonly decisionId?: string;
}

export type AdmissionHandoffStatusState =
	| "candidate-pending"
	| "decision-pending"
	| "accepted"
	| "rejected"
	| "replayed"
	| "issue";

export interface AdmissionHandoffStatus {
	readonly kind: "admission-handoff-status";
	readonly statusId: string;
	readonly state: AdmissionHandoffStatusState;
	readonly candidateId?: string;
	readonly decisionId?: string;
	readonly issueCode?: AdmissionHandoffIssueCode;
}

/** Bounded, material-free correlation progress. */
export interface AdmissionHandoffCursor {
	readonly kind: "admission-handoff-cursor";
	readonly sequence: number;
	readonly pendingCandidates: number;
	readonly pendingDecisions: number;
	readonly recentTerminals: number;
	readonly recentDecisions: number;
}

export interface AdmissionHandoffOptions<T, R = unknown> {
	readonly name?: string;
	readonly candidates: Node<AdmissionHandoffCandidate<T>>;
	readonly decisions: Node<AdmissionHandoffDecision<R>>;
	/** Maximum unmatched candidates plus decisions retained at once. */
	readonly maxPending: number;
	/** Maximum recent terminal candidates and decision identities retained for replay checks. */
	readonly maxRecent: number;
}

export interface AdmissionHandoffBundle<T, R = unknown> {
	readonly candidates: Node<AdmissionHandoffCandidate<T>>;
	readonly decisions: Node<AdmissionHandoffDecision<R>>;
	readonly accepted: Node<AdmissionHandoffAccepted<T, R>>;
	readonly rejected: Node<AdmissionHandoffRejected<T, R>>;
	readonly status: Node<AdmissionHandoffStatus>;
	readonly issues: Node<AdmissionHandoffIssue>;
	readonly cursor: Node<AdmissionHandoffCursor>;
	/** Release the graph-owned controller keepalive. Idempotent; the bundle is final after release. */
	release(): void;
}

type Terminal<T, R> =
	| {
			readonly candidateId: string;
			readonly state: "accepted";
			readonly value: AdmissionHandoffAccepted<T, R>;
	  }
	| {
			readonly candidateId: string;
			readonly state: "rejected";
			readonly value: AdmissionHandoffRejected<T, R>;
	  };

interface RecentDecision {
	readonly decisionId: string;
	readonly decisionFingerprint: string;
	readonly candidateId: string;
}

/**
 * The correlation's working copy, its private state (graphrefly-ts:CHECKPOINT-COVERAGE-TS): strict
 * JSON so a checkpoint captures it while the bundle runs. Each list is in insertion order, oldest
 * first; the lookup indexes are derived from the lists and never saved.
 */
interface AdmissionHandoffRuntimeState<T, R> {
	pendingCandidates: AdmissionHandoffCandidate<T>[];
	/** Pending decisions, one per candidate; looked up by candidate and by decision identity. */
	pendingDecisions: AdmissionHandoffDecision<R>[];
	terminals: Terminal<T, R>[];
	recentDecisions: RecentDecision[];
	sequence: number;
	issueSequence: number;
	statusSequence: number;
}

/** The accepted boundary's working copy: the fresh-admission keys it has sent, oldest first. */
interface AdmissionHandoffAcceptedState {
	order: string[];
}

type AdmissionHandoffRuntimeFact<T, R> =
	| { readonly kind: "accepted"; readonly value: AdmissionHandoffAccepted<T, R> }
	| { readonly kind: "rejected"; readonly value: AdmissionHandoffRejected<T, R> }
	| { readonly kind: "status"; readonly value: AdmissionHandoffStatus }
	| { readonly kind: "issue"; readonly value: AdmissionHandoffIssue }
	| { readonly kind: "cursor"; readonly value: AdmissionHandoffCursor };

type DownCtx<T, R> = Pick<Ctx, "down"> & {
	down(msgs: readonly (readonly ["DATA", AdmissionHandoffRuntimeFact<T, R>])[]): void;
};

/**
 * Build a bounded admission-gated hub-to-hub handoff.
 *
 * The accepted port is a quiet causal boundary: rejected, unmatched and replayed inputs do
 * not preflight downstream work. A first correlated admission is released as one fresh ordinary
 * PENDING-to-DATA wave. The factory owns every internal lifecycle flag; callers cannot override them.
 *
 * @param graph - Graph that owns the visible correlation and release topology.
 * @param opts - Candidate/decision inputs and explicit memory bounds.
 * @returns The accepted/rejected/status/issue/cursor ports and the accepted-port release handle.
 * @category patterns
 * @example
 * ```ts
 * import { admissionHandoff } from "@graphrefly/ts/patterns";
 *
 * const handoff = admissionHandoff(graph, {
 *   candidates,
 *   decisions,
 *   maxPending: 128,
 *   maxRecent: 256,
 * });
 * ```
 */
export function admissionHandoff<T, R = unknown>(
	graph: Graph,
	opts: AdmissionHandoffOptions<T, R>,
): AdmissionHandoffBundle<T, R> {
	assertPositiveBound(opts.maxPending, "maxPending");
	assertPositiveBound(opts.maxRecent, "maxRecent");
	const name = moduleName(graph, opts.name, "admissionHandoff");
	const correlationConfig: AdmissionHandoffCorrelationConfig = {
		name,
		maxPending: opts.maxPending,
		maxRecent: opts.maxRecent,
	};
	const runtime = graph.node<AdmissionHandoffRuntimeFact<T, R>>(
		[opts.candidates, opts.decisions],
		correlationFn(correlationConfig),
		{
			name: `${name}/correlation`,
			factory: "admissionHandoffCorrelation",
			complete: "manual",
			error: "manual",
			meta: {
				pattern: "admission-handoff",
				role: "correlation-authority",
				maxPending: opts.maxPending,
				maxRecent: opts.maxRecent,
			},
			recipe: { ref: ADMISSION_HANDOFF_CORRELATION_REF, config: { ...correlationConfig } },
		},
	);

	const admitted = projectRuntimeFact<TOutOf<T, R, "accepted">, T, R>(
		graph,
		runtime,
		`${name}/admitted`,
		"admissionHandoffAdmitted",
		"accepted",
	);
	// The quiet causal boundary (graphrefly-ts:D147, D172): one quiet node deduplicates admitted
	// items by candidate and decision fingerprint and sends only fresh ones. A quiet node marks
	// nothing below it pending, and what it sends in a run goes out after the current wave as a
	// wave of its own (R-wave), so rejected, unmatched and duplicate paths start no downstream wave.
	const accepted = graph.node<AdmissionHandoffAccepted<T, R>>(
		[admitted],
		acceptedFn(opts.maxRecent),
		{
			name: `${name}/accepted`,
			factory: "admissionHandoffAccepted",
			quiet: true,
			complete: "manual",
			error: "manual",
			meta: { pattern: "admission-handoff", role: "quiet-causal-boundary" },
			recipe: { ref: ADMISSION_HANDOFF_ACCEPTED_REF, config: { maxRecent: opts.maxRecent } },
		},
	);
	return heldAdmissionHandoff(graph, {
		candidates: opts.candidates,
		decisions: opts.decisions,
		accepted,
		rejected: projectRuntimeFact<TOutOf<T, R, "rejected">, T, R>(
			graph,
			runtime,
			`${name}/rejected`,
			"admissionHandoffRejected",
			"rejected",
		),
		status: projectRuntimeFact<TOutOf<T, R, "status">, T, R>(
			graph,
			runtime,
			`${name}/status`,
			"admissionHandoffStatus",
			"status",
		),
		issues: projectRuntimeFact<TOutOf<T, R, "issue">, T, R>(
			graph,
			runtime,
			`${name}/issues`,
			"admissionHandoffIssues",
			"issue",
		),
		cursor: projectRuntimeFact<TOutOf<T, R, "cursor">, T, R>(
			graph,
			runtime,
			`${name}/cursor`,
			"admissionHandoffCursor",
			"cursor",
		),
	});
}

/** Take the handoff's hold, its accepted node, and give its handle. */
function heldAdmissionHandoff<T, R>(
	graph: Graph,
	ports: Omit<AdmissionHandoffBundle<T, R>, "release">,
	onReleased: () => void = () => {},
): AdmissionHandoffBundle<T, R> {
	let releaseKeepalive: (() => void) | undefined = graph.retain(ports.accepted);
	return {
		...ports,
		release(): void {
			if (releaseKeepalive === undefined) return;
			releaseKeepalive();
			releaseKeepalive = undefined;
			onReleased();
		},
	};
}

/**
 * The restored admission handoff named `name` in a graph restoreGraph built
 * (graphrefly-ts:D215). The first call takes the hold `admissionHandoff` takes, its accepted
 * node, and gives its handle, whose `candidates` and `decisions` are the restored correlation's
 * inputs; a later call gives the same handle; a call after its `release()` is refused.
 *
 * @param graph - A graph restoreGraph returned.
 * @param name - The handoff's name.
 * @returns The handoff's handle.
 * @category patterns
 * @example
 * ```ts
 * import { defaultRestoreRegistry, restoreGraph } from "@graphrefly/ts/graph";
 * import { admissionHandoffOf, admissionHandoffRestoreRegistry } from "@graphrefly/ts/patterns";
 *
 * const restored = restoreGraph(checkpoint, {
 *   registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry },
 * });
 * const handoff = admissionHandoffOf(restored, "handoff");
 * handoff.accepted.subscribe(render);
 * ```
 */
export function admissionHandoffOf<T, R = unknown>(
	graph: Graph,
	name: string,
): AdmissionHandoffBundle<T, R> {
	return restoredModuleHandle(
		{
			entry: "admissionHandoffOf",
			module: "admissionHandoff",
			graph,
			name,
			found: (ids) =>
				restoredWithRecipe(graph, ids, `${name}/correlation`, ADMISSION_HANDOFF_CORRELATION_REF) &&
				restoredWithRecipe(graph, ids, `${name}/accepted`, ADMISSION_HANDOFF_ACCEPTED_REF) &&
				restoredAll(graph, ids, name, ["rejected", "status", "issues", "cursor"]),
		},
		(released) => {
			const correlation = restoredNode<Node<unknown>>(graph, `${name}/correlation`);
			const port = <N>(suffix: string) => restoredNode<N>(graph, `${name}/${suffix}`);
			return heldAdmissionHandoff<T, R>(
				graph,
				{
					candidates: correlation.deps[0] as AdmissionHandoffBundle<T, R>["candidates"],
					decisions: correlation.deps[1] as AdmissionHandoffBundle<T, R>["decisions"],
					accepted: port("accepted"),
					rejected: port("rejected"),
					status: port("status"),
					issues: port("issues"),
					cursor: port("cursor"),
				},
				released,
			);
		},
	);
}

function admissionHandoffState<T, R>(): AdmissionHandoffRuntimeState<T, R> {
	return {
		pendingCandidates: [],
		pendingDecisions: [],
		terminals: [],
		recentDecisions: [],
		sequence: 0,
		issueSequence: 0,
		statusSequence: 0,
	};
}

// Lookup indexes derived from the working copy's lists (never saved): keyed by the list itself, so
// a restored working copy, a new object, builds its own on first use.
const byCandidate = new WeakMap<object, Map<string, { readonly candidateId: string }>>();
const byDecision = new WeakMap<object, Map<string, { readonly decisionId: string }>>();

function candidateIndex<V extends { readonly candidateId: string }>(list: V[]): Map<string, V> {
	let index = byCandidate.get(list) as Map<string, V> | undefined;
	if (index === undefined) {
		index = new Map(list.map((entry) => [entry.candidateId, entry]));
		byCandidate.set(list, index);
	}
	return index;
}

function decisionIndex<V extends { readonly decisionId: string }>(list: V[]): Map<string, V> {
	let index = byDecision.get(list) as Map<string, V> | undefined;
	if (index === undefined) {
		index = new Map(list.map((entry) => [entry.decisionId, entry]));
		byDecision.set(list, index);
	}
	return index;
}

function removeFrom<V>(list: V[], entry: V): void {
	const at = list.indexOf(entry);
	if (at >= 0) list.splice(at, 1);
}

function pendingCandidate<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	candidateId: string,
): AdmissionHandoffCandidate<T> | undefined {
	return candidateIndex(state.pendingCandidates).get(candidateId);
}

function removePendingCandidate<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	candidateId: string,
): void {
	const index = candidateIndex(state.pendingCandidates);
	const entry = index.get(candidateId);
	if (entry === undefined) return;
	index.delete(candidateId);
	removeFrom(state.pendingCandidates, entry);
}

function pendingDecisionFor<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	candidateId: string,
): AdmissionHandoffDecision<R> | undefined {
	return candidateIndex(state.pendingDecisions).get(candidateId);
}

function pendingDecisionById<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	decisionId: string,
): AdmissionHandoffDecision<R> | undefined {
	return decisionIndex(state.pendingDecisions).get(decisionId);
}

function addPendingDecision<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	decision: AdmissionHandoffDecision<R>,
): void {
	candidateIndex(state.pendingDecisions).set(decision.candidateId, decision);
	decisionIndex(state.pendingDecisions).set(decision.decisionId, decision);
	state.pendingDecisions.push(decision);
}

function removePendingDecision<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	decision: AdmissionHandoffDecision<R>,
): void {
	const byCandidateId = candidateIndex(state.pendingDecisions);
	if (byCandidateId.get(decision.candidateId) !== decision) return;
	byCandidateId.delete(decision.candidateId);
	decisionIndex(state.pendingDecisions).delete(decision.decisionId);
	removeFrom(state.pendingDecisions, decision);
}

/** The correlation runtime's function, built the same way by the bundle and by a restore. */
function correlationFn(config: AdmissionHandoffCorrelationConfig): NodeFn {
	const { name, maxPending, maxRecent } = config;
	return (ctx) => {
		const state =
			ctx.state.get<AdmissionHandoffRuntimeState<unknown, unknown>>() ??
			admissionHandoffState<unknown, unknown>();
		const down = ctx as DownCtx<unknown, unknown>;
		let observed = false;
		for (const raw of ctx.deps[0].waves.flat()) {
			observed = true;
			ingestCandidate(down, state, raw, name, maxPending, maxRecent);
		}
		for (const raw of ctx.deps[1].waves.flat()) {
			observed = true;
			ingestDecision(down, state, raw, name, maxPending, maxRecent);
		}
		if (observed) emitCursor(down, state);
		ctx.state.set(state);
	};
}

// The quiet causal boundary (graphrefly-ts:D147, D172): one quiet node deduplicates admitted
// items by candidate and decision fingerprint and sends only fresh ones. A quiet node marks
// nothing below it pending, and what it sends in a run goes out after the current wave as a
// wave of its own (R-wave), so rejected, unmatched and duplicate paths start no downstream wave.
function acceptedFn(maxRecent: number): NodeFn {
	const seenOf = new WeakMap<AdmissionHandoffAcceptedState, Set<string>>();
	return (ctx) => {
		const state = ctx.state.get<AdmissionHandoffAcceptedState>() ?? { order: [] };
		let seen = seenOf.get(state);
		if (seen === undefined) {
			seen = new Set(state.order);
			seenOf.set(state, seen);
		}
		const fresh: unknown[] = [];
		for (const raw of ctx.deps[0].waves.flat()) {
			const admittedValue = raw as AdmissionHandoffAccepted<unknown, unknown>;
			const key = JSON.stringify([
				admittedValue.candidateFingerprint,
				admittedValue.decisionFingerprint,
			]);
			if (seen.has(key)) continue;
			seen.add(key);
			state.order.push(key);
			fresh.push(admittedValue);
		}
		while (state.order.length > maxRecent) {
			const expired = state.order.shift();
			if (expired !== undefined) seen.delete(expired);
		}
		ctx.state.set(state);
		ctx.down(fresh.map((value) => ["DATA", value] as const));
	};
}

function ingestCandidate<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	raw: unknown,
	name: string,
	maxPending: number,
	maxRecent: number,
): void {
	if (!isCandidate<T>(raw)) {
		emitIssue(ctx, state, name, "malformed-candidate", "Candidate DATA is malformed.");
		return;
	}
	const candidate = raw;
	const terminal = candidateIndex(state.terminals).get(candidate.candidateId);
	if (terminal !== undefined) {
		if (terminal.value.candidateFingerprint === candidate.candidateFingerprint) {
			emitStatus(ctx, state, name, "replayed", candidate.candidateId);
		} else {
			emitIssue(
				ctx,
				state,
				name,
				"candidate-identity-conflict",
				"Candidate identity was replayed with a different fingerprint.",
				candidate.candidateId,
			);
		}
		return;
	}
	const existing = pendingCandidate(state, candidate.candidateId);
	if (existing !== undefined) {
		if (existing.candidateFingerprint === candidate.candidateFingerprint)
			emitStatus(ctx, state, name, "replayed", candidate.candidateId);
		else
			emitIssue(
				ctx,
				state,
				name,
				"candidate-identity-conflict",
				"Pending candidate identity was reused with a different fingerprint.",
				candidate.candidateId,
			);
		return;
	}
	const decision = pendingDecisionFor(state, candidate.candidateId);
	if (decision !== undefined) {
		removePendingDecision(state, decision);
		if (decision.candidateFingerprint !== candidate.candidateFingerprint) {
			rememberDecision(state, decision, maxRecent);
			emitIssue(
				ctx,
				state,
				name,
				"candidate-fingerprint-mismatch",
				"Decision candidate fingerprint does not match the candidate.",
				candidate.candidateId,
				decision.decisionId,
			);
			storeCandidate(ctx, state, candidate, name, maxPending);
			return;
		}
		settle(ctx, state, candidate, decision, name, maxRecent);
		return;
	}
	storeCandidate(ctx, state, candidate, name, maxPending);
}

function ingestDecision<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	raw: unknown,
	name: string,
	maxPending: number,
	maxRecent: number,
): void {
	if (!isDecision<R>(raw)) {
		emitIssue(ctx, state, name, "malformed-decision", "Decision DATA is malformed.");
		return;
	}
	const decision = raw;
	const terminal = candidateIndex(state.terminals).get(decision.candidateId);
	if (terminal !== undefined) {
		if (
			terminal.value.decisionId === decision.decisionId &&
			terminal.value.decisionFingerprint === decision.decisionFingerprint &&
			terminal.value.candidateFingerprint === decision.candidateFingerprint
		)
			emitStatus(ctx, state, name, "replayed", decision.candidateId, decision.decisionId);
		else
			emitIssue(
				ctx,
				state,
				name,
				"terminal-decision-conflict",
				"Candidate already has a different terminal decision.",
				decision.candidateId,
				decision.decisionId,
			);
		return;
	}
	const recent = decisionIndex(state.recentDecisions).get(decision.decisionId);
	if (recent !== undefined) {
		if (
			recent.decisionFingerprint === decision.decisionFingerprint &&
			recent.candidateId === decision.candidateId
		)
			emitStatus(ctx, state, name, "replayed", decision.candidateId, decision.decisionId);
		else
			emitIssue(
				ctx,
				state,
				name,
				"decision-identity-conflict",
				"Decision identity was reused with different coordinates.",
				decision.candidateId,
				decision.decisionId,
			);
		return;
	}
	const existing = pendingDecisionById(state, decision.decisionId);
	if (existing !== undefined) {
		if (
			existing.decisionFingerprint === decision.decisionFingerprint &&
			existing.candidateId === decision.candidateId
		)
			emitStatus(ctx, state, name, "replayed", decision.candidateId, decision.decisionId);
		else
			emitIssue(
				ctx,
				state,
				name,
				"decision-identity-conflict",
				"Pending decision identity was reused with different coordinates.",
				decision.candidateId,
				decision.decisionId,
			);
		return;
	}
	const existingForCandidate = pendingDecisionFor(state, decision.candidateId);
	if (existingForCandidate !== undefined) {
		emitIssue(
			ctx,
			state,
			name,
			"terminal-decision-conflict",
			"Candidate already has a different pending decision.",
			decision.candidateId,
			decision.decisionId,
		);
		return;
	}
	const candidate = pendingCandidate(state, decision.candidateId);
	if (candidate !== undefined) {
		if (decision.candidateFingerprint !== candidate.candidateFingerprint) {
			rememberDecision(state, decision, maxRecent);
			emitIssue(
				ctx,
				state,
				name,
				"candidate-fingerprint-mismatch",
				"Decision candidate fingerprint does not match the candidate.",
				candidate.candidateId,
				decision.decisionId,
			);
			return;
		}
		removePendingCandidate(state, candidate.candidateId);
		settle(ctx, state, candidate, decision, name, maxRecent);
		return;
	}
	if (pendingSize(state) >= maxPending) {
		emitIssue(
			ctx,
			state,
			name,
			"pending-capacity-exceeded",
			"Admission handoff pending capacity was exhausted; decision failed closed.",
			decision.candidateId,
			decision.decisionId,
		);
		return;
	}
	addPendingDecision(state, decision);
	emitStatus(ctx, state, name, "decision-pending", decision.candidateId, decision.decisionId);
}

function storeCandidate<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	candidate: AdmissionHandoffCandidate<T>,
	name: string,
	maxPending: number,
): void {
	if (pendingSize(state) >= maxPending) {
		emitIssue(
			ctx,
			state,
			name,
			"pending-capacity-exceeded",
			"Admission handoff pending capacity was exhausted; candidate failed closed.",
			candidate.candidateId,
		);
		return;
	}
	candidateIndex(state.pendingCandidates).set(candidate.candidateId, candidate);
	state.pendingCandidates.push(candidate);
	emitStatus(ctx, state, name, "candidate-pending", candidate.candidateId);
}

function settle<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	candidate: AdmissionHandoffCandidate<T>,
	decision: AdmissionHandoffDecision<R>,
	name: string,
	maxRecent: number,
): void {
	removePendingCandidate(state, candidate.candidateId);
	const pending = pendingDecisionFor(state, candidate.candidateId);
	if (pending !== undefined) removePendingDecision(state, pending);
	rememberDecision(state, decision, maxRecent);
	const common = {
		candidateId: candidate.candidateId,
		candidateFingerprint: candidate.candidateFingerprint,
		decisionId: decision.decisionId,
		decisionFingerprint: decision.decisionFingerprint,
		value: candidate.value,
		...(decision.reason === undefined ? {} : { reason: decision.reason }),
	};
	const terminal: Terminal<T, R> =
		decision.state === "admitted"
			? {
					candidateId: candidate.candidateId,
					state: "accepted",
					value: Object.freeze({ kind: "admission-handoff-accepted" as const, ...common }),
				}
			: {
					candidateId: candidate.candidateId,
					state: "rejected",
					value: Object.freeze({ kind: "admission-handoff-rejected" as const, ...common }),
				};
	const terminals = candidateIndex(state.terminals);
	terminals.set(candidate.candidateId, terminal);
	state.terminals.push(terminal);
	while (state.terminals.length > maxRecent) {
		const expired = state.terminals.shift();
		if (expired === undefined) break;
		terminals.delete(expired.candidateId);
	}
	ctx.down([["DATA", { kind: terminal.state, value: terminal.value }]]);
	emitStatus(ctx, state, name, terminal.state, candidate.candidateId, decision.decisionId);
}

function rememberDecision<T, R>(
	state: AdmissionHandoffRuntimeState<T, R>,
	decision: AdmissionHandoffDecision<R>,
	maxRecent: number,
): void {
	const recent = decisionIndex(state.recentDecisions);
	if (recent.has(decision.decisionId)) return;
	const entry: RecentDecision = {
		decisionId: decision.decisionId,
		decisionFingerprint: decision.decisionFingerprint,
		candidateId: decision.candidateId,
	};
	recent.set(entry.decisionId, entry);
	state.recentDecisions.push(entry);
	while (state.recentDecisions.length > maxRecent) {
		const expired = state.recentDecisions.shift();
		if (expired === undefined) break;
		recent.delete(expired.decisionId);
	}
}

function emitStatus<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	name: string,
	statusState: AdmissionHandoffStatusState,
	candidateId?: string,
	decisionId?: string,
	issueCode?: AdmissionHandoffIssueCode,
): void {
	state.sequence += 1;
	state.statusSequence += 1;
	ctx.down([
		[
			"DATA",
			{
				kind: "status",
				value: Object.freeze({
					kind: "admission-handoff-status" as const,
					statusId: `${name}/status/${state.statusSequence}`,
					state: statusState,
					...(candidateId === undefined ? {} : { candidateId }),
					...(decisionId === undefined ? {} : { decisionId }),
					...(issueCode === undefined ? {} : { issueCode }),
				}),
			},
		],
	]);
}

function emitIssue<T, R>(
	ctx: DownCtx<T, R>,
	state: AdmissionHandoffRuntimeState<T, R>,
	name: string,
	code: AdmissionHandoffIssueCode,
	message: string,
	candidateId?: string,
	decisionId?: string,
): void {
	state.sequence += 1;
	state.issueSequence += 1;
	ctx.down([
		[
			"DATA",
			{
				kind: "issue",
				value: Object.freeze({
					kind: "admission-handoff-issue" as const,
					issueId: `${name}/issue/${state.issueSequence}`,
					code,
					message,
					...(candidateId === undefined ? {} : { candidateId }),
					...(decisionId === undefined ? {} : { decisionId }),
				}),
			},
		],
	]);
	emitStatus(ctx, state, name, "issue", candidateId, decisionId, code);
}

function emitCursor<T, R>(ctx: DownCtx<T, R>, state: AdmissionHandoffRuntimeState<T, R>): void {
	ctx.down([
		[
			"DATA",
			{
				kind: "cursor",
				value: Object.freeze({
					kind: "admission-handoff-cursor" as const,
					sequence: state.sequence,
					pendingCandidates: state.pendingCandidates.length,
					pendingDecisions: state.pendingDecisions.length,
					recentTerminals: state.terminals.length,
					recentDecisions: state.recentDecisions.length,
				}),
			},
		],
	]);
}

type FactKind = AdmissionHandoffRuntimeFact<unknown, unknown>["kind"];
type TOutOf<T, R, K extends FactKind> = Extract<
	AdmissionHandoffRuntimeFact<T, R>,
	{ readonly kind: K }
>["value"];

/** A fact projection's function: the runtime facts of one kind, their values. */
function factFn(kind: FactKind): NodeFn {
	return (ctx) => {
		const values: unknown[] = [];
		for (const raw of ctx.deps[0].waves.flat()) {
			const fact = raw as AdmissionHandoffRuntimeFact<unknown, unknown>;
			if (fact.kind === kind) values.push(fact.value);
		}
		ctx.down(values.map((v) => ["DATA", v] as const));
	};
}

function projectRuntimeFact<TOut, T, R>(
	graph: Graph,
	runtime: Node<AdmissionHandoffRuntimeFact<T, R>>,
	name: string,
	factory: string,
	kind: FactKind,
): Node<TOut> {
	return graph.node<TOut>([runtime], factFn(kind), {
		name,
		factory,
		complete: "manual",
		error: "manual",
		recipe: { ref: ADMISSION_HANDOFF_FACT_REF, config: { kind } },
	});
}

function pendingSize<T, R>(state: AdmissionHandoffRuntimeState<T, R>): number {
	return state.pendingCandidates.length + state.pendingDecisions.length;
}

function isCandidate<T>(raw: unknown): raw is AdmissionHandoffCandidate<T> {
	if (typeof raw !== "object" || raw === null) return false;
	const value = raw as Partial<AdmissionHandoffCandidate<T>>;
	return (
		value.kind === "admission-handoff-candidate" &&
		isIdentity(value.candidateId) &&
		isIdentity(value.candidateFingerprint) &&
		Object.hasOwn(raw, "value")
	);
}

function isDecision<R>(raw: unknown): raw is AdmissionHandoffDecision<R> {
	if (typeof raw !== "object" || raw === null) return false;
	const value = raw as Partial<AdmissionHandoffDecision<R>>;
	return (
		value.kind === "admission-handoff-decision" &&
		isIdentity(value.decisionId) &&
		isIdentity(value.decisionFingerprint) &&
		isIdentity(value.candidateId) &&
		isIdentity(value.candidateFingerprint) &&
		(value.state === "admitted" || value.state === "rejected")
	);
}

function isIdentity(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function assertPositiveBound(value: number, label: string): void {
	if (!Number.isSafeInteger(value) || value < 1)
		throw new RangeError(`admissionHandoff: ${label} must be a positive safe integer`);
}

const ADMISSION_HANDOFF_CORRELATION_REF = "admissionHandoff.correlation";
const ADMISSION_HANDOFF_ACCEPTED_REF = "admissionHandoff.accepted";
const ADMISSION_HANDOFF_FACT_REF = "admissionHandoff.fact";
const FACT_KINDS: readonly FactKind[] = ["accepted", "rejected", "status", "issue", "cursor"];

/** The correlation runtime's recipe config: the bundle's name, for its fact ids, and its bounds. */
interface AdmissionHandoffCorrelationConfig {
	readonly name: string;
	readonly maxPending: number;
	readonly maxRecent: number;
}

function recipeObject(config: unknown, ref: string): Record<string, unknown> {
	if (config === null || typeof config !== "object" || Array.isArray(config))
		throw new Error(`restoreGraph: '${ref}' recipe requires an object config`);
	return config as Record<string, unknown>;
}

function recipeBound(value: unknown, ref: string, key: string): number {
	if (!Number.isSafeInteger(value) || (value as number) < 1)
		throw new Error(`restoreGraph: '${ref}' config.${key} must be a positive safe integer`);
	return value as number;
}

/**
 * Restore entries for the admission handoff's nodes (R-checkpoint, graphrefly-ts:D214): add them to
 * the registry given to restoreGraph. The correlation and the accepted boundary keep their working
 * copy in their private state, so a restore continues their pending items, terminals, replay checks
 * and sequences. A checkpoint holds no retain: after a restore the host takes the bundle's hold on
 * its accepted node again.
 * @category patterns
 * @example
 * ```ts
 * import { defaultRestoreRegistry, restoreGraph } from "@graphrefly/ts/graph";
 * import { admissionHandoffRestoreRegistry } from "@graphrefly/ts/patterns";
 *
 * const g = restoreGraph(checkpoint, {
 *   registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry },
 * });
 * ```
 */
export const admissionHandoffRestoreRegistry: Readonly<Record<string, GraphRecipeFactory<any>>> = {
	[ADMISSION_HANDOFF_CORRELATION_REF]: {
		ref: ADMISSION_HANDOFF_CORRELATION_REF,
		validateConfig(config): AdmissionHandoffCorrelationConfig {
			const c = recipeObject(config, ADMISSION_HANDOFF_CORRELATION_REF);
			if (typeof c.name !== "string" || c.name.length === 0)
				throw new Error(
					`restoreGraph: '${ADMISSION_HANDOFF_CORRELATION_REF}' config.name must be a non-empty string`,
				);
			return {
				name: c.name,
				maxPending: recipeBound(c.maxPending, ADMISSION_HANDOFF_CORRELATION_REF, "maxPending"),
				maxRecent: recipeBound(c.maxRecent, ADMISSION_HANDOFF_CORRELATION_REF, "maxRecent"),
			};
		},
		build(config: AdmissionHandoffCorrelationConfig) {
			return { fn: correlationFn(config) };
		},
	} satisfies GraphRecipeFactory<AdmissionHandoffCorrelationConfig>,
	[ADMISSION_HANDOFF_ACCEPTED_REF]: {
		ref: ADMISSION_HANDOFF_ACCEPTED_REF,
		validateConfig(config): { readonly maxRecent: number } {
			const c = recipeObject(config, ADMISSION_HANDOFF_ACCEPTED_REF);
			return { maxRecent: recipeBound(c.maxRecent, ADMISSION_HANDOFF_ACCEPTED_REF, "maxRecent") };
		},
		build(config: { readonly maxRecent: number }) {
			return { fn: acceptedFn(config.maxRecent) };
		},
	} satisfies GraphRecipeFactory<{ readonly maxRecent: number }>,
	[ADMISSION_HANDOFF_FACT_REF]: {
		ref: ADMISSION_HANDOFF_FACT_REF,
		validateConfig(config): { readonly kind: FactKind } {
			const kind = recipeObject(config, ADMISSION_HANDOFF_FACT_REF).kind;
			if (!FACT_KINDS.includes(kind as FactKind))
				throw new Error(
					`restoreGraph: '${ADMISSION_HANDOFF_FACT_REF}' config.kind must be one of ${FACT_KINDS.join(", ")}`,
				);
			return { kind: kind as FactKind };
		},
		build(config: { readonly kind: FactKind }) {
			return { fn: factFn(config.kind) };
		},
	} satisfies GraphRecipeFactory<{ readonly kind: FactKind }>,
};
