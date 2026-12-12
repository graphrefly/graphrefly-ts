/**
 * Codex's second re-review of 2026-12-09, item 3: a connection's callbacks act only for the session
 * or lifetime that started it. A start, a close or the last subscriber leaving inside one of its
 * notices ends it; what the callback still had to do (clean up, retry, call the driver) is not done
 * for the session that follows (R-lifetime@2).
 */
import { describe, expect, it } from "vitest";
import { toHttp, toProcess, toWebSocket, webSocketSession } from "../adapters/index.js";
import {
	type DriverResult,
	EnvironmentDrivers,
	type HttpResponse,
	type WebSocketDriverEvent,
	type WebSocketRequest,
	type WebSocketSend,
	type WebSocketSendResult,
	type WebSocketSessionHandle,
} from "../graph/environment.js";
import { graph } from "../graph/graph.js";
import { retryPolicy } from "../graph/resilience.js";
import { manualClock } from "./helpers/manual-clock.js";

interface FakeConnection {
	readonly emit: (event: WebSocketDriverEvent) => void;
	canceled: boolean;
}

/** A WebSocket driver whose connections answer only when the test says. */
function sessionUnderTest() {
	const connections: FakeConnection[] = [];
	const websocket = {
		connect: (): never => {
			throw new Error("webSocketSession does not call connect");
		},
		connectSession(_request: WebSocketRequest, callback: (event: WebSocketDriverEvent) => void) {
			const connection: FakeConnection = { emit: callback, canceled: false };
			connections.push(connection);
			return {
				// A send that never answers.
				send() {
					return () => {};
				},
				close() {},
				cancel() {
					connection.canceled = true;
				},
			} satisfies WebSocketSessionHandle;
		},
	};
	const clock = manualClock();
	const g = graph({ timers: clock.timers, environment: new EnvironmentDrivers({ websocket }) });
	const bundle = webSocketSession(
		g,
		{ url: "ws://example.test/socket" },
		{ name: "session", retry: retryPolicy(3, { kind: "constant", delayMs: 10 }) },
	);
	const open = (index: number) =>
		connections[index]?.emit({ kind: "event", event: { kind: "open" } });
	const abnormalClose = (index: number) =>
		connections[index]?.emit({ kind: "event", event: { kind: "close", code: 1006, reason: "" } });
	return { clock, bundle, connections, open, abnormalClose };
}

describe("a WebSocket session's old connection does not act on the session after it (re-review 2 item 3)", () => {
	it("a close inside the closed callback of an abnormal close leaves no timer and no second connect", () => {
		const s = sessionUnderTest();
		const kinds: string[] = [];
		let closedOnce = false;
		const stop = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) {
				if (m[0] !== "DATA") continue;
				const kind = (m[1] as { kind: string }).kind;
				kinds.push(kind);
				if (kind === "closed" && !closedOnce) {
					closedOnce = true;
					s.bundle.close();
				}
			}
		});
		s.bundle.start();
		s.open(0);
		s.abnormalClose(0);
		expect(kinds).toEqual(["starting", "open", "closed", "closing", "closed"]);
		expect(s.clock.running).toBe(0);
		s.clock.advance(10);
		expect(s.connections).toHaveLength(1);
		stop();
	});

	it("the last subscriber leaving inside that closed callback leaves no timer", () => {
		const s = sessionUnderTest();
		let stop: (() => void) | undefined;
		stop = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "closed") {
					stop?.();
					stop = undefined;
				}
		});
		s.bundle.start();
		s.open(0);
		s.abnormalClose(0);
		expect(stop).toBeUndefined();
		expect(s.clock.running).toBe(0);
		s.clock.advance(10);
		expect(s.connections).toHaveLength(1);
	});

	it("a start inside that closed callback keeps the new connection, which the old callback does not cancel", () => {
		const s = sessionUnderTest();
		let closedOnce = false;
		const stop = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "closed" && !closedOnce) {
					closedOnce = true;
					s.bundle.start();
				}
		});
		s.bundle.start();
		s.open(0);
		s.abnormalClose(0);
		expect(s.connections).toHaveLength(2);
		expect(s.connections[1]?.canceled).toBe(false);
		expect(s.clock.running).toBe(0);
		s.clock.advance(10);
		expect(s.connections).toHaveLength(2);
		stop();
	});

	it("a close inside the outbound canceled notice of an error does not retry", () => {
		const s = sessionUnderTest();
		const kinds: string[] = [];
		const stopLifecycle = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) if (m[0] === "DATA") kinds.push((m[1] as { kind: string }).kind);
		});
		const stopOutbound = s.bundle.outbound.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "canceled") s.bundle.close();
		});
		s.bundle.start();
		s.open(0);
		s.bundle.send("pending");
		s.connections[0]?.emit({ kind: "error", error: "boom" });
		expect(kinds).not.toContain("retrying");
		expect(s.clock.running).toBe(0);
		s.clock.advance(10);
		expect(s.connections).toHaveLength(1);
		stopLifecycle();
		stopOutbound();
	});

	it("a close inside the starting notice of a reconnect makes no driver call", () => {
		const s = sessionUnderTest();
		let starts = 0;
		const stop = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "starting") {
					starts += 1;
					if (starts === 2) s.bundle.close();
				}
		});
		s.bundle.start();
		s.connections[0]?.emit({ kind: "error", error: "boom" });
		s.clock.advance(10);
		expect(starts).toBe(2);
		expect(s.connections).toHaveLength(1);
		expect(s.clock.running).toBe(0);
		stop();
	});
});

describe("an outbound adapter's retry does not call its driver for an ended lifetime (re-review 2 item 3)", () => {
	type Reply = { ok: true; value: HttpResponse } | { ok: false; error: unknown };

	it("the last subscriber leaving inside a retry's attempt event makes no driver call", () => {
		const calls: Array<(result: Reply) => void> = [];
		const http = {
			request(_request: unknown, callback: (result: Reply) => void) {
				calls.push(callback);
				return () => {};
			},
		};
		const clock = manualClock();
		const g = graph({ timers: clock.timers, environment: new EnvironmentDrivers({ http }) });
		const source = g.node<string>([], null, { name: "source" });
		const bundle = toHttp(g, source, (value) => ({ method: "POST", url: "/events", body: value }), {
			name: "egress",
			retry: retryPolicy(2, { kind: "constant", delayMs: 10 }),
		});
		let stop: (() => void) | undefined;
		stop = bundle.events.subscribe((wave) => {
			for (const m of wave) {
				if (m[0] !== "DATA") continue;
				const event = m[1] as { kind: string; attempt?: number };
				if (event.kind === "attempt" && event.attempt === 2) {
					stop?.();
					stop = undefined;
				}
			}
		});
		source.set("alpha");
		calls[0]?.({ ok: false, error: "down" });
		clock.advance(10);
		expect(stop).toBeUndefined();
		expect(calls).toHaveLength(1);
	});
});

// Codex's third re-review of 2026-12-09, item C: a mapping that ends the lifetime makes no driver call.
describe("an outbound adapter calls no driver once its mapping ended the lifetime (re-review 3 item C)", () => {
	type Reply = { ok: false; error: unknown };
	/** Runs one adapter: its first call fails, and its mapping ends the lifetime on the retry. */
	const run = (adapter: "http" | "process" | "websocket"): { calls: number; stopped: boolean } => {
		const replies: Array<(result: Reply) => void> = [];
		const record = (callback: (result: Reply) => void) => {
			replies.push(callback);
			return () => {};
		};
		const environment = new EnvironmentDrivers({
			http: { request: (_request: unknown, callback: (result: Reply) => void) => record(callback) },
			process: { run: (_command: unknown, callback: (result: Reply) => void) => record(callback) },
			websocket: {
				connect: (): never => {
					throw new Error("not used");
				},
				send: (_request: unknown, _message: unknown, callback: (result: Reply) => void) =>
					record(callback),
			},
		} as never);
		const clock = manualClock();
		const g = graph({ timers: clock.timers, environment });
		const source = g.node<string>([], null, { name: "source" });
		let stop: (() => void) | undefined;
		let mapped = 0;
		// The second mapping, the retry's, makes the last subscriber leave and still gives its value.
		const map = <T>(value: T): T => {
			mapped += 1;
			if (mapped === 2) {
				stop?.();
				stop = undefined;
			}
			return value;
		};
		const opts = { name: "egress", retry: retryPolicy(2, { kind: "constant", delayMs: 10 }) };
		const bundle =
			adapter === "http"
				? toHttp(g, source, (value) => map({ method: "POST", url: "/events", body: value }), opts)
				: adapter === "process"
					? toProcess(g, source, (value) => map({ program: "echo", args: [value] }), opts)
					: toWebSocket(
							g,
							source,
							{ url: "ws://example.test" },
							(value) => map({ data: value }),
							opts,
						);
		stop = bundle.events.subscribe(() => {});
		source.set("alpha");
		replies[0]?.({ ok: false, error: "down" });
		clock.advance(10);
		return { calls: replies.length, stopped: stop === undefined };
	};

	for (const adapter of ["http", "process", "websocket"] as const)
		it(`${adapter}: a mapping that makes the last subscriber leave on a retry calls no driver`, () => {
			expect(run(adapter)).toEqual({ calls: 1, stopped: true });
		});
});

/** A sent message's text. */
const text = (message: unknown) => String((message as { data?: unknown }).data ?? message);

/**
 * A WebSocket driver that logs each driver call by connection, and whose sends answer when the test
 * says. With openAt, connections from that index open inside connectSession.
 */
function loggedSession(opts: { readonly maxAttempts?: number; readonly openAt?: number } = {}) {
	const log: string[] = [];
	const connections: FakeConnection[] = [];
	const sends: ((result: DriverResult<WebSocketSendResult>) => void)[] = [];
	const websocket = {
		connect: (): never => {
			throw new Error("webSocketSession does not call connect");
		},
		connectSession(_request: WebSocketRequest, callback: (event: WebSocketDriverEvent) => void) {
			const index = connections.length + 1;
			const connection: FakeConnection = { emit: callback, canceled: false };
			connections.push(connection);
			log.push(`connect${index}`);
			if (opts.openAt !== undefined && index >= opts.openAt)
				callback({ kind: "event", event: { kind: "open" } });
			return {
				send(message: WebSocketSend, done: (result: DriverResult<WebSocketSendResult>) => void) {
					log.push(`send${index}:${text(message)}`);
					sends.push(done);
					return () => {
						log.push(`cancelSend${index}`);
					};
				},
				close() {
					log.push(`close${index}`);
				},
				cancel() {
					connection.canceled = true;
					log.push(`cancel${index}`);
				},
			} satisfies WebSocketSessionHandle;
		},
	};
	const clock = manualClock();
	const g = graph({ timers: clock.timers, environment: new EnvironmentDrivers({ websocket }) });
	const bundle = webSocketSession(
		g,
		{ url: "ws://example.test/socket" },
		{
			name: "session",
			retry: retryPolicy(opts.maxAttempts ?? 3, { kind: "constant", delayMs: 10 }),
			sendPolicy: { kind: "buffer", maxPending: 5 },
		},
	);
	const outbound: string[] = [];
	/** Subscribes to the outbound facts; react runs on each one. */
	const watchOutbound = (react: (fact: { kind: string; message: unknown }) => void = () => {}) =>
		bundle.outbound.subscribe((wave) => {
			for (const m of wave) {
				if (m[0] !== "DATA") continue;
				const fact = m[1] as { kind: string; message: unknown };
				outbound.push(`${fact.kind}:${text(fact.message)}`);
				react(fact);
			}
		});
	return { bundle, clock, connections, log, outbound, sends, watchOutbound };
}

// Codex's third re-review of 2026-12-09, item B: a closed connection gets no send, its queue does not
// reach the next connection, and its notices do not touch the next session (R-lifetime@2).
describe("a WebSocket session's old sends stay with their connection (re-review 3 item B)", () => {
	it("a close and a start inside a flushed send's sending notice send nothing on either connection", () => {
		const s = loggedSession({ openAt: 2 });
		let once = false;
		const stop = s.watchOutbound((fact) => {
			if (fact.kind === "sending" && !once) {
				once = true;
				s.bundle.close();
				s.bundle.start();
			}
		});
		s.bundle.start();
		s.bundle.send("first");
		s.bundle.send("second");
		s.connections[0]?.emit({ kind: "event", event: { kind: "open" } });
		expect(s.log.filter((entry) => entry.startsWith("send"))).toEqual([]);
		expect(s.outbound).toEqual([
			"queued:first",
			"queued:second",
			"sending:first",
			"canceled:first",
			"canceled:second",
		]);
		stop();
	});

	it("a close inside that sending notice sends nothing", () => {
		const s = loggedSession();
		const stop = s.watchOutbound((fact) => {
			if (fact.kind === "sending") s.bundle.close();
		});
		s.bundle.start();
		s.bundle.send("first");
		s.bundle.send("second");
		s.connections[0]?.emit({ kind: "event", event: { kind: "open" } });
		expect(s.log.filter((entry) => entry.startsWith("send"))).toEqual([]);
		expect(s.outbound).toEqual([
			"queued:first",
			"queued:second",
			"sending:first",
			"canceled:first",
			"canceled:second",
		]);
		stop();
	});

	it("the last subscriber leaving inside that sending notice sends nothing", () => {
		const s = loggedSession();
		let stop: (() => void) | undefined;
		stop = s.watchOutbound((fact) => {
			if (fact.kind === "sending") {
				stop?.();
				stop = undefined;
			}
		});
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit({ kind: "event", event: { kind: "open" } });
		expect(stop).toBeUndefined();
		expect(s.log).toEqual(["connect1", "cancel1"]);
	});

	it("a close, a start and a send inside an exhausted queue's rejected notice keep the new send", () => {
		const s = loggedSession({ maxAttempts: 1 });
		let once = false;
		const stop = s.watchOutbound((fact) => {
			if (fact.kind === "rejected" && !once) {
				once = true;
				s.bundle.close();
				s.bundle.start();
				s.bundle.send("new");
			}
		});
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit({ kind: "error", error: "boom" });
		s.connections[1]?.emit({ kind: "event", event: { kind: "open" } });
		expect(s.outbound).toEqual(["queued:first", "rejected:first", "queued:new", "sending:new"]);
		expect(s.log.filter((entry) => entry.startsWith("send"))).toEqual(["send2:new"]);
		stop();
	});

	it("a close and a start inside a failed send's rejected notice leave the new session connecting", () => {
		const s = loggedSession();
		let once = false;
		const stopOutbound = s.watchOutbound((fact) => {
			if (fact.kind === "rejected" && !once) {
				once = true;
				s.bundle.close();
				s.bundle.start();
			}
		});
		const states: string[] = [];
		const stopStatus = s.bundle.status.subscribe((wave) => {
			for (const m of wave) if (m[0] === "DATA") states.push((m[1] as { state: string }).state);
		});
		s.bundle.start();
		s.connections[0]?.emit({ kind: "event", event: { kind: "open" } });
		s.bundle.send("first");
		s.sends[0]?.({ ok: false, error: "send failed" });
		expect(states.at(-1)).toBe("connecting");
		expect(states).not.toContain("errored");
		stopOutbound();
		stopStatus();
	});

	it("a close and a start inside a send's sent notice tell the new session of no sent message", () => {
		const s = loggedSession();
		let once = false;
		const stopOutbound = s.watchOutbound((fact) => {
			if (fact.kind === "sent" && !once) {
				once = true;
				s.bundle.close();
				s.bundle.start();
			}
		});
		const lifecycle: string[] = [];
		const stopLifecycle = s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) if (m[0] === "DATA") lifecycle.push((m[1] as { kind: string }).kind);
		});
		s.bundle.start();
		s.connections[0]?.emit({ kind: "event", event: { kind: "open" } });
		s.bundle.send("first");
		s.sends[0]?.({ ok: true, value: { sent: true } });
		expect(lifecycle).toEqual(["starting", "open", "closing", "closed", "starting"]);
		stopOutbound();
		stopLifecycle();
	});
});
