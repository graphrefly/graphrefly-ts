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
	HttpResponse,
	ProcessResult,
	WebSocketRequest,
	WebSocketSendResult,
} from "../graph/environment.js";
import { environmentOfGraph, type Graph, hostOfGraph } from "../graph/graph.js";
import { nextRetryDelayMs, retryPolicy, shouldRetry } from "../graph/resilience.js";
import type { Timers } from "../graph/timers.js";
import type { Node } from "../node/node.js";
import { errorPayload, type Message } from "../protocol/messages.js";
import type {
	HttpRequestOf,
	OutboundAdapterOptions,
	OutboundBundle,
	OutboundEvent,
	OutboundStatus,
	ProcessCommandOf,
	WebSocketSendOf,
} from "./environment-types.js";

interface SendState {
	seq: number;
	cancels: Map<number, DriverCancel>;
	/** The retry delays that wait, each a handle of the graph's timers. */
	timers: Map<number, unknown>;
	active: boolean;
	cleanupInstalled: boolean;
}

function assertSourceLocal<T>(source: Node<T>): Node<T> {
	return source;
}

function initSendState(ctx: Ctx, timers: Timers): SendState {
	let state = ctx.state.get<SendState>();
	if (state === undefined) {
		state = {
			seq: 0,
			cancels: new Map(),
			timers: new Map(),
			active: true,
			cleanupInstalled: false,
		};
		ctx.state.set(state);
	}
	state.active = true;
	if (!state.cleanupInstalled) {
		state.cleanupInstalled = true;
		ctx.signal.addEventListener(
			"abort",
			() => {
				state.active = false;
				state.cleanupInstalled = false;
				for (const cancel of state.cancels.values()) runCancel(cancel);
				for (const timer of state.timers.values()) timers.clear(timer);
				state.cancels.clear();
				state.timers.clear();
			},
			{ once: true },
		);
	}
	return state;
}

export function runCancel(cancel: DriverCancel): void {
	try {
		cancel();
	} catch {
		// Driver cancellation is best-effort and must not hide graph-visible outcomes.
	}
}

function outboundNodes<TValue, TResult>(
	graph: Graph,
	events: Node<OutboundEvent<TValue, TResult>>,
	name: string,
): OutboundBundle<TValue, TResult> {
	const status = graph.node<OutboundStatus>(
		[events],
		(ctx) => {
			const current =
				ctx.state.get<OutboundStatus>() ??
				({ state: "idle", inFlight: 0, attempt: 0, sent: 0, failed: 0 } satisfies OutboundStatus);
			let next = current;
			for (const event of ctx.deps[0].waves.flat()) {
				next = reduceStatus(next, event as OutboundEvent<TValue, TResult>);
			}
			ctx.state.set(next);
			ctx.down([["DATA", next]]);
			const error = depError(ctx);
			if (error !== undefined) ctx.down([error]);
		},
		{ name: `${name}/status`, factory: "outboundStatus", error: "manual" },
	);
	const attempts = graph.node<number>(
		[events],
		(ctx) => {
			const out: Message[] = [];
			for (const event of ctx.deps[0].waves.flat()) {
				const typed = event as OutboundEvent<TValue, TResult>;
				if ("attempt" in typed) out.push(["DATA", typed.attempt]);
			}
			const error = depError(ctx);
			if (error !== undefined) out.push(error);
			ctx.down(out);
		},
		{ name: `${name}/attempts`, factory: "outboundAttempts", error: "manual" },
	);
	const errors = graph.node<unknown>(
		[events],
		(ctx) => {
			const out: Message[] = [];
			for (const event of ctx.deps[0].waves.flat()) {
				const typed = event as OutboundEvent<TValue, TResult>;
				if ("error" in typed) out.push(["DATA", typed.error]);
			}
			const error = depError(ctx);
			if (error !== undefined) out.push(error);
			ctx.down(out);
		},
		{ name: `${name}/errors`, factory: "outboundErrors", error: "manual" },
	);
	return { events, status, attempts, errors };
}

/**
 * The ledgers record the events that came with the outbound node's ERROR in the same wave before
 * ending with it: under the auto ERROR policy a dependency's ERROR would end them without running
 * (R-terminals), dropping the final "exhausted" event. This returns the dependency's ERROR to send
 * last, after those events.
 */
function depError(ctx: Ctx): Message | undefined {
	const t = ctx.deps[0].terminal;
	return t?.kind === "error" ? ["ERROR", t.error] : undefined;
}

function reduceStatus<TValue, TResult>(
	current: OutboundStatus,
	event: OutboundEvent<TValue, TResult>,
): OutboundStatus {
	switch (event.kind) {
		case "attempt":
			return {
				...current,
				state: "running",
				inFlight: current.inFlight + 1,
				attempt: event.attempt,
			};
		case "retry":
			return {
				...current,
				state: "waiting",
				inFlight: Math.max(0, current.inFlight - 1),
				attempt: event.attempt,
				lastDelayMs: event.delayMs,
			};
		case "sent":
			return {
				...current,
				state: "succeeded",
				inFlight: Math.max(0, current.inFlight - 1),
				attempt: event.attempt,
				sent: current.sent + 1,
				lastDelayMs: undefined,
			};
		case "failed":
			return {
				...current,
				state: "failed",
				inFlight: Math.max(0, current.inFlight - 1),
				attempt: event.attempt,
				failed: current.failed + 1,
			};
		case "exhausted":
			return {
				...current,
				state: "exhausted",
				inFlight: Math.max(0, current.inFlight - 1),
				attempt: event.attempt,
				failed: current.failed + 1,
			};
		case "upstream-complete":
			return { ...current, state: "completed" };
		case "upstream-error":
			return { ...current, state: "failed", failed: current.failed + 1 };
	}
}

function outboundNode<TValue, TResult>(
	graph: Graph,
	source: Node<TValue>,
	name: string,
	send: (
		ctx: Ctx,
		value: TValue,
		callback: (result: { ok: true; value: TResult } | { ok: false; error: unknown }) => void,
	) => DriverCancel | undefined,
	opts: OutboundAdapterOptions,
): Node<OutboundEvent<TValue, TResult>> {
	const policy = opts.retry ?? retryPolicy();
	// The graph's timers (graphrefly:D832, graphrefly-ts:D197): a retry's delay runs on them.
	const { timers } = hostOfGraph(graph);
	const events = graph.node<OutboundEvent<TValue, TResult>>(
		[assertSourceLocal(source)],
		(ctx) => {
			const state = initSendState(ctx, timers);
			const start = (value: TValue, attempt: number) => {
				if (!state.active) return;
				const id = state.seq++;
				ctx.down([
					["DATA", { kind: "attempt", value, attempt } satisfies OutboundEvent<TValue, TResult>],
				]);
				// The last subscriber may leave while the attempt event is delivered (R-lifetime@2).
				if (!state.active) return;
				const failTerminal = (error: unknown) => {
					const payload = errorPayload(error);
					ctx.down([
						[
							"DATA",
							{ kind: "exhausted", value, attempt, error: payload } satisfies OutboundEvent<
								TValue,
								TResult
							>,
						],
					]);
					ctx.down([["ERROR", payload]]);
				};
				let cancel: DriverCancel | undefined;
				let done = false;
				try {
					cancel = send(ctx, value, (result) => {
						if (done || !state.active) return;
						done = true;
						state.cancels.delete(id);
						if (result.ok) {
							ctx.down([
								[
									"DATA",
									{ kind: "sent", value, attempt, result: result.value } satisfies OutboundEvent<
										TValue,
										TResult
									>,
								],
							]);
							return;
						}
						if (shouldRetry(policy, attempt)) {
							const nextAttempt = attempt + 1;
							const delayMs = nextRetryDelayMs(policy, nextAttempt) ?? 0;
							// Held before the event goes out, so a lifetime that ends while it is delivered
							// clears it (R-lifetime@2).
							const timer = timers.set(() => {
								state.timers.delete(id);
								if (!state.active) return;
								start(value, nextAttempt);
							}, delayMs);
							state.timers.set(id, timer);
							ctx.down([
								[
									"DATA",
									{
										kind: "retry",
										value,
										attempt,
										delayMs,
										error: errorPayload(result.error),
									} satisfies OutboundEvent<TValue, TResult>,
								],
							]);
						} else {
							ctx.down([
								[
									"DATA",
									{
										kind: "exhausted",
										value,
										attempt,
										error: errorPayload(result.error),
									} satisfies OutboundEvent<TValue, TResult>,
								],
							]);
						}
					});
				} catch (error) {
					if (!done) {
						done = true;
						state.cancels.delete(id);
						failTerminal(error);
					}
					return;
				}
				// A lifetime that ended during the call, its mapping included, takes no event.
				if (!state.active) {
					if (cancel !== undefined) runCancel(cancel);
					return;
				}
				if (cancel === undefined) {
					if (!done) {
						done = true;
						failTerminal(`${name}: missing environment driver capability`);
					}
					return;
				}
				if (!done) state.cancels.set(id, cancel);
			};
			for (const value of ctx.deps[0].waves.flat()) start(value as TValue, 1);
			const terminal = ctx.deps[0].terminal;
			if (terminal?.kind === "complete") {
				ctx.down([
					["DATA", { kind: "upstream-complete" } satisfies OutboundEvent<TValue, TResult>],
				]);
			} else if (terminal?.kind === "error") {
				ctx.down([
					[
						"DATA",
						{ kind: "upstream-error", error: terminal.error } satisfies OutboundEvent<
							TValue,
							TResult
						>,
					],
				]);
			}
		},
		{ name, factory: name },
	);
	// Each send is a live connection, outside the graph (graphrefly-ts:D216 (2)).
	markNotRestorable(events as Node<unknown>, CHECKPOINT_REFUSAL.liveConnection);
	return events;
}

/**
 * Creates a to HTTP.
 *
 * @param graph - Graph that owns the created nodes or projector.
 * @param source - Source node that provides graph-visible input.
 * @param requestOf - request of value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns The to HTTP result.
 * @category adapters
 * @example
 * ```ts
 * import { toHttp } from "@graphrefly/ts/adapters";
 * ```
 */
export function toHttp<T>(
	graph: Graph,
	source: Node<T>,
	requestOf: HttpRequestOf<T>,
	opts: OutboundAdapterOptions = {},
): OutboundBundle<T, HttpResponse> {
	const name = moduleName(graph, opts.name, "toHttp");
	const events = outboundNode<T, HttpResponse>(
		graph,
		source,
		name,
		(ctx, value, callback) => {
			const request = requestOf(value);
			// The mapping may end the lifetime: then no driver is called (R-lifetime@2).
			if (ctx.signal.aborted) return undefined;
			return environmentOfGraph(graph).httpDriver()?.request(request, callback);
		},
		opts,
	);
	return outboundNodes(graph, events, name);
}

/**
 * Creates a to process.
 *
 * @param graph - Graph that owns the created nodes or projector.
 * @param source - Source node that provides graph-visible input.
 * @param commandOf - command of value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns The to process result.
 * @category adapters
 * @example
 * ```ts
 * import { toProcess } from "@graphrefly/ts/adapters";
 * ```
 */
export function toProcess<T>(
	graph: Graph,
	source: Node<T>,
	commandOf: ProcessCommandOf<T>,
	opts: OutboundAdapterOptions = {},
): OutboundBundle<T, ProcessResult> {
	const name = moduleName(graph, opts.name, "toProcess");
	const events = outboundNode<T, ProcessResult>(
		graph,
		source,
		name,
		(ctx, value, callback) => {
			const command = commandOf(value);
			// The mapping may end the lifetime: then no driver is called (R-lifetime@2).
			if (ctx.signal.aborted) return undefined;
			return environmentOfGraph(graph).processDriver()?.run(command, callback);
		},
		opts,
	);
	return outboundNodes(graph, events, name);
}

/**
 * Creates a to web socket.
 *
 * @param graph - Graph that owns the created nodes or projector.
 * @param source - Source node that provides graph-visible input.
 * @param request - Request value to lower, route, or record.
 * @param sendOf - send of value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns The to web socket result.
 * @category adapters
 * @example
 * ```ts
 * import { toWebSocket } from "@graphrefly/ts/adapters";
 * ```
 */
export function toWebSocket<T>(
	graph: Graph,
	source: Node<T>,
	request: WebSocketRequest,
	sendOf: WebSocketSendOf<T>,
	opts: OutboundAdapterOptions = {},
): OutboundBundle<T, WebSocketSendResult> {
	const name = moduleName(graph, opts.name, "toWebSocket");
	const events = outboundNode<T, WebSocketSendResult>(
		graph,
		source,
		name,
		(ctx, value, callback) => {
			// A driver that cannot send is refused before the mapping runs.
			const driver = environmentOfGraph(graph).webSocketDriver();
			const send = driver?.send;
			if (!send) return undefined;
			const message = sendOf(value);
			// The mapping may end the lifetime: then no driver is called (R-lifetime@2).
			if (ctx.signal.aborted) return undefined;
			return send.call(driver, request, message, callback);
		},
		opts,
	);
	return outboundNodes(graph, events, name);
}
