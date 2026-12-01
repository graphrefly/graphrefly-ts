import { ModuleCloseState, moduleWrite, syncModuleClose } from "../graph/module-closing.js";
import { moduleName } from "../graph/module-naming.js";
import * as topologyModule from "../graph/topology.js";
import { assertLocalName } from "../node/naming.js";
/**
 * Graph-visible wire bridge envelope helpers (D134).
 *
 * This first slice is transport-free: commands become outbound envelope facts,
 * remote receipts enter only through the inbound fact node, and retry/ack timeout
 * state is surfaced through graph-visible attempts/status/errors nodes.
 */

import type { Ctx } from "../ctx/types.js";
import type { Graph } from "../graph/graph.js";
import {
	nextRetryDelayMs,
	type RetryPolicy,
	retryPolicy,
	shouldRetry,
} from "../graph/resilience.js";
import { canonicalTupleKey } from "../identity.js";
import type { Node, StateNode } from "../node/node.js";
import { errorPayload } from "../protocol/messages.js";
import type {
	CanonicalWireBridgeDataBody,
	CanonicalWireBridgeEnvelope,
	CanonicalWireBridgeMetadata,
	CanonicalWireBridgePayload,
} from "./bridge-protobuf.js";
import {
	CanonicalProtobufError,
	decodeCanonicalWireBridgeEnvelope,
	encodeCanonicalWireBridgeEnvelope,
} from "./bridge-protobuf.js";
import type {
	BridgeState,
	RemoteCallRequest,
	RemoteCallResponse,
	RemoteResponderBundle,
	RemoteResponderHandler,
	RemoteResponderHandlerDefinition,
	RemoteResponderOptions,
	WireBridgeAckDriverBundle,
	WireBridgeAckDriverIssue,
	WireBridgeAckDriverOptions,
	WireBridgeAckDriverStatus,
	WireBridgeBundle,
	WireBridgeCommand,
	WireBridgeEnvelope,
	WireBridgeEnvelopeType,
	WireBridgeEvent,
	WireBridgeIndexedEvent,
	WireBridgeInvalidIngress,
	WireBridgeMetadata,
	WireBridgeOptions,
	WireBridgePayload,
	WireBridgeProtobufBundle,
	WireBridgeProtobufData,
	WireBridgeProtobufIssue,
	WireBridgeProtobufOptions,
	WireBridgeProtobufStatus,
} from "./bridge-types.js";

export type {
	CanonicalProtobufErrorCategory,
	CanonicalWireBridgeDataBody,
	CanonicalWireBridgeEnvelope,
	CanonicalWireBridgeMetadata,
	CanonicalWireBridgePayload,
} from "./bridge-protobuf.js";
export {
	CanonicalProtobufError,
	decodeCanonicalWireBridgeEnvelope,
	decodeCanonicalWireEdgeCause,
	encodeCanonicalWireBridgeEnvelope,
	encodeCanonicalWireEdgeCause,
} from "./bridge-protobuf.js";
export { remoteCall } from "./bridge-remote-call.js";
export type {
	RemoteCallBundle,
	RemoteCallError,
	RemoteCallOptions,
	RemoteCallRequest,
	RemoteCallResponse,
	RemoteCallResult,
	RemoteCallStatus,
	RemoteCallStatusState,
	RemoteCallTimeout,
	RemoteResponderBundle,
	RemoteResponderEvent,
	RemoteResponderHandler,
	RemoteResponderHandlerDefinition,
	RemoteResponderOptions,
	RemoteResponderStatus,
	RemoteResponderStatusState,
	WireBridgeAck,
	WireBridgeAckDriverBundle,
	WireBridgeAckDriverIssue,
	WireBridgeAckDriverOptions,
	WireBridgeAckDriverStatus,
	WireBridgeAttempt,
	WireBridgeBundle,
	WireBridgeCommand,
	WireBridgeEnvelope,
	WireBridgeEnvelopeType,
	WireBridgeEvent,
	WireBridgeIndexedEvent,
	WireBridgeMetadata,
	WireBridgeNack,
	WireBridgeOptions,
	WireBridgePayload,
	WireBridgeProtobufBundle,
	WireBridgeProtobufData,
	WireBridgeProtobufIssue,
	WireBridgeProtobufOptions,
	WireBridgeProtobufStatus,
	WireBridgeStatus,
} from "./bridge-types.js";

import {
	guardedInboundNode,
	invalidIngress,
	isInvalidIngress,
	projectAcks,
	projectAttempts,
	projectCursor,
	projectErrors,
	projectNacks,
	projectOutbound,
	projectStatus,
} from "./bridge-projections.js";
import {
	normalizeRemoteHandlers,
	remoteResponderErrorsNode,
	remoteResponderEventsNode,
	remoteResponderRequestsNode,
	remoteResponderResponseCommandsNode,
	remoteResponderStatusNode,
} from "./bridge-remote-responder.js";
import {
	bridgePayloadError,
	envelopeTypes,
	isSafeNonNegativeInteger,
	isSafePositiveInteger,
	normalizeWireBridgePayload,
	shouldTrackAck,
	validateCommand,
	validateInboundEnvelope,
	validatePayloadForType,
} from "./bridge-validation.js";
import type { WireEdgeCause } from "./bridge-wire-edge-group.js";

/**
 * R-bridge's envelope lanes (graphrefly:D803): a lane feeds the bridge by writing what its source
 * sends into the bridge's state input, as host writes; nothing rewires the bridge. Each DATA value
 * the source sends, its snapshot's included, is one write, run in request order. The write is the
 * bridge's own (graphrefly-ts:D195): it is dropped once the bridge's close has begun (a delivery
 * already queued in a batch or a wave can reach the sink after its unsubscribe), once its group is
 * released, or when a holder ended the target, rather than throwing into the source's wave.
 */
function feedState<T>(
	source: Node<T>,
	target: StateNode<T>,
	closing: ModuleCloseState,
	owner: { readonly released: boolean },
): () => void {
	const write = moduleWrite(owner);
	return source.subscribe((msgs) => {
		if (closing.closing) return;
		for (const m of msgs) if (m[0] === "DATA") write(target, m[1] as NoInfer<T>);
	});
}

const bridgeInboundTargets = new WeakMap<
	WireBridgeBundle<unknown, unknown>,
	StateNode<WireBridgeEnvelope<unknown> | WireBridgeInvalidIngress>
>();

/** Stable D134 idempotency key helper scoped to one bridge session and sequence.
 * @param sessionId - Stable identifier used by the emitted record.
 * @param seq - seq value used by the helper.
 * @returns The stable key or reference string.
 * @category adapters
 * @example
 * ```ts
 * import { wireBridgeIdempotencyKey } from "@graphrefly/ts/adapters";
 * ```
 */
export function wireBridgeIdempotencyKey(sessionId: string, seq: number): string {
	return canonicalTupleKey([sessionId, String(seq)]);
}

/** Create a D134 wire bridge envelope with ordered metadata.
 * @param input - Input value to project or validate.
 * @returns A `WireBridgeEnvelope<TData>` value.
 * @category adapters
 * @example
 * ```ts
 * import { wireBridgeEnvelope } from "@graphrefly/ts/adapters";
 * ```
 */
export function wireBridgeEnvelope<TData = unknown>(input: {
	readonly sessionId: string;
	readonly type: WireBridgeEnvelopeType;
	readonly seq: number;
	readonly cursor?: number;
	readonly payload?: WireBridgePayload<TData>;
	readonly idempotencyKey?: string;
	readonly attempt?: number;
	readonly maxAttempts?: number;
	readonly timestampMs?: number;
	readonly ackForSeq?: number;
	readonly requestId?: string;
}): WireBridgeEnvelope<TData> {
	if (typeof input.sessionId !== "string" || input.sessionId.length === 0) {
		throw new RangeError("wireBridgeEnvelope: sessionId must be a non-empty string");
	}
	if (!envelopeTypes.has(input.type)) {
		throw new RangeError("wireBridgeEnvelope: type is not recognized");
	}
	if (!isSafePositiveInteger(input.seq)) {
		throw new RangeError("wireBridgeEnvelope: seq must be a positive integer");
	}
	const cursor = input.cursor ?? 0;
	if (!isSafeNonNegativeInteger(cursor)) {
		throw new RangeError("wireBridgeEnvelope: cursor must be a non-negative integer");
	}
	const attempt = input.attempt ?? 1;
	if (!isSafePositiveInteger(attempt)) {
		throw new RangeError("wireBridgeEnvelope: attempt must be a positive integer");
	}
	const maxAttempts = input.maxAttempts ?? attempt;
	if (!isSafePositiveInteger(maxAttempts) || maxAttempts < attempt) {
		throw new RangeError("wireBridgeEnvelope: maxAttempts must be >= attempt");
	}
	if (input.ackForSeq !== undefined && !isSafePositiveInteger(input.ackForSeq)) {
		throw new RangeError("wireBridgeEnvelope: ackForSeq must be a positive integer");
	}
	if ((input.type === "ack" || input.type === "nack") && input.ackForSeq === undefined) {
		throw new RangeError(`wireBridgeEnvelope: ${input.type} envelope requires ackForSeq`);
	}
	if (input.idempotencyKey !== undefined && input.idempotencyKey.length === 0) {
		throw new RangeError("wireBridgeEnvelope: idempotencyKey must be a non-empty string");
	}
	const payloadError = validatePayloadForType(input.type, input.payload, "wireBridgeEnvelope");
	if (payloadError !== undefined) {
		throw new RangeError(payloadError);
	}
	const payload = normalizeWireBridgePayload(
		input.payload,
		`wireBridgeEnvelope ${input.type} envelope`,
	) as WireBridgePayload<TData> | undefined;
	return {
		sessionId: input.sessionId,
		type: input.type,
		...(payload === undefined ? {} : { payload }),
		metadata: definedFields({
			seq: input.seq,
			cursor,
			idempotencyKey: input.idempotencyKey ?? wireBridgeIdempotencyKey(input.sessionId, input.seq),
			attempt,
			maxAttempts,
			timestampMs: input.timestampMs,
			ackForSeq: input.ackForSeq,
			requestId: input.requestId,
		}),
	};
}

/**
 * Creates a wire bridge.
 *
 * @param graph - Graph that owns the created nodes or projector.
 * @param opts - Options that configure the helper.
 * @returns The wire bridge result.
 * @category adapters
 * @example
 * ```ts
 * import { wireBridge } from "@graphrefly/ts/adapters";
 * ```
 */
export function wireBridge<TOutbound = unknown, TInbound = unknown>(
	graph: Graph,
	opts: WireBridgeOptions,
): WireBridgeBundle<TOutbound, TInbound> {
	const name = moduleName(graph, opts.name, "wireBridge");
	const policy = opts.retry ?? retryPolicy();
	const command = graph.node<WireBridgeCommand<TOutbound>>([], null, {
		name: `${name}/command`,
		factory: "wireBridgeCommand",
	});
	const inboundCore = graph.node<WireBridgeEnvelope<TInbound> | WireBridgeInvalidIngress>(
		[],
		null,
		{
			name: `${name}/inbound`,
			factory: "wireBridgeInbound",
		},
	);
	const inbound = guardedInboundNode(graph, inboundCore, opts.sessionId);
	const events = wireBridgeEventsNode<TOutbound, TInbound>(
		graph,
		command,
		inboundCore,
		name,
		opts,
		policy,
	);
	// Commands are state writes and a state keeps only its last value, so the event fold stays
	// active for the bridge's life: two sends made while nothing subscribes are both handled
	// (as graphrefly-rs does). The fold holds no host subscription (D651).
	graph.retain(events);
	const outbound = projectOutbound(graph, events, name);
	const acks = projectAcks(graph, events, name);
	const nacks = projectNacks(graph, events, name);
	const status = projectStatus(graph, events, name, opts.sessionId);
	const errors = projectErrors(graph, events, name);
	const cursor = projectCursor(graph, events, name);
	const attempts = projectAttempts(graph, events, name);
	const bundle: WireBridgeBundle<TOutbound, TInbound> = {
		sessionId: opts.sessionId,
		command,
		outbound,
		inbound,
		events,
		acks,
		nacks,
		status,
		errors,
		cursor,
		attempts,
		start: () => command.set({ kind: "start" }),
		// Commands omit absent options, so the command state stays strict JSON (R-checkpoint@1).
		send: (payload, sendOpts) =>
			command.set(
				definedFields({
					kind: "send",
					payload,
					idempotencyKey: sendOpts?.idempotencyKey,
					requestId: sendOpts?.requestId,
				}),
			),
		ack: (ackForSeq, ackOpts) =>
			command.set(
				definedFields({
					kind: "ack",
					ackForSeq,
					idempotencyKey: ackOpts?.idempotencyKey,
					requestId: ackOpts?.requestId,
				}),
			),
		nack: (ackForSeq, error, nackOpts) =>
			command.set(
				definedFields({
					kind: "nack",
					ackForSeq,
					error,
					idempotencyKey: nackOpts?.idempotencyKey,
					requestId: nackOpts?.requestId,
				}),
			),
		close: (reason, closeOpts) =>
			command.set(
				definedFields({ kind: "close", reason, idempotencyKey: closeOpts?.idempotencyKey }),
			),
	};
	bridgeInboundTargets.set(
		bundle as WireBridgeBundle<unknown, unknown>,
		inboundCore as unknown as StateNode<WireBridgeEnvelope<unknown> | WireBridgeInvalidIngress>,
	);
	return bundle;
}

type WireBridgeAckTimeoutCommand = Extract<
	WireBridgeCommand<never>,
	{ readonly kind: "ack-timeout" }
>;

type WireBridgeAckDriverEvent =
	| {
			readonly kind: "command";
			readonly command: WireBridgeAckTimeoutCommand;
			readonly pending: number;
			readonly nowMs: number;
	  }
	| {
			readonly kind: "issue";
			readonly issue: WireBridgeAckDriverIssue;
			readonly pending: number;
			readonly nowMs?: number;
	  }
	| { readonly kind: "state"; readonly pending: number; readonly nowMs?: number };

interface AckDriverPendingAttempt {
	readonly seq: number;
	attempt: number;
	observedAtMs?: number;
	timedOutAttempt?: number;
	timedOutAtMs?: number;
	retryDueAtMs?: number;
	retryReleasedAttempt?: number;
}

interface AckDriverState {
	nowMs?: number;
	pending: Map<number, AckDriverPendingAttempt>;
}

/** D502 explicit graph-visible ack-timeout command driver for a wireBridge.
 * @param graph - Graph that owns the created nodes or projector.
 * @param bridge - bridge value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns A `WireBridgeAckDriverBundle` value.
 * @category adapters
 * @example
 * ```ts
 * import { wireBridgeAckDriver } from "@graphrefly/ts/adapters";
 * ```
 */
export function wireBridgeAckDriver<TOutbound = unknown, TInbound = unknown>(
	graph: Graph,
	bridge: WireBridgeBundle<TOutbound, TInbound>,
	opts: WireBridgeAckDriverOptions,
): WireBridgeAckDriverBundle {
	if (opts.name === undefined) assertLocalName(bridge.sessionId);
	const name = moduleName(graph, opts.name, `${bridge.sessionId}/ackDriver`);
	if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 0) {
		throw new RangeError("wireBridgeAckDriver: timeoutMs must be a non-negative finite number");
	}
	const topology = topologyModule.group(graph, { name });
	// The shared closing flow, its synchronous part (graphrefly-ts:D195). Marking closing is the
	// driver's stop: the events fold derives no ack-timeout command once it has begun, and a refused
	// release leaves it so (D195 (3)). The driver subscribes to no input (its inputs are graph
	// dependencies the release removes), and it has no async work and no external resource, so the
	// in-flight wait, the resource steps and their bounds do not apply.
	const closing = new ModuleCloseState(name, () =>
		topology.release({
			reason: `${opts.name ?? `${bridge.sessionId}/wireBridgeAckDriver`}.wireBridgeAckDriver.release`,
		}),
	);
	const events = topology.add(wireBridgeAckDriverEventsNode(graph, bridge, opts, name, closing));
	const commands = topology.add(
		graph.node<WireBridgeCommand<never>>([events], wireBridgeAckDriverCommandsFn(), {
			name: `${name}/commands`,
			factory: "wireBridgeAckDriverCommands",
		}),
	);
	const issues = topology.add(wireBridgeAckDriverIssuesNode(graph, events, name));
	const status = topology.add(wireBridgeAckDriverStatusNode(graph, events, name));
	return {
		commands,
		status,
		issues,
		release: () => syncModuleClose(closing),
	};
}

function wireBridgeAckDriverEventsNode<TOutbound, TInbound>(
	graph: Graph,
	bridge: WireBridgeBundle<TOutbound, TInbound>,
	opts: WireBridgeAckDriverOptions,
	name: string,
	closing: { readonly closing: boolean },
): Node<WireBridgeAckDriverEvent> {
	return graph.node<WireBridgeAckDriverEvent>(
		[opts.clock, bridge.attempts, bridge.acks, bridge.nacks, bridge.status],
		(ctx) => {
			let state = ctx.state.get<AckDriverState>();
			if (state === undefined) {
				state = { pending: new Map() };
				ctx.state.set(state);
			}
			let touched = false;
			for (const rawClock of ctx.deps[0].waves.flat()) {
				if (!Number.isFinite(rawClock) || (rawClock as number) < 0) {
					ctx.down([
						[
							"DATA",
							{
								kind: "issue",
								issue: {
									code: "wire-bridge-ack-driver-clock-invalid",
									message: "wireBridgeAckDriver: clock facts must be non-negative finite numbers",
									nowMs: rawClock as number,
								},
								pending: state.pending.size,
								nowMs: state.nowMs,
							} satisfies WireBridgeAckDriverEvent,
						],
					]);
					touched = true;
					continue;
				}
				const nowMs = rawClock as number;
				if (state.nowMs !== undefined && nowMs < state.nowMs) {
					ctx.down([
						[
							"DATA",
							{
								kind: "issue",
								issue: {
									code: "wire-bridge-ack-driver-clock-regressed",
									message: "wireBridgeAckDriver: clock facts must be monotonic",
									nowMs,
								},
								pending: state.pending.size,
								nowMs: state.nowMs,
							} satisfies WireBridgeAckDriverEvent,
						],
					]);
					touched = true;
					continue;
				}
				state.nowMs = nowMs;
				touched = true;
			}
			for (const rawAttempt of ctx.deps[1].waves.flat()) {
				const attempt = rawAttempt as { readonly seq: number; readonly attempt: number };
				state.pending.set(attempt.seq, {
					seq: attempt.seq,
					attempt: attempt.attempt,
					observedAtMs: state.nowMs,
				});
				touched = true;
			}
			for (const rawAck of ctx.deps[2].waves.flat()) {
				state.pending.delete((rawAck as { readonly ackForSeq: number }).ackForSeq);
				touched = true;
			}
			for (const rawNack of ctx.deps[3].waves.flat()) {
				state.pending.delete((rawNack as { readonly ackForSeq: number }).ackForSeq);
				touched = true;
			}
			for (const rawStatus of ctx.deps[4].waves.flat()) {
				const status = rawStatus as {
					readonly state?: string;
					readonly pending?: number;
					readonly lastSeq?: number;
					readonly lastDelayMs?: number;
				};
				if (status.pending === 0) state.pending.clear();
				else if (status.state === "exhausted" && status.lastSeq !== undefined) {
					state.pending.delete(status.lastSeq);
				} else if (
					status.state === "waiting" &&
					status.lastSeq !== undefined &&
					status.lastDelayMs !== undefined
				) {
					const pending = state.pending.get(status.lastSeq);
					if (
						pending?.timedOutAtMs !== undefined &&
						pending.retryReleasedAttempt !== pending.attempt
					) {
						pending.retryDueAtMs = pending.timedOutAtMs + status.lastDelayMs;
					}
				}
				touched = true;
			}
			const nowMs = state.nowMs;
			let emittedCommand = false;
			if (!closing.closing && nowMs !== undefined) {
				for (const pending of state.pending.values()) {
					if (pending.observedAtMs === undefined) {
						pending.observedAtMs = nowMs;
						touched = true;
					}
					if (
						pending.observedAtMs !== undefined &&
						nowMs - pending.observedAtMs >= opts.timeoutMs &&
						pending.timedOutAttempt !== pending.attempt
					) {
						const command: WireBridgeAckTimeoutCommand = {
							kind: "ack-timeout",
							seq: pending.seq,
							attempt: pending.attempt,
							observedAtMs: nowMs,
						};
						pending.timedOutAttempt = pending.attempt;
						pending.timedOutAtMs = nowMs;
						ctx.down([["DATA", { kind: "command", command, pending: state.pending.size, nowMs }]]);
						emittedCommand = true;
						touched = true;
					} else if (
						pending.retryDueAtMs !== undefined &&
						nowMs >= pending.retryDueAtMs &&
						pending.retryReleasedAttempt !== pending.attempt
					) {
						const command: WireBridgeAckTimeoutCommand = {
							kind: "ack-timeout",
							seq: pending.seq,
							attempt: pending.attempt,
							observedAtMs: nowMs,
						};
						pending.retryReleasedAttempt = pending.attempt;
						ctx.down([["DATA", { kind: "command", command, pending: state.pending.size, nowMs }]]);
						emittedCommand = true;
						touched = true;
					}
				}
			}
			if (touched && !emittedCommand) {
				ctx.down([["DATA", { kind: "state", pending: state.pending.size, nowMs }]]);
			}
		},
		{
			name: `${name}/events`,
			factory: "wireBridgeAckDriverEvents",
			complete: "manual",
			error: "manual",
		},
	);
}

function wireBridgeAckDriverCommandsFn(): (ctx: Ctx) => void {
	return (ctx) => {
		for (const raw of ctx.deps[0].waves.flat()) {
			const event = raw as WireBridgeAckDriverEvent;
			if (event.kind === "command") ctx.down([["DATA", event.command]]);
		}
	};
}

function wireBridgeAckDriverIssuesNode(
	graph: Graph,
	events: Node<WireBridgeAckDriverEvent>,
	name: string,
): Node<WireBridgeAckDriverIssue> {
	return graph.node<WireBridgeAckDriverIssue>(
		[events],
		(ctx) => {
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeAckDriverEvent;
				if (event.kind === "issue") ctx.down([["DATA", event.issue]]);
			}
		},
		{ name: `${name}/issues`, factory: "wireBridgeAckDriverIssues" },
	);
}

function wireBridgeAckDriverStatusNode(
	graph: Graph,
	events: Node<WireBridgeAckDriverEvent>,
	name: string,
): Node<WireBridgeAckDriverStatus> {
	return graph.node<WireBridgeAckDriverStatus>(
		[events],
		(ctx) => {
			let next =
				ctx.state.get<WireBridgeAckDriverStatus>() ??
				({
					state: "idle",
					pending: 0,
					commands: 0,
					issues: 0,
				} satisfies WireBridgeAckDriverStatus);
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeAckDriverEvent;
				if (event.kind === "command") {
					next = {
						...next,
						state: "timed-out",
						pending: event.pending,
						commands: next.commands + 1,
						nowMs: event.nowMs,
						lastCommand: event.command,
					};
				} else if (event.kind === "issue") {
					next = {
						...next,
						state: "issues",
						pending: event.pending,
						issues: next.issues + 1,
						nowMs: event.nowMs,
						lastIssue: event.issue,
					};
				} else {
					next = {
						...next,
						state: event.pending > 0 ? "active" : "idle",
						pending: event.pending,
						nowMs: event.nowMs,
					};
				}
			}
			ctx.state.set(next);
			ctx.down([["DATA", next]]);
		},
		{ name: `${name}/status`, factory: "wireBridgeAckDriverStatus" },
	);
}

type WireBridgeProtobufInboundResult =
	| { readonly kind: "decoded"; readonly envelope: WireBridgeEnvelope<WireBridgeProtobufData> }
	| {
			readonly kind: "issue";
			readonly issue: WireBridgeProtobufIssue;
			readonly invalid: WireBridgeInvalidIngress;
	  };

type WireBridgeProtobufOutboundResult =
	| { readonly kind: "encoded"; readonly bytes: Uint8Array }
	| { readonly kind: "issue"; readonly issue: WireBridgeProtobufIssue };

type WireBridgeProtobufEvent =
	| {
			readonly kind: "inbound";
			readonly result: WireBridgeProtobufInboundResult;
	  }
	| {
			readonly kind: "outbound";
			readonly result: WireBridgeProtobufOutboundResult;
	  };

type WireBridgeProtobufInboundEvent = Extract<
	WireBridgeProtobufEvent,
	{ readonly kind: "inbound" }
>;
type WireBridgeProtobufOutboundEvent = Extract<
	WireBridgeProtobufEvent,
	{ readonly kind: "outbound" }
>;

/**
 * D498 focused canonical protobuf byte adapter over an existing semantic wireBridge bundle.
 *
 * This helper owns no transport/session/retry policy and does not add wireBridge core options.
 * Malformed bytes become graph-visible issue/invalid facts, never local protocol terminals.
 * `release()` ends `inboundBytes` with COMPLETE as part of the release: afterwards a write to it is
 * refused because the node has ended ("this node has ended (R-terminals)"), and a subscriber gets
 * its last value and the COMPLETE. A refused release (for example while a holder still subscribes
 * to one of the bundle's nodes) ends nothing and throws `ReleaseRefusedError`; the bundle stays
 * stopped (its ingress no longer feeds the bridge) and a later `release()` retries only the release.
 * @param graph - Graph that owns the created nodes or projector.
 * @param bridge - bridge value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns A `WireBridgeProtobufBundle` value.
 * @category adapters
 * @example
 * ```ts
 * import { wireBridgeProtobuf } from "@graphrefly/ts/adapters";
 * ```
 */
export function wireBridgeProtobuf(
	graph: Graph,
	bridge: WireBridgeBundle<WireBridgeProtobufData, WireBridgeProtobufData>,
	opts: WireBridgeProtobufOptions = {},
): WireBridgeProtobufBundle {
	const name = moduleName(graph, opts.name, "wireBridgeProtobuf");
	const topology = topologyModule.group(graph, { name });
	const inboundBytes = topology.node<Uint8Array>([], null, {
		name: `${name}/inboundBytes`,
		factory: "wireBridgeProtobufInboundBytes",
	});
	const inboundResults = topology.node<WireBridgeProtobufInboundResult>(
		[inboundBytes],
		(ctx) => {
			for (const bytes of ctx.deps[0].waves.flat()) {
				const result = wireBridgeProtobufInboundResult(bytes as Uint8Array, bridge.sessionId);
				ctx.down([["DATA", result]]);
			}
		},
		{
			name: `${name}/inboundResults`,
			factory: "wireBridgeProtobufInboundResults",
			complete: "manual",
			error: "manual",
		},
	);
	const outboundResults = topology.node<WireBridgeProtobufOutboundResult>(
		[bridge.outbound],
		(ctx) => {
			for (const envelope of ctx.deps[0].waves.flat()) {
				let result: WireBridgeProtobufOutboundResult;
				try {
					const canonical = canonicalEnvelopeFromSemantic(
						envelope as WireBridgeEnvelope<WireBridgeProtobufData>,
					);
					result = { kind: "encoded", bytes: encodeCanonicalWireBridgeEnvelope(canonical) };
				} catch (error) {
					const issue = protobufIssue("outbound", "encode", error);
					result = { kind: "issue", issue };
				}
				ctx.down([["DATA", result]]);
			}
		},
		{
			name: `${name}/outboundResults`,
			factory: "wireBridgeProtobufOutboundResults",
			complete: "manual",
			error: "manual",
		},
	);
	const inboundEvents = topology.node<WireBridgeProtobufInboundEvent>(
		[inboundResults],
		(ctx) => {
			for (const result of ctx.deps[0].waves.flat()) {
				ctx.down([
					["DATA", { kind: "inbound", result: result as WireBridgeProtobufInboundResult }],
				]);
			}
		},
		{
			name: `${name}/inboundEvents`,
			factory: "wireBridgeProtobufInboundEvents",
			complete: "manual",
			error: "manual",
		},
	);
	const outboundEvents = topology.node<WireBridgeProtobufOutboundEvent>(
		[outboundResults],
		(ctx) => {
			for (const result of ctx.deps[0].waves.flat()) {
				ctx.down([
					["DATA", { kind: "outbound", result: result as WireBridgeProtobufOutboundResult }],
				]);
			}
		},
		{
			name: `${name}/outboundEvents`,
			factory: "wireBridgeProtobufOutboundEvents",
			complete: "manual",
			error: "manual",
		},
	);
	const inboundDecoded = topology.node<
		WireBridgeEnvelope<WireBridgeProtobufData> | WireBridgeInvalidIngress
	>(
		[inboundEvents],
		(ctx) => {
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeProtobufInboundEvent;
				const result = event.result;
				ctx.down([["DATA", result.kind === "decoded" ? result.envelope : result.invalid]]);
			}
		},
		{
			name: `${name}/inboundDecoded`,
			factory: "wireBridgeProtobufInboundDecoded",
			complete: "manual",
			error: "manual",
		},
	);
	const outboundBytes = topology.node<Uint8Array>(
		[outboundEvents],
		(ctx) => {
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeProtobufOutboundEvent;
				if (event.result.kind === "encoded") {
					ctx.down([["DATA", event.result.bytes]]);
				}
			}
		},
		{
			name: `${name}/outboundBytes`,
			factory: "wireBridgeProtobufOutboundBytes",
			complete: "manual",
			error: "manual",
		},
	);
	const issues = topology.node<WireBridgeProtobufIssue>(
		[inboundEvents, outboundEvents],
		(ctx) => {
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeProtobufInboundEvent;
				const result = event.result;
				if (result.kind === "issue") ctx.down([["DATA", result.issue]]);
			}
			for (const raw of ctx.deps[1].waves.flat()) {
				const event = raw as WireBridgeProtobufOutboundEvent;
				const result = event.result;
				if (result.kind === "issue") ctx.down([["DATA", result.issue]]);
			}
		},
		{
			name: `${name}/issues`,
			factory: "wireBridgeProtobufIssues",
			complete: "manual",
			error: "manual",
		},
	);
	const status = topology.node<WireBridgeProtobufStatus>(
		[inboundEvents, outboundEvents],
		(ctx) => {
			let status =
				ctx.state.get<WireBridgeProtobufStatus>() ??
				({ decoded: 0, encoded: 0, issues: 0, state: "idle" } satisfies WireBridgeProtobufStatus);
			const emitStatus = (next: WireBridgeProtobufStatus) => {
				status = next;
				ctx.state.set(status);
				ctx.down([["DATA", status]]);
			};
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WireBridgeProtobufInboundEvent;
				const result = event.result;
				if (result.kind === "decoded") {
					emitStatus({
						...status,
						decoded: status.decoded + 1,
						state: status.issues > 0 ? "issues" : "active",
					});
				} else {
					emitStatus({
						...status,
						issues: status.issues + 1,
						state: "issues",
						lastIssue: result.issue,
					});
				}
			}
			for (const raw of ctx.deps[1].waves.flat()) {
				const event = raw as WireBridgeProtobufOutboundEvent;
				const result = event.result;
				if (result.kind === "encoded") {
					emitStatus({
						...status,
						encoded: status.encoded + 1,
						state: status.issues > 0 ? "issues" : "active",
					});
				} else {
					emitStatus({
						...status,
						issues: status.issues + 1,
						state: "issues",
						lastIssue: result.issue,
					});
				}
			}
		},
		{
			name: `${name}/status`,
			factory: "wireBridgeProtobufStatus",
			complete: "manual",
			error: "manual",
		},
	);
	// The shared closing flow, its synchronous part (graphrefly-ts:D195): mark closing, stop the
	// feed, release. The release ends the group's states, inboundBytes among them (the user's
	// decision of 2026-11-30): a later write is refused as "this node has ended" (R-terminals). A
	// refused release leaves the feed stopped (D195 (3)): it never re-attaches, so it never replays
	// the decoded value the feed's source caches; a later release() retries only the release. The
	// bridge has no async work and no external resource: the in-flight wait, the resource steps and
	// their bounds do not apply.
	const closing = new ModuleCloseState(name, () =>
		topology.release({ reason: `${name}.wireBridgeProtobuf.release` }),
	);
	try {
		closing.input(feedState(inboundDecoded, wireBridgeInboundTarget(bridge), closing, topology));
	} catch (error) {
		topology.release({ reason: `${name}.wireBridgeProtobuf.failedAttach` });
		throw error;
	}
	return {
		inboundBytes,
		outboundBytes,
		issues,
		status,
		release: () => syncModuleClose(closing),
	};
}

/**
 * Creates a remote responder handler.
 *
 * @param operation - Remote operation descriptor.
 * @param handle - Handle for the remote responder operation.
 * @returns The remote responder handler result.
 * @category adapters
 * @example
 * ```ts
 * import { remoteResponderHandler } from "@graphrefly/ts/adapters";
 * ```
 */
export function remoteResponderHandler<TRequest = unknown, TResponse = unknown>(
	operation: string,
	handle: RemoteResponderHandler<TRequest, TResponse>,
): RemoteResponderHandlerDefinition<TRequest, TResponse> {
	if (operation.length === 0) {
		throw new RangeError("remoteResponderHandler: operation must be non-empty");
	}
	if (typeof handle !== "function") {
		throw new TypeError("remoteResponderHandler: handle must be a function");
	}
	return { operation, handle };
}

/** D147 remote responder over inbound wireBridge request facts and outbound command facts.
 * @param graph - Graph that owns the created nodes or projector.
 * @param bridge - bridge value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns A `RemoteResponderBundle<TRequest, TResponse>` value.
 * @category adapters
 * @example
 * ```ts
 * import { remoteResponder } from "@graphrefly/ts/adapters";
 * ```
 */
export function remoteResponder<TRequest = unknown, TResponse = unknown>(
	graph: Graph,
	bridge: WireBridgeBundle<RemoteCallResponse<TResponse>, RemoteCallRequest<TRequest>>,
	opts: RemoteResponderOptions<TRequest, TResponse> = {},
): RemoteResponderBundle<TRequest, TResponse> {
	const name = moduleName(graph, opts.name, "remoteResponder");
	const handlers = normalizeRemoteHandlers(opts.handlers ?? []);
	const topology = topologyModule.group(graph, { name });
	const events = topology.add(
		remoteResponderEventsNode(
			graph,
			wireBridgeInboundTarget(bridge),
			name,
			bridge.sessionId,
			handlers,
			opts.rejectUnknown === true,
		),
	);
	const responseCommands = topology.add(remoteResponderResponseCommandsNode(graph, events, name));
	const requests = topology.add(remoteResponderRequestsNode(graph, events, name));
	const status = topology.add(remoteResponderStatusNode(graph, events, name));
	const errors = topology.add(remoteResponderErrorsNode(graph, events, name));
	// The shared closing flow, its synchronous part (graphrefly-ts:D195): mark closing, stop the
	// feed, release. A refused release leaves the feed stopped (D195 (3)): it never re-attaches, so
	// it never replays the response command its source caches; a later release() retries only the
	// release. The responder has no async work and no external resource: the in-flight wait, the
	// resource steps and their bounds do not apply.
	const closing = new ModuleCloseState(name, () =>
		topology.release({ reason: `${name}.remoteResponder.release` }),
	);
	try {
		closing.input(feedState(responseCommands, bridge.command, closing, topology));
	} catch (error) {
		topology.release({ reason: `${name}.remoteResponder.failedAttach` });
		throw error;
	}
	return {
		events,
		responseCommands,
		requests,
		status,
		errors,
		release: () => syncModuleClose(closing),
	};
}

function wireBridgeEventsNode<TOutbound, TInbound>(
	graph: Graph,
	command: Node<WireBridgeCommand<TOutbound>>,
	inbound: Node<WireBridgeEnvelope<TInbound> | WireBridgeInvalidIngress>,
	name: string,
	opts: WireBridgeOptions,
	policy: RetryPolicy,
): Node<WireBridgeIndexedEvent<TOutbound, TInbound>> {
	const now = opts.now ?? Date.now;
	return graph.node<WireBridgeIndexedEvent<TOutbound, TInbound>>(
		[command, inbound],
		(runCtx) => {
			const state = initBridgeState<TOutbound>(runCtx);
			const ctx = numberedEvents(runCtx, state);

			const emitOutbound = (
				type: WireBridgeEnvelopeType,
				payload: WireBridgePayload<TOutbound> | undefined,
				commandOpts: { idempotencyKey?: string; requestId?: string; ackForSeq?: number } = {},
				beforeEmit?: () => void,
			) => {
				if (!isSafePositiveInteger(state.nextSeq)) {
					ctx.down([
						[
							"DATA",
							{
								kind: "invalid",
								error: `${opts.sessionId}: next outbound seq exceeded Number.MAX_SAFE_INTEGER`,
							},
						],
					]);
					return;
				}
				const seq = state.nextSeq;
				let envelope: WireBridgeEnvelope<TOutbound>;
				try {
					const normalizedPayload = normalizeWireBridgePayload(
						payload,
						`wireBridge: outbound ${type} envelope`,
					) as WireBridgePayload<TOutbound> | undefined;
					envelope = wireBridgeEnvelope<TOutbound>({
						sessionId: opts.sessionId,
						type,
						seq,
						cursor: state.cursor,
						payload: normalizedPayload,
						idempotencyKey: commandOpts.idempotencyKey,
						attempt: 1,
						maxAttempts: policy.maxAttempts,
						timestampMs: now(),
						ackForSeq: commandOpts.ackForSeq,
						requestId: commandOpts.requestId,
					});
				} catch (error) {
					ctx.down([
						[
							"DATA",
							{
								kind: "invalid",
								error: error instanceof Error ? error.message : String(error),
							},
						],
					]);
					return;
				}
				state.nextSeq++;
				beforeEmit?.();
				ctx.down([["DATA", { kind: "outbound", envelope }]]);
				if (shouldTrackAck(type)) state.pending.set(envelope.metadata.seq, { envelope });
			};

			for (const raw of ctx.deps[1].waves.flat()) {
				processInbound(ctx, state, raw, opts.sessionId);
			}
			const inboundTerminal = ctx.deps[1].terminal;
			if (inboundTerminal !== undefined && !state.terminalReported) {
				state.terminalReported = true;
				const error =
					inboundTerminal.kind === "complete"
						? `${opts.sessionId}: inbound protocol COMPLETE is local misuse; remote completion must arrive as a DATA envelope fact`
						: `${opts.sessionId}: inbound protocol ERROR ${String(
								errorPayload(inboundTerminal.error),
							)} is local misuse; remote errors must arrive as DATA envelope facts`;
				ctx.down([["DATA", { kind: "invalid", error }]]);
			}
			for (const raw of ctx.deps[0].waves.flat()) {
				const invalid = validateCommand(raw);
				if (invalid !== undefined) {
					ctx.down([["DATA", { kind: "invalid", error: invalid }]]);
					continue;
				}
				const commandValue = raw as WireBridgeCommand<TOutbound>;
				switch (commandValue.kind) {
					case "start":
						emitOutbound("start", undefined, commandValue);
						break;
					case "send":
						emitOutbound("data", { kind: "data", value: commandValue.payload }, commandValue);
						break;
					case "ack":
						emitOutbound("ack", undefined, {
							idempotencyKey: commandValue.idempotencyKey,
							requestId: commandValue.requestId,
							ackForSeq: commandValue.ackForSeq,
						});
						break;
					case "nack":
						emitOutbound(
							"nack",
							{ kind: "error", error: errorPayload(commandValue.error) },
							{
								idempotencyKey: commandValue.idempotencyKey,
								requestId: commandValue.requestId,
								ackForSeq: commandValue.ackForSeq,
							},
						);
						break;
					case "ack-timeout":
						processAckTimeoutCommand(ctx, state, commandValue, opts, policy, now);
						break;
					case "close":
						emitOutbound(
							"close",
							commandValue.reason === undefined
								? { kind: "close" }
								: { kind: "close", reason: commandValue.reason },
							commandValue,
							() => {
								state.pending.clear();
							},
						);
						break;
				}
			}
		},
		{
			name: `${name}/events`,
			factory: "wireBridgeEvents",
			complete: "manual",
			error: "manual",
		},
	);
}

/**
 * The events node's ctx with every DATA it sends numbered: each event gets the bridge's next
 * `index`, counted in the fold's working copy, as `{ index, event }` (WireBridgeIndexedEvent).
 */
function numberedEvents<TPayload>(ctx: Ctx, state: BridgeState<TPayload>): Ctx {
	const numbered = Object.create(ctx) as Ctx;
	numbered.down = (msgs) =>
		ctx.down(
			msgs.map((m) =>
				m[0] === "DATA" ? (["DATA", { index: state.nextIndex++, event: m[1] }] as const) : m,
			),
		);
	return numbered;
}

function initBridgeState<TPayload>(ctx: Ctx): BridgeState<TPayload> {
	let state = ctx.state.get<BridgeState<TPayload>>();
	if (state === undefined) {
		state = {
			cleanupInstalled: false,
			nextIndex: 1,
			nextSeq: 1,
			cursor: 0,
			remoteCursor: 0,
			terminalReported: false,
			pending: new Map(),
		};
		ctx.state.set(state);
	}
	if (!state.cleanupInstalled) {
		state.cleanupInstalled = true;
		ctx.signal.addEventListener(
			"abort",
			() => {
				state.cleanupInstalled = false;
				state.pending.clear();
			},
			{ once: true },
		);
	}
	return state;
}

function wireBridgeInboundTarget<TOutbound, TInbound>(
	bridge: WireBridgeBundle<TOutbound, TInbound>,
): StateNode<WireBridgeEnvelope<TInbound> | WireBridgeInvalidIngress> {
	const target = bridgeInboundTargets.get(bridge as unknown as WireBridgeBundle<unknown, unknown>);
	if (target === undefined) {
		throw new Error("wireBridgeProtobuf: bridge inbound target registry missing");
	}
	return target as StateNode<WireBridgeEnvelope<TInbound> | WireBridgeInvalidIngress>;
}

function wireBridgeProtobufInboundResult(
	bytes: Uint8Array,
	sessionId: string,
): WireBridgeProtobufInboundResult {
	try {
		const envelope = semanticEnvelopeFromCanonical(decodeCanonicalWireBridgeEnvelope(bytes));
		return { kind: "decoded", envelope };
	} catch (error) {
		const issue = protobufIssue("inbound", "decode", error);
		return {
			kind: "issue",
			issue,
			invalid: invalidIngress(`${sessionId}: ${issue.message}`),
		};
	}
}

function semanticEnvelopeFromCanonical(
	envelope: CanonicalWireBridgeEnvelope,
): WireBridgeEnvelope<WireBridgeProtobufData> {
	const metadata = semanticMetadataFromCanonical(envelope.metadata);
	switch (envelope.payload.kind) {
		case "start":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "start",
				seq: metadata.seq,
				cursor: metadata.cursor,
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				requestId: metadata.requestId,
			});
		case "ack":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "ack",
				seq: metadata.seq,
				cursor: metadata.cursor,
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				ackForSeq: metadata.ackForSeq,
				requestId: metadata.requestId,
			});
		case "data":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "data",
				seq: metadata.seq,
				cursor: metadata.cursor,
				payload: { kind: "data", value: envelope.payload.body },
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				requestId: metadata.requestId,
			});
		case "nack":
			if (envelope.payload.error === undefined) {
				throw new CanonicalProtobufError(
					"missing_required",
					"semantic wireBridge nack requires error bytes",
				);
			}
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "nack",
				seq: metadata.seq,
				cursor: metadata.cursor,
				payload: { kind: "error", error: envelope.payload.error },
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				ackForSeq: metadata.ackForSeq,
				requestId: metadata.requestId,
			});
		case "status":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "status",
				seq: metadata.seq,
				cursor: metadata.cursor,
				payload: { kind: "status", status: envelope.payload.status },
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				requestId: metadata.requestId,
			});
		case "error":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "error",
				seq: metadata.seq,
				cursor: metadata.cursor,
				payload: { kind: "error", error: envelope.payload.error },
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				requestId: metadata.requestId,
			});
		case "close":
			return wireBridgeEnvelope({
				sessionId: envelope.sessionId,
				type: "close",
				seq: metadata.seq,
				cursor: metadata.cursor,
				payload:
					envelope.payload.reason === undefined
						? { kind: "close" }
						: { kind: "close", reason: envelope.payload.reason },
				idempotencyKey: metadata.idempotencyKey,
				attempt: metadata.attempt,
				maxAttempts: metadata.maxAttempts,
				timestampMs: metadata.timestampMs,
				requestId: metadata.requestId,
			});
	}
}

function canonicalEnvelopeFromSemantic(
	envelope: WireBridgeEnvelope<WireBridgeProtobufData>,
): CanonicalWireBridgeEnvelope {
	return {
		sessionId: envelope.sessionId,
		metadata: {
			seq: BigInt(envelope.metadata.seq),
			cursor: BigInt(envelope.metadata.cursor),
			idempotencyKey: envelope.metadata.idempotencyKey,
			attempt: envelope.metadata.attempt,
			maxAttempts: envelope.metadata.maxAttempts,
			timestampMs:
				envelope.metadata.timestampMs === undefined
					? undefined
					: BigInt(envelope.metadata.timestampMs),
			ackForSeq:
				envelope.metadata.ackForSeq === undefined ? undefined : BigInt(envelope.metadata.ackForSeq),
			requestId: envelope.metadata.requestId,
		},
		payload: canonicalPayloadFromSemantic(envelope),
	};
}

function canonicalPayloadFromSemantic(
	envelope: WireBridgeEnvelope<WireBridgeProtobufData>,
): CanonicalWireBridgePayload {
	const payload = envelope.payload;
	switch (envelope.type) {
		case "start":
			return { kind: "start" };
		case "ack":
			return { kind: "ack" };
		case "data":
			if (payload?.kind !== "data") {
				throw new CanonicalProtobufError("missing_required", "data envelope requires data payload");
			}
			return { kind: "data", body: canonicalDataBody(payload.value) };
		case "nack":
			if (payload?.kind !== "error") {
				throw new CanonicalProtobufError(
					"missing_required",
					"nack envelope requires error payload",
				);
			}
			return { kind: "nack", error: requiredBytes(payload.error, "nack error") };
		case "status":
			if (payload?.kind !== "status") {
				throw new CanonicalProtobufError(
					"missing_required",
					"status envelope requires status payload",
				);
			}
			return { kind: "status", status: requiredBytes(payload.status, "status") };
		case "error":
			if (payload?.kind !== "error") {
				throw new CanonicalProtobufError(
					"missing_required",
					"error envelope requires error payload",
				);
			}
			return { kind: "error", error: requiredBytes(payload.error, "error") };
		case "close":
			if (payload?.kind !== "close") {
				throw new CanonicalProtobufError(
					"missing_required",
					"close envelope requires close payload",
				);
			}
			return { kind: "close", reason: optionalBytes(payload.reason, "close reason") };
	}
}

function canonicalDataBody(value: unknown): CanonicalWireBridgeDataBody {
	if (value instanceof Uint8Array) return { kind: "value", value };
	if (
		typeof value === "object" &&
		value !== null &&
		(value as { readonly kind?: unknown }).kind === "value"
	) {
		const bytes = (value as { readonly value?: unknown }).value;
		if (bytes instanceof Uint8Array) return { kind: "value", value: bytes };
	}
	if (
		typeof value === "object" &&
		value !== null &&
		(value as { readonly kind?: unknown }).kind === "edge_cause"
	) {
		const cause = (value as { readonly cause?: unknown }).cause;
		return { kind: "edge_cause", cause: cause as WireEdgeCause };
	}
	throw new CanonicalProtobufError(
		"malformed",
		"wireBridgeProtobuf data payload must be Uint8Array or CanonicalWireBridgeDataBody",
	);
}

function semanticMetadataFromCanonical(metadata: CanonicalWireBridgeMetadata): WireBridgeMetadata {
	return {
		seq: safeSemanticNumber(metadata.seq, "seq"),
		cursor: safeSemanticNumber(metadata.cursor, "cursor"),
		idempotencyKey: metadata.idempotencyKey,
		attempt: metadata.attempt,
		maxAttempts: metadata.maxAttempts,
		timestampMs:
			metadata.timestampMs === undefined
				? undefined
				: safeSemanticNumber(metadata.timestampMs, "timestamp_ms"),
		ackForSeq:
			metadata.ackForSeq === undefined
				? undefined
				: safeSemanticNumber(metadata.ackForSeq, "ack_for_seq"),
		requestId: metadata.requestId,
	};
}

function safeSemanticNumber(value: bigint, field: string): number {
	if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new CanonicalProtobufError(
			"malformed",
			`${field} exceeds semantic wireBridge Number.MAX_SAFE_INTEGER range`,
		);
	}
	return Number(value);
}

function requiredBytes(value: unknown, field: string): Uint8Array {
	if (value instanceof Uint8Array) return value;
	throw new CanonicalProtobufError("malformed", `wireBridgeProtobuf ${field} must be Uint8Array`);
}

function optionalBytes(value: unknown, field: string): Uint8Array | undefined {
	if (value === undefined) return undefined;
	if (value instanceof Uint8Array) return value;
	throw new CanonicalProtobufError("malformed", `wireBridgeProtobuf ${field} must be Uint8Array`);
}

function protobufIssue(
	direction: WireBridgeProtobufIssue["direction"],
	operation: WireBridgeProtobufIssue["operation"],
	error: unknown,
): WireBridgeProtobufIssue {
	return {
		direction,
		operation,
		message: error instanceof Error ? error.message : String(error),
		category: error instanceof CanonicalProtobufError ? error.category : undefined,
	};
}

function processAckTimeoutCommand<TPayload>(
	ctx: Ctx,
	state: BridgeState<TPayload>,
	command: Extract<WireBridgeCommand<TPayload>, { readonly kind: "ack-timeout" }>,
	opts: WireBridgeOptions,
	policy: RetryPolicy,
	now: () => number,
): void {
	const pending = state.pending.get(command.seq);
	if (pending === undefined || pending.envelope.metadata.attempt !== command.attempt) return;
	const current = pending.envelope;
	const emitRetryOutbound = () => {
		const attempt = current.metadata.attempt + 1;
		const retry = wireBridgeEnvelope<TPayload>({
			sessionId: current.sessionId,
			type: current.type,
			seq: current.metadata.seq,
			cursor: state.cursor,
			payload: current.payload,
			idempotencyKey: current.metadata.idempotencyKey,
			attempt,
			maxAttempts: policy.maxAttempts,
			timestampMs: now(),
			requestId: current.metadata.requestId,
		});
		pending.envelope = retry;
		pending.timeoutReportedAttempt = undefined;
		pending.retryDueAtMs = undefined;
		ctx.down([["DATA", { kind: "outbound", envelope: retry }]]);
	};
	if (pending.timeoutReportedAttempt === current.metadata.attempt) {
		if (
			pending.retryDueAtMs !== undefined &&
			command.observedAtMs !== undefined &&
			command.observedAtMs < pending.retryDueAtMs
		) {
			return;
		}
		emitRetryOutbound();
		return;
	}
	ctx.down([
		[
			"DATA",
			{
				kind: "timeout",
				seq: current.metadata.seq,
				attempt: current.metadata.attempt,
			} satisfies WireBridgeEvent<TPayload, unknown>,
		],
	]);
	if (!shouldRetry(policy, current.metadata.attempt)) {
		const error = `${opts.sessionId}: ack timeout for seq ${current.metadata.seq}`;
		state.pending.delete(current.metadata.seq);
		ctx.down([
			[
				"DATA",
				{
					kind: "exhausted",
					seq: current.metadata.seq,
					attempt: current.metadata.attempt,
					error,
				} satisfies WireBridgeEvent<TPayload, unknown>,
			],
		]);
		return;
	}
	const attempt = current.metadata.attempt + 1;
	const delayMs = nextRetryDelayMs(policy, attempt) ?? 0;
	const error = `${opts.sessionId}: ack timeout for seq ${current.metadata.seq}`;
	pending.timeoutReportedAttempt = current.metadata.attempt;
	if (delayMs > 0 && command.observedAtMs !== undefined) {
		pending.retryDueAtMs = command.observedAtMs + delayMs;
	}
	ctx.down([
		[
			"DATA",
			{
				kind: "retry",
				seq: current.metadata.seq,
				attempt,
				delayMs,
				error,
			} satisfies WireBridgeEvent<TPayload, unknown>,
		],
	]);
	if (pending.retryDueAtMs !== undefined) return;
	emitRetryOutbound();
}

function processInbound<TOutbound, TInbound>(
	ctx: Ctx,
	state: BridgeState<TOutbound>,
	input: unknown,
	sessionId: string,
): void {
	if (isInvalidIngress(input)) {
		ctx.down([["DATA", { kind: "invalid", error: input.error }]]);
		return;
	}
	const invalid = validateInboundEnvelope(input);
	if (invalid !== undefined) {
		ctx.down([["DATA", { kind: "invalid", error: invalid }]]);
		return;
	}
	const envelope = input as WireBridgeEnvelope<TInbound>;
	if (envelope.sessionId !== sessionId) {
		ctx.down([
			[
				"DATA",
				{
					kind: "session-mismatch",
					expected: sessionId,
					actual: envelope.sessionId,
				} satisfies WireBridgeEvent<TOutbound, TInbound>,
			],
		]);
		return;
	}
	const seq = envelope.metadata.seq;
	const expected = state.cursor + 1;
	if (seq <= state.cursor) {
		ctx.down([["DATA", { kind: "duplicate", seq, cursor: state.cursor }]]);
		return;
	}
	if (seq > expected) {
		ctx.down([["DATA", { kind: "out-of-order", seq, expected }]]);
		return;
	}
	if (envelope.metadata.cursor < state.remoteCursor) {
		ctx.down([
			[
				"DATA",
				{
					kind: "invalid",
					error: `${sessionId}: inbound cursor ${envelope.metadata.cursor} regressed below ${state.remoteCursor}`,
				},
			],
		]);
		return;
	}
	state.remoteCursor = envelope.metadata.cursor;
	state.cursor = seq;
	ctx.down([["DATA", { kind: "cursor", cursor: state.cursor }]]);
	ctx.down([["DATA", { kind: "inbound", envelope }]]);
	if (envelope.type === "ack" && envelope.metadata.ackForSeq !== undefined) {
		const pending = state.pending.get(envelope.metadata.ackForSeq);
		if (pending === undefined) {
			ctx.down([
				["DATA", { kind: "late-receipt", receipt: "ack", ackForSeq: envelope.metadata.ackForSeq }],
			]);
			return;
		}
		state.pending.delete(envelope.metadata.ackForSeq);
		ctx.down([
			[
				"DATA",
				{
					kind: "ack",
					ackForSeq: envelope.metadata.ackForSeq,
					envelope,
					outbound: pending.envelope,
				} satisfies WireBridgeEvent<TOutbound, TInbound>,
			],
		]);
	} else if (envelope.type === "nack" && envelope.metadata.ackForSeq !== undefined) {
		const pending = state.pending.get(envelope.metadata.ackForSeq);
		if (pending === undefined) {
			ctx.down([
				["DATA", { kind: "late-receipt", receipt: "nack", ackForSeq: envelope.metadata.ackForSeq }],
			]);
			return;
		}
		state.pending.delete(envelope.metadata.ackForSeq);
		ctx.down([
			[
				"DATA",
				{
					kind: "nack",
					ackForSeq: envelope.metadata.ackForSeq,
					envelope,
					outbound: pending.envelope,
					error: bridgePayloadError(envelope.payload, "remote nack"),
				} satisfies WireBridgeEvent<TOutbound, TInbound>,
			],
		]);
	}
}

/** @internal The object without its undefined fields, so a value stays strict JSON. */
function definedFields<T extends object>(value: T): T {
	const out: Record<string, unknown> = {};
	for (const [key, field] of Object.entries(value)) if (field !== undefined) out[key] = field;
	return out as T;
}
