import { moduleName } from "../graph/module-naming.js";
/**
 * Graph-visible outbound environment adapters (D130/D132).
 *
 * Async transport work is confined to graph-local EnvironmentDrivers. Each
 * helper returns declared nodes for events/status/attempts/errors instead of a
 * hidden sink side channel.
 */

import type { Ctx } from "../ctx/types.js";
import { CHECKPOINT_REFUSAL, markNotRestorable } from "../graph/checkpoint.js";
import type {
	DriverCancel,
	DriverResult,
	WebSocketRequest,
	WebSocketSend,
	WebSocketSendResult,
	WebSocketSessionHandle,
} from "../graph/environment.js";
import { environmentOfGraph, type Graph, hostOfGraph } from "../graph/graph.js";
import {
	nextRetryDelayMs,
	type RetryPolicy,
	retryPolicy,
	shouldRetry,
} from "../graph/resilience.js";
import type { Timers } from "../graph/timers.js";
import type { Node, StateNode } from "../node/node.js";
import { errorPayload } from "../protocol/messages.js";
import { runCancel } from "./environment-outbound.js";
import type {
	WebSocketSessionBundle,
	WebSocketSessionCommand,
	WebSocketSessionInbound,
	WebSocketSessionLifecycle,
	WebSocketSessionOptions,
	WebSocketSessionOutbound,
	WebSocketSessionSendPolicy,
	WebSocketSessionStatus,
} from "./environment-types.js";

type WebSocketSessionEvent =
	| { readonly kind: "attempt"; readonly attempt: number; readonly maxAttempts: number }
	| { readonly kind: "open"; readonly attempt: number }
	| { readonly kind: "message"; readonly message: WebSocketSessionInbound }
	| { readonly kind: "sent"; readonly message: WebSocketSend }
	| { readonly kind: "closing"; readonly code?: number; readonly reason?: string }
	| { readonly kind: "closed"; readonly code?: number; readonly reason?: string }
	| {
			readonly kind: "retry";
			readonly attempt: number;
			readonly nextAttempt: number;
			readonly delayMs: number;
			readonly error: unknown;
	  }
	| { readonly kind: "outbound"; readonly fact: WebSocketSessionOutbound }
	| { readonly kind: "error"; readonly error: unknown; readonly attempt?: number }
	| { readonly kind: "exhausted"; readonly attempt: number; readonly error: unknown };

interface WebSocketSessionState {
	active: boolean;
	connected: boolean;
	cleanupInstalled: boolean;
	currentAttempt: number;
	currentSession: WebSocketSessionHandle | undefined;
	sendCancels: Map<number, DriverCancel>;
	liveSends: Map<number, PendingWebSocketOutbound>;
	pendingOutbound: PendingWebSocketOutbound[];
	/** The reconnect delays that wait, each a handle of the graph's timers. */
	timers: Map<number, unknown>;
	/**
	 * Moves on at each start and close: a connection's callbacks act only while it is the one they
	 * began with (R-lifetime@2). A lifetime's end drops the state, and its callbacks see it inactive.
	 */
	generation: number;
	seq: number;
	outboundSeq: number;
}

interface PendingWebSocketOutbound {
	readonly seq: number;
	readonly message: WebSocketSend;
}

function initWebSocketSessionState(ctx: Ctx, clock: Timers): WebSocketSessionState {
	let state = ctx.state.get<WebSocketSessionState>();
	if (state === undefined) {
		state = {
			active: true,
			connected: false,
			cleanupInstalled: false,
			currentAttempt: 0,
			currentSession: undefined,
			sendCancels: new Map(),
			liveSends: new Map(),
			pendingOutbound: [],
			timers: new Map(),
			generation: 0,
			seq: 0,
			outboundSeq: 0,
		};
		ctx.state.set(state);
	}
	state.active = true;
	if (!state.cleanupInstalled) {
		state.cleanupInstalled = true;
		ctx.signal.addEventListener(
			"abort",
			() => {
				const sendCancels = [...state.sendCancels.values()];
				const timers = [...state.timers.values()];
				const session = state.currentSession;
				state.active = false;
				state.cleanupInstalled = false;
				state.connected = false;
				state.currentAttempt = 0;
				state.currentSession = undefined;
				state.sendCancels.clear();
				state.liveSends.clear();
				state.pendingOutbound = [];
				state.timers.clear();
				for (const cancel of sendCancels) runCancel(cancel);
				for (const timer of timers) clock.clear(timer);
				session?.cancel();
			},
			{ once: true },
		);
	}
	return state;
}

function closeWebSocketSessionState(
	state: WebSocketSessionState,
	clock: Timers,
	driverAction: "cancel" | "none" = "cancel",
): {
	readonly canceled: PendingWebSocketOutbound[];
	readonly session: WebSocketSessionHandle | undefined;
} {
	const session = state.currentSession;
	const timers = [...state.timers.values()];
	const sendCancels = [...state.sendCancels.values()];
	const canceled = [...state.pendingOutbound, ...state.liveSends.values()];
	state.generation += 1;
	state.connected = false;
	state.currentAttempt = 0;
	state.currentSession = undefined;
	state.timers.clear();
	state.sendCancels.clear();
	state.pendingOutbound = [];
	state.liveSends.clear();
	for (const timer of timers) clock.clear(timer);
	for (const cancelSend of sendCancels) runCancel(cancelSend);
	if (driverAction === "cancel") session?.cancel();
	return { canceled, session };
}

function cancelRetryTimers(state: WebSocketSessionState, clock: Timers): void {
	for (const timer of state.timers.values()) clock.clear(timer);
	state.timers.clear();
}

function cleanupWebSocketConnection(
	state: WebSocketSessionState,
	driverAction: "cancel" | "none" = "cancel",
): PendingWebSocketOutbound[] {
	const session = state.currentSession;
	const sendCancels = [...state.sendCancels.values()];
	const canceled = [...state.liveSends.values()];
	state.connected = false;
	state.currentAttempt = 0;
	state.currentSession = undefined;
	state.sendCancels.clear();
	state.liveSends.clear();
	for (const cancelSend of sendCancels) runCancel(cancelSend);
	if (driverAction === "cancel") session?.cancel();
	return canceled;
}

function normalizeWebSocketSessionSendPolicy(
	policy: WebSocketSessionSendPolicy | undefined,
): { readonly kind: "reject" } | { readonly kind: "buffer"; readonly maxPending: number } {
	if (policy?.kind !== "buffer") return { kind: "reject" };
	if (!Number.isFinite(policy.maxPending) || policy.maxPending < 1) {
		throw new Error("webSocketSession: buffer sendPolicy requires finite maxPending >= 1");
	}
	return { kind: "buffer", maxPending: Math.floor(policy.maxPending) };
}

function webSocketSessionEventNode(
	graph: Graph,
	command: Node<WebSocketSessionCommand>,
	request: WebSocketRequest,
	name: string,
	policy: RetryPolicy,
	sendPolicy: ReturnType<typeof normalizeWebSocketSessionSendPolicy>,
): Node<WebSocketSessionEvent> {
	// The graph's timers (graphrefly:D832, graphrefly-ts:D197): a reconnect's delay runs on them.
	const { timers: clock } = hostOfGraph(graph);
	const events = graph.node<WebSocketSessionEvent>(
		[command],
		(ctx) => {
			const state = initWebSocketSessionState(ctx, clock);
			// The events of this run go out as one array when it returns; driver callbacks and retry
			// timers that fire after the run send theirs as they come.
			const events: WebSocketSessionEvent[] = [];
			let running = true;
			const emitEvent = (event: WebSocketSessionEvent) => {
				if (running) events.push(event);
				else ctx.down([["DATA", event]]);
			};

			const emitOutbound = (fact: WebSocketSessionOutbound) => {
				emitEvent({ kind: "outbound", fact });
			};

			const emitOutboundCanceled = (
				items: readonly PendingWebSocketOutbound[],
				reason: unknown,
			) => {
				for (const item of items) {
					emitOutbound({
						kind: "canceled",
						seq: item.seq,
						message: item.message,
						reason,
					});
				}
			};

			const emitOutboundRejected = (items: readonly PendingWebSocketOutbound[], error: unknown) => {
				const payload = errorPayload(error);
				for (const item of items) {
					emitOutbound({
						kind: "rejected",
						seq: item.seq,
						message: item.message,
						error: payload,
					});
				}
			};

			const retryOrExhaust = (generation: number, attempt: number, error: unknown) => {
				const payload = errorPayload(error);
				const canceled = cleanupWebSocketConnection(state);
				emitOutboundCanceled(canceled, `${name}: connection cleanup`);
				// A start, close or end of the lifetime made while the notices went out ends this one.
				if (!state.active || state.generation !== generation) return;
				if (shouldRetry(policy, attempt)) {
					const nextAttempt = attempt + 1;
					const delayMs = nextRetryDelayMs(policy, nextAttempt) ?? 0;
					// Held before the event goes out, so a close made while it is delivered clears it.
					const timerId = state.seq++;
					const timer = clock.set(() => {
						state.timers.delete(timerId);
						if (!state.active) return;
						start(nextAttempt);
					}, delayMs);
					state.timers.set(timerId, timer);
					emitEvent({
						kind: "retry",
						attempt,
						nextAttempt,
						delayMs,
						error: payload,
					});
				} else {
					// The queue is taken before its notices, so a start or a send made in one stays the
					// next session's.
					const pending = state.pendingOutbound;
					state.pendingOutbound = [];
					emitOutboundRejected(pending, payload);
					if (!state.active || state.generation !== generation) return;
					emitEvent({ kind: "exhausted", attempt, error: payload });
				}
			};

			const start = (attempt: number) => {
				if (
					!state.active ||
					state.connected ||
					state.currentAttempt !== 0 ||
					state.timers.size > 0
				) {
					return;
				}
				const driver = environmentOfGraph(graph).webSocketDriver();
				state.currentAttempt = attempt;
				state.generation += 1;
				const generation = state.generation;
				// Whether this connection is still the session's: each notice below may start, close or
				// end it.
				const live = () => state.active && state.generation === generation;
				emitEvent({
					kind: "attempt",
					attempt,
					maxAttempts: policy.maxAttempts,
				});
				if (!live()) return;
				const connectSession = driver?.connectSession;
				if (connectSession === undefined) {
					retryOrExhaust(generation, attempt, `${name}: missing WebSocket session capability`);
					return;
				}
				// Whether its connection is the session's and has not ended.
				const current = () => live() && state.currentAttempt === attempt;
				// One that opens inside connectSession is open for the session once the handle it sends
				// through is held. Its open, and the messages after it, wait here until then, and a send
				// made meanwhile is one made before the open. One that ends first was never open; its
				// messages go out before its end does.
				let openedEarly = false;
				const early: WebSocketSessionInbound[] = [];
				const emitEarly = () => {
					while (early.length > 0 && live())
						emitEvent({ kind: "message", message: early.shift() as WebSocketSessionInbound });
				};
				const opened = (session: WebSocketSessionHandle) => {
					state.connected = true;
					emitEvent({ kind: "open", attempt });
					emitEarly();
					if (sameConnection(generation, session)) flushPending(generation);
				};
				let session: WebSocketSessionHandle | undefined;
				try {
					session = connectSession.call(driver, request, (event) => {
						if (!current()) return;
						const held = state.currentSession;
						const ws = event.kind === "event" ? event.event : undefined;
						if (ws?.kind === "open") {
							if (held === undefined) openedEarly = true;
							else opened(held);
							return;
						}
						if (ws?.kind === "text" || ws?.kind === "binary") {
							if (early.length > 0 || (openedEarly && held === undefined)) early.push(ws);
							else emitEvent({ kind: "message", message: ws });
							return;
						}
						emitEarly();
						if (!current()) return;
						if (ws?.kind === "close") {
							const normalClose = ws.code === 1000;
							const canceled = cleanupWebSocketConnection(state);
							emitOutboundCanceled(canceled, `${name}: session closed`);
							if (!live()) return;
							// No reconnect follows a normal close, so the queue ends with it. It is taken before
							// the notice: what is sent in that stays the next session's.
							const pending = normalClose ? state.pendingOutbound : [];
							if (normalClose) state.pendingOutbound = [];
							emitEvent({
								kind: "closed",
								code: ws.code,
								reason: ws.reason,
							});
							emitOutboundCanceled(pending, `${name}: session closed`);
							if (!live()) return;
							if (!normalClose) {
								retryOrExhaust(generation, attempt, {
									kind: "close",
									code: ws.code,
									reason: ws.reason,
								});
							}
						} else if (event.kind === "error") {
							retryOrExhaust(generation, attempt, event.error);
						} else if (event.kind === "complete") {
							retryOrExhaust(generation, attempt, `${name}: connection completed`);
						}
					});
				} catch (error) {
					emitEarly();
					if (current()) retryOrExhaust(generation, attempt, error);
					return;
				}
				if (session === undefined) {
					emitEarly();
					if (current())
						retryOrExhaust(generation, attempt, `${name}: missing WebSocket session capability`);
					return;
				}
				if (!current()) {
					session.cancel();
					return;
				}
				state.currentSession = session;
				if (openedEarly) opened(session);
			};

			// A send belongs to the connection it was made on: a start, a close or the end of the lifetime
			// made inside one of its notices ends what it still had to do (R-lifetime@2).
			const sameConnection = (generation: number, session: WebSocketSessionHandle) =>
				state.active && state.generation === generation && state.currentSession === session;

			function sendNow(item: PendingWebSocketOutbound): void {
				const session = state.currentSession;
				if (!state.connected || session === undefined) {
					emitOutbound({
						kind: "rejected",
						seq: item.seq,
						message: item.message,
						error: `${name}: session is not open`,
					});
					emitEvent({
						kind: "error",
						error: `${name}: session is not open`,
					});
					return;
				}
				const generation = state.generation;
				const sendId = state.seq++;
				state.liveSends.set(sendId, item);
				emitOutbound({ kind: "sending", seq: item.seq, message: item.message });
				// A close made in that notice canceled the send; one made by the end of the lifetime
				// leaves it to the lifetime's cleanup.
				if (!sameConnection(generation, session) || !state.liveSends.has(sendId)) return;
				let done = false;
				// The send ends once: with the driver's first answer, or with what its call threw, unless the
				// connection's end has ended it already; an answer after that is none, and the send is still
				// the driver's to cancel.
				const finish = (result: DriverResult<WebSocketSendResult>) => {
					if (!state.active || !state.liveSends.delete(sendId)) return;
					done = true;
					state.sendCancels.delete(sendId);
					if (result.ok) {
						emitOutbound({ kind: "sent", seq: item.seq, message: item.message });
						if (!sameConnection(generation, session)) return;
						emitEvent({ kind: "sent", message: item.message });
					} else {
						const payload = errorPayload(result.error);
						emitOutbound({
							kind: "rejected",
							seq: item.seq,
							message: item.message,
							error: payload,
						});
						if (!sameConnection(generation, session)) return;
						emitEvent({ kind: "error", error: payload });
					}
				};
				let cancel: DriverCancel | undefined;
				try {
					cancel = session.send(item.message, finish);
				} catch (error) {
					finish({ ok: false, error });
					return;
				}
				if (cancel === undefined) return;
				if (state.active && state.liveSends.has(sendId)) state.sendCancels.set(sendId, cancel);
				// Its connection ended during the call, before it gave this function: it is run now.
				else if (!done || !state.active) runCancel(cancel);
			}

			// The queue is the connection's that opened: what a start, a close or the end of the lifetime
			// made during its sends leaves unsent is canceled, not sent on the next connection.
			function flushPending(generation: number): void {
				const pending = state.pendingOutbound;
				state.pendingOutbound = [];
				const session = state.currentSession;
				for (let index = 0; index < pending.length; index++) {
					const item = pending[index];
					if (
						!state.connected ||
						session === undefined ||
						state.generation !== generation ||
						state.currentSession !== session
					) {
						if (state.active) emitOutboundCanceled(pending.slice(index), `${name}: session closed`);
						return;
					}
					sendNow(item);
				}
			}

			const send = (message: WebSocketSend) => {
				const item = { seq: state.outboundSeq++, message } satisfies PendingWebSocketOutbound;
				if (state.connected) {
					sendNow(item);
					return;
				}
				if (sendPolicy.kind === "buffer") {
					if (state.pendingOutbound.length >= sendPolicy.maxPending) {
						emitOutbound({
							kind: "rejected",
							seq: item.seq,
							message,
							error: `${name}: outbound buffer full`,
						});
						emitEvent({
							kind: "error",
							error: `${name}: outbound buffer full`,
						});
						return;
					}
					state.pendingOutbound.push(item);
					emitOutbound({ kind: "queued", seq: item.seq, message });
					return;
				}
				emitOutbound({
					kind: "rejected",
					seq: item.seq,
					message,
					error: `${name}: session is not open`,
				});
				emitEvent({
					kind: "error",
					error: `${name}: session is not open`,
				});
			};

			try {
				for (const raw of ctx.deps[0].waves.flat()) {
					const commandValue = raw as WebSocketSessionCommand;
					if (commandValue.kind === "start") start(1);
					else if (commandValue.kind === "send") send(commandValue.message);
					else {
						cancelRetryTimers(state, clock);
						emitEvent({
							kind: "closing",
							code: commandValue.code,
							reason: commandValue.reason,
						});
						const { canceled, session } = closeWebSocketSessionState(state, clock, "none");
						emitOutboundCanceled(canceled, `${name}: session closed`);
						session?.close(commandValue.code, commandValue.reason);
						emitEvent({
							kind: "closed",
							code: commandValue.code,
							reason: commandValue.reason,
						});
					}
				}
			} finally {
				running = false;
			}
			ctx.down(events.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/events`, factory: "webSocketSessionEvents" },
	);
	// The session is a live connection, outside the graph (graphrefly-ts:D216 (2)).
	markNotRestorable(events as Node<unknown>, CHECKPOINT_REFUSAL.liveConnection);
	return events;
}

function webSocketSessionNodes(
	graph: Graph,
	command: StateNode<WebSocketSessionCommand>,
	events: Node<WebSocketSessionEvent>,
	name: string,
	policy: RetryPolicy,
): WebSocketSessionBundle {
	const inbound = graph.node<WebSocketSessionInbound>(
		[events],
		(ctx) => {
			const values: WebSocketSessionInbound[] = [];
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if (event.kind === "message") values.push(event.message);
			}
			ctx.down(values.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/inbound`, factory: "webSocketSessionInbound" },
	);
	const lifecycle = graph.node<WebSocketSessionLifecycle>(
		[events],
		(ctx) => {
			const values: WebSocketSessionLifecycle[] = [];
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if (event.kind === "attempt") {
					values.push({
						kind: "starting",
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
					});
				} else if (event.kind === "open") {
					values.push({ kind: "open", attempt: event.attempt });
				} else if (event.kind === "sent") {
					values.push({ kind: "sent", message: event.message });
				} else if (event.kind === "closing" || event.kind === "closed") {
					values.push(event);
				} else if (event.kind === "retry") {
					values.push({
						kind: "retrying",
						attempt: event.attempt,
						nextAttempt: event.nextAttempt,
						delayMs: event.delayMs,
						error: event.error,
					});
				} else if (event.kind === "exhausted") {
					values.push(event);
				}
			}
			ctx.down(values.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/lifecycle`, factory: "webSocketSessionLifecycle" },
	);
	const outbound = graph.node<WebSocketSessionOutbound>(
		[events],
		(ctx) => {
			const values: WebSocketSessionOutbound[] = [];
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if (event.kind === "outbound") values.push(event.fact);
			}
			ctx.down(values.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/outbound`, factory: "webSocketSessionOutbound" },
	);
	const status = graph.node<WebSocketSessionStatus>(
		[events],
		(ctx) => {
			let next =
				ctx.state.get<WebSocketSessionStatus>() ??
				({
					state: "idle",
					attempt: 0,
					maxAttempts: policy.maxAttempts,
					sent: 0,
					received: 0,
					errors: 0,
				} satisfies WebSocketSessionStatus);
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if (event.kind === "attempt") {
					next = {
						...next,
						state: "connecting",
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						lastDelayMs: undefined,
					};
				} else if (event.kind === "open") {
					next = { ...next, state: "open", attempt: event.attempt, lastDelayMs: undefined };
				} else if (event.kind === "message") {
					next = { ...next, received: next.received + 1 };
				} else if (event.kind === "sent") {
					next = { ...next, sent: next.sent + 1 };
				} else if (event.kind === "closing") {
					next = { ...next, state: "closing" };
				} else if (event.kind === "closed") {
					next = { ...next, state: "closed" };
				} else if (event.kind === "retry") {
					next = {
						...next,
						state: "waiting",
						attempt: event.attempt,
						errors: next.errors + 1,
						lastDelayMs: event.delayMs,
					};
				} else if (event.kind === "error") {
					next = {
						...next,
						state: "errored",
						attempt: event.attempt ?? next.attempt,
						errors: next.errors + 1,
					};
				} else if (event.kind === "exhausted") {
					next = {
						...next,
						state: "exhausted",
						attempt: event.attempt,
						errors: next.errors + 1,
					};
				}
			}
			ctx.state.set(next);
			ctx.down([["DATA", next]]);
		},
		{ name: `${name}/status`, factory: "webSocketSessionStatus" },
	);
	const errors = graph.node<unknown>(
		[events],
		(ctx) => {
			const values: unknown[] = [];
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if ("error" in event) values.push(event.error);
			}
			ctx.down(values.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/errors`, factory: "webSocketSessionErrors" },
	);
	const attempts = graph.node<number>(
		[events],
		(ctx) => {
			const values: number[] = [];
			for (const raw of ctx.deps[0].waves.flat()) {
				const event = raw as WebSocketSessionEvent;
				if (event.kind === "attempt") values.push(event.attempt);
			}
			ctx.down(values.map((v) => ["DATA", v] as const));
		},
		{ name: `${name}/attempts`, factory: "webSocketSessionAttempts" },
	);
	return {
		command,
		inbound,
		lifecycle,
		outbound,
		status,
		errors,
		attempts,
		start: () => command.set({ kind: "start" }),
		send: (message) =>
			command.set({
				kind: "send",
				message:
					typeof message === "string" || message instanceof Uint8Array
						? { data: message }
						: message,
			}),
		close: (code, reason) => command.set({ kind: "close", code, reason }),
	};
}

/**
 * Create a graph-visible D133 WebSocket SessionBundle.
 *
 * The convenience start/send/close methods publish command facts only; hidden
 * session state is driven by the command node and graph-local EnvironmentDrivers.
 * @param graph - Graph that owns the created nodes or projector.
 * @param request - Request value to lower, route, or record.
 * @param opts - Options that configure the helper.
 * @returns A `WebSocketSessionBundle` value.
 * @category adapters
 * @example
 * ```ts
 * import { webSocketSession } from "@graphrefly/ts/adapters";
 * ```
 */
export function webSocketSession(
	graph: Graph,
	request: WebSocketRequest,
	opts: WebSocketSessionOptions = {},
): WebSocketSessionBundle {
	const name = moduleName(graph, opts.name, "webSocketSession");
	const policy = opts.retry ?? retryPolicy();
	const sendPolicy = normalizeWebSocketSessionSendPolicy(opts.sendPolicy);
	const command = graph.node<WebSocketSessionCommand>([], null, {
		name: `${name}/command`,
		factory: "webSocketSessionCommand",
	});
	const events = webSocketSessionEventNode(graph, command, request, name, policy, sendPolicy);
	return webSocketSessionNodes(graph, command, events, name, policy);
}
