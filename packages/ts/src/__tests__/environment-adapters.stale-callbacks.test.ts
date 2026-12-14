/**
 * Codex's second re-review of 2026-12-09, item 3: a connection's callbacks act only for the session
 * or lifetime that started it. A start, a close or the last subscriber leaving inside one of its
 * notices ends it; what the callback still had to do (clean up, retry, call the driver) is not done
 * for the session that follows (R-lifetime@2).
 */
import { describe, expect, it } from "vitest";
import {
	toHttp,
	toProcess,
	toWebSocket,
	type WebSocketSessionSendPolicy,
	webSocketSession,
} from "../adapters/index.js";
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
 * says. With openAt, connections from that index open inside connectSession; connecting and sending
 * run inside the driver's connectSession and send.
 */
function loggedSession(
	opts: {
		readonly maxAttempts?: number;
		readonly openAt?: number;
		/** Runs inside connectSession; one that gives "no handle" makes the call return none. */
		readonly connecting?: (connection: FakeConnection, index: number) => unknown;
		readonly sendPolicy?: WebSocketSessionSendPolicy | undefined;
		readonly sending?: (
			connection: FakeConnection,
			index: number,
			done: (result: DriverResult<WebSocketSendResult>) => void,
		) => void;
	} = {},
) {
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
			if (opts.connecting?.(connection, index) === "no handle") return undefined as never;
			return {
				send(message: WebSocketSend, done: (result: DriverResult<WebSocketSendResult>) => void) {
					log.push(`send${index}:${text(message)}`);
					sends.push(done);
					opts.sending?.(connection, index, done);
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
			sendPolicy: "sendPolicy" in opts ? opts.sendPolicy : { kind: "buffer", maxPending: 5 },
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

const OPEN = { kind: "event", event: { kind: "open" } } as const;
const ABNORMAL_CLOSE = { kind: "event", event: { kind: "close", code: 1006, reason: "" } } as const;

/** The states a session's status goes through. */
function watchStates(s: ReturnType<typeof loggedSession>): string[] {
	const states: string[] = [];
	s.bundle.status.subscribe((wave) => {
		for (const m of wave) if (m[0] === "DATA") states.push((m[1] as { state: string }).state);
	});
	return states;
}

// Codex's fourth re-review of 2026-12-11, finding 2 (1): a send whose driver throws ends on the same
// path as one whose driver answers: once, and without a word to the session after it (R-lifetime@2).
describe("a WebSocket send whose driver throws ends once, on its own connection (re-review 4 finding 2)", () => {
	const throwing = () => {
		throw new Error("old");
	};

	for (const reconnected of [false, true])
		it(`a close and a start inside its rejected notice leave the new session connecting (${reconnected ? "after an automatic reconnect" : "on the first connection"})`, () => {
			const s = loggedSession({ sending: throwing });
			const states = watchStates(s);
			let once = false;
			s.watchOutbound((fact) => {
				if (fact.kind === "rejected" && !once) {
					once = true;
					s.bundle.close();
					s.bundle.start();
				}
			});
			s.bundle.start();
			s.bundle.send("first");
			if (reconnected) {
				s.connections[0]?.emit({ kind: "error", error: "boom" });
				s.clock.advance(10);
			}
			const live = reconnected ? 2 : 1;
			s.connections[live - 1]?.emit(OPEN);
			expect(s.outbound).toEqual(["queued:first", "sending:first", "rejected:first"]);
			expect(s.log.slice(-3)).toEqual([`send${live}:first`, `close${live}`, `connect${live + 1}`]);
			expect(states.at(-1)).toBe("connecting");
			expect(states).not.toContain("errored");
		});

	it("with no close, it is rejected, the session says so, and the rest of the queue is sent", () => {
		let calls = 0;
		const s = loggedSession({
			sending: () => {
				calls += 1;
				if (calls === 1) throwing();
			},
		});
		const states = watchStates(s);
		s.watchOutbound();
		s.bundle.start();
		s.bundle.send("first");
		s.bundle.send("second");
		s.connections[0]?.emit(OPEN);
		expect(s.outbound.slice(2)).toEqual(["sending:first", "rejected:first", "sending:second"]);
		expect(states).toContain("errored");
		s.sends[0]?.({ ok: true, value: { sent: true } });
		expect(s.outbound).toHaveLength(5);
	});

	it("one that reports an abnormal close and then throws is canceled, not rejected too", () => {
		const s = loggedSession({
			sending: (connection, index) => {
				if (index > 1) return;
				connection.emit(ABNORMAL_CLOSE);
				throwing();
			},
		});
		const states = watchStates(s);
		s.watchOutbound();
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit(OPEN);
		expect(s.outbound).toEqual(["queued:first", "sending:first", "canceled:first"]);
		expect(states.at(-1)).toBe("waiting");
		s.clock.advance(10);
		expect(s.log).toContain("connect2");
	});

	it("one that answers and then throws keeps its answer", () => {
		const s = loggedSession({
			sending: (_connection, _index, done) => {
				done({ ok: true, value: { sent: true } });
				throwing();
			},
		});
		const states = watchStates(s);
		s.watchOutbound();
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit(OPEN);
		expect(s.outbound).toEqual(["queued:first", "sending:first", "sent:first"]);
		expect(states.at(-1)).toBe("open");
	});

	it("one whose connection ends inside the call runs the cancel function the call then returns", () => {
		const s = loggedSession({ sending: (connection) => connection.emit(ABNORMAL_CLOSE) });
		s.watchOutbound();
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit(OPEN);
		expect(s.outbound).toEqual(["queued:first", "sending:first", "canceled:first"]);
		expect(s.log).toEqual(["connect1", "send1:first", "cancel1", "cancelSend1"]);
	});

	it("one answered inside the call has nothing to cancel, its connection ending after or not", () => {
		for (const ends of [false, true]) {
			const s = loggedSession({
				sending: (connection, _index, done) => {
					done({ ok: true, value: { sent: true } });
					if (ends) connection.emit(ABNORMAL_CLOSE);
				},
			});
			s.watchOutbound();
			s.bundle.start();
			s.bundle.send("first");
			s.connections[0]?.emit(OPEN);
			expect(s.outbound).toEqual(["queued:first", "sending:first", "sent:first"]);
			expect(s.log).not.toContain("cancelSend1");
		}
	});
});

// Finding 2 (2): a connection that opens inside connectSession sends what one that opens later does.
describe("a WebSocket session whose connection opens inside connectSession (re-review 4 finding 2)", () => {
	it("an automatic reconnect sends the queue on the new connection", () => {
		const s = loggedSession({ openAt: 2 });
		const states = watchStates(s);
		s.watchOutbound();
		s.bundle.start();
		s.bundle.send("first");
		s.bundle.send("second");
		s.connections[0]?.emit({ kind: "error", error: "boom" });
		s.clock.advance(10);
		expect(s.log).toEqual(["connect1", "cancel1", "connect2", "send2:first", "send2:second"]);
		s.sends[0]?.({ ok: true, value: { sent: true } });
		expect(s.outbound.slice(2)).toEqual(["sending:first", "sending:second", "sent:first"]);
		expect(states.at(-1)).toBe("open");
	});

	it("a start, and a close and a start, send what was queued before them", () => {
		const s = loggedSession({ openAt: 1 });
		s.watchOutbound();
		s.bundle.send("first");
		s.bundle.start();
		s.bundle.close();
		s.bundle.send("second");
		s.bundle.start();
		expect(s.log).toEqual([
			"connect1",
			"send1:first",
			"cancelSend1",
			"close1",
			"connect2",
			"send2:second",
		]);
		expect(s.outbound).toEqual([
			"queued:first",
			"sending:first",
			"canceled:first",
			"queued:second",
			"sending:second",
		]);
	});

	it("a send made inside the open notice goes out on the new connection", () => {
		for (const sync of [false, true]) {
			const s = loggedSession(sync ? { openAt: 2 } : {});
			s.watchOutbound();
			s.bundle.lifecycle.subscribe((wave) => {
				for (const m of wave)
					if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "open") s.bundle.send("now");
			});
			s.bundle.start();
			s.connections[0]?.emit({ kind: "error", error: "boom" });
			s.clock.advance(10);
			if (!sync) s.connections[1]?.emit(OPEN);
			expect(s.log).toEqual(["connect1", "cancel1", "connect2", "send2:now"]);
			expect(s.outbound).toEqual(["sending:now"]);
		}
	});

	it("a close and a start inside the open notice send the queue on neither connection", () => {
		const s = loggedSession({ openAt: 2 });
		s.watchOutbound();
		let once = false;
		s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "open" && !once) {
					once = true;
					s.bundle.close();
					s.bundle.start();
				}
		});
		s.bundle.start();
		s.bundle.send("first");
		s.connections[0]?.emit({ kind: "error", error: "boom" });
		s.clock.advance(10);
		expect(s.log).toEqual(["connect1", "cancel1", "connect2", "close2", "connect3"]);
		expect(s.outbound).toEqual(["queued:first", "canceled:first"]);
	});

	it("one that also ends there, or whose connectSession then throws, leaves the queue to the next attempt", () => {
		for (const how of ["closes", "throws"]) {
			const s = loggedSession({
				openAt: 1,
				connecting: (connection, index) => {
					if (index > 1) return;
					if (how === "throws") throw new Error("no handle");
					connection.emit(ABNORMAL_CLOSE);
				},
			});
			s.watchOutbound();
			s.bundle.send("first");
			s.bundle.start();
			expect(s.outbound).toEqual(["queued:first"]);
			s.clock.advance(10);
			expect(s.log.filter((entry) => entry.startsWith("send"))).toEqual(["send2:first"]);
			expect(s.outbound).toEqual(["queued:first", "sending:first"]);
		}
	});
});

// Codex's fifth re-review, 2026-12-12, F1: the session is open once it holds the handle it sends
// through, so a message is never taken for a connection that ends before it.
describe("a WebSocket connection that ends before connectSession gives its handle (re-review 5 F1)", () => {
	const TEXT = (data: string) => ({ kind: "event", event: { kind: "text", data } }) as const;
	const endings = {
		"a normal close": (c: FakeConnection) =>
			c.emit({ kind: "event", event: { kind: "close", code: 1000, reason: "" } }),
		"an abnormal close": (c: FakeConnection) => c.emit(ABNORMAL_CLOSE),
		"an error": (c: FakeConnection) => c.emit({ kind: "error", error: "boom" }),
		"a completion": (c: FakeConnection) => c.emit({ kind: "complete" }),
		"a throw": () => {
			throw new Error("no handle");
		},
		"no handle": () => "no handle",
	};
	const policies = [undefined, { kind: "reject" }, { kind: "buffer", maxPending: 5 }] as const;
	const six = ["m1", "m2", "m3", "m4", "m5", "m6"];
	const kinds = (
		bundle: ReturnType<typeof loggedSession>["bundle"],
		react: (kind: string) => void,
	) =>
		bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) if (m[0] === "DATA") react((m[1] as { kind: string }).kind);
		});

	for (const [how, end] of Object.entries(endings))
		it(`${how}: it is never announced as open, and nothing sent in an open notice reaches a later connection`, () => {
			for (const sendPolicy of policies) {
				const s = loggedSession({
					openAt: 2,
					sendPolicy,
					connecting: (connection, index) => (index === 2 ? end(connection) : undefined),
				});
				s.watchOutbound();
				const lifecycle: string[] = [];
				let once = false;
				kinds(s.bundle, (kind) => {
					lifecycle.push(kind);
					if (kind !== "open" || once) return;
					once = true;
					if (s.connections.length === 2) for (const m of six) s.bundle.send(m);
				});
				s.bundle.start();
				s.connections[0]?.emit({ kind: "error", error: "boom" });
				s.clock.advance(10);
				expect(lifecycle.filter((kind) => kind === "retrying")).toHaveLength(
					how === "a normal close" ? 1 : 2,
				);
				s.clock.advance(10);
				s.bundle.start();
				expect(s.connections).toHaveLength(3);
				expect(s.log.filter((entry) => entry.startsWith("send"))).toEqual([]);
				expect(s.outbound).toEqual([]);
				expect(lifecycle.indexOf("open")).toBe(lifecycle.length - 1);
			}
		});

	it("a send made before the handle is one made before the open: queued within the bound, or rejected", () => {
		for (const sendPolicy of policies) {
			const s = loggedSession({
				openAt: 1,
				sendPolicy,
				connecting: (connection) => {
					connection.emit(TEXT("hello"));
					for (const m of six) s.bundle.send(m);
					connection.emit(ABNORMAL_CLOSE);
				},
			});
			s.watchOutbound();
			const inbound: unknown[] = [];
			s.bundle.inbound.subscribe((wave) => {
				for (const m of wave) if (m[0] === "DATA") inbound.push((m[1] as { data: string }).data);
			});
			s.bundle.start();
			expect(inbound).toContain("hello");
			const facts = s.outbound.filter((f) => /^(queued|rejected)/.test(f)).slice(0, 6);
			expect(facts).toEqual(
				six.map((m, i) => `${sendPolicy?.kind === "buffer" && i < 5 ? "queued" : "rejected"}:${m}`),
			);
		}
	});

	it("with its handle given, the open notice, the messages after it and the sends come in their order", () => {
		for (const sendPolicy of policies) {
			const order: string[] = [];
			const s = loggedSession({
				openAt: 2,
				sendPolicy,
				connecting: (connection, index) => {
					if (index < 2) return;
					connection.emit(TEXT("one"));
					connection.emit(TEXT("two"));
					order.push("handle");
				},
			});
			s.watchOutbound();
			s.bundle.inbound.subscribe((wave) => {
				for (const m of wave) if (m[0] === "DATA") order.push((m[1] as { data: string }).data);
			});
			kinds(s.bundle, (kind) => {
				if (kind !== "open") return;
				order.push("open");
				for (const m of six) s.bundle.send(m);
			});
			s.bundle.start();
			s.connections[0]?.emit({ kind: "error", error: "boom" });
			s.clock.advance(10);
			expect(order).toEqual(["handle", "open", "one", "two"]);
			expect(s.log.slice(3)).toEqual(six.map((m) => `send2:${m}`));
			expect(s.outbound).toEqual(six.map((m) => `sending:${m}`));
		}
	});
});

// F2: an answer that comes after the connection ended is none, and does not stand for the cancel.
describe("a WebSocket send answered after its connection ended inside the call (re-review 5 F2)", () => {
	for (const [title, result] of [
		["a success", { ok: true, value: { sent: true } }],
		["a failure", { ok: false, error: "late" }],
	] as const)
		it(`${title}: the send is canceled once, and the cancel function the call returns is run`, () => {
			const s = loggedSession({
				sending: (connection, _index, done) => {
					connection.emit(ABNORMAL_CLOSE);
					done(result);
				},
			});
			s.watchOutbound();
			s.bundle.start();
			s.bundle.send("first");
			s.connections[0]?.emit(OPEN);
			expect(s.outbound).toEqual(["queued:first", "sending:first", "canceled:first"]);
			expect(s.log).toEqual(["connect1", "send1:first", "cancel1", "cancelSend1"]);
		});
});

// Finding 5: the mapping runs only for a driver that can send.
describe("toWebSocket maps a value only for a driver that can send (re-review 4 finding 5)", () => {
	const run = (websocket: unknown, sendOf: (value: string) => WebSocketSend) => {
		const g = graph({
			timers: manualClock().timers,
			environment: new EnvironmentDrivers({ websocket } as never),
		});
		const source = g.node<string>([], null, { name: "source" });
		const bundle = toWebSocket(g, source, { url: "ws://example.test" }, sendOf, { name: "egress" });
		const seen: unknown[] = [];
		bundle.events.subscribe((wave) => {
			for (const m of wave)
				if (m[0] === "ERROR") seen.push(["ERROR", m[1]]);
				else if (m[0] === "DATA") {
					const event = m[1] as { kind: string; error?: unknown };
					seen.push(event.error === undefined ? event.kind : [event.kind, event.error]);
				}
		});
		source.set("alpha");
		return seen;
	};
	const connect = (): never => {
		throw new Error("not used");
	};
	const missing = "egress: missing environment driver capability";

	for (const [title, driver] of [
		["without send", { connect }],
		["absent", undefined],
	] as const)
		it(`a driver ${title}: the mapping does not run, and the reason is the missing capability`, () => {
			let mapped = 0;
			const seen = run(driver, () => {
				mapped += 1;
				throw new Error("MAPPER");
			});
			expect(mapped).toBe(0);
			expect(seen).toEqual(["attempt", ["exhausted", missing], ["ERROR", missing]]);
		});

	it("a driver with send: the mapping runs once, its error ends the adapter, and send keeps its driver as this", () => {
		let mapped = 0;
		const sent: unknown[] = [];
		class Driver {
			readonly owner = "driver";
			connect = connect;
			send(_request: WebSocketRequest, message: WebSocketSend, done: (result: unknown) => void) {
				sent.push([this.owner, text(message)]);
				done({ ok: true, value: { sent: true } });
				return () => {};
			}
		}
		expect(
			run(new Driver(), (value) => {
				mapped += 1;
				return { data: value } as never;
			}),
		).toEqual(["attempt", "sent"]);
		expect([mapped, sent]).toEqual([1, [["driver", "alpha"]]]);
		const failed = run(new Driver(), () => {
			throw new Error("MAPPER");
		});
		expect(failed).toHaveLength(3);
		expect(JSON.stringify(failed)).not.toContain("missing environment");
		expect(sent).toHaveLength(1);
	});
});

// No reconnect follows a normal close, so what waits for an open is canceled with it, as in Rust.
describe("a WebSocket session's queue ends with a normal close by the peer", () => {
	const NORMAL_CLOSE = {
		kind: "event",
		event: { kind: "close", code: 1000, reason: "" },
	} as const;
	/** Runs react inside the first closed notice, which is logged with the outbound facts. */
	const closing = (react: (bundle: ReturnType<typeof loggedSession>["bundle"]) => void) => {
		const s = loggedSession();
		let once = false;
		s.watchOutbound();
		s.bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) {
				if (m[0] !== "DATA" || (m[1] as { kind: string }).kind !== "closed" || once) continue;
				once = true;
				s.outbound.push("closed");
				react(s.bundle);
			}
		});
		s.bundle.send("first");
		s.bundle.start();
		s.connections[0]?.emit(NORMAL_CLOSE);
		return s;
	};
	const sends = (s: ReturnType<typeof loggedSession>) =>
		s.log.filter((entry) => entry.startsWith("send"));

	it("what was queued is canceled after the closed notice, and no later connection sends it", () => {
		const s = closing(() => {});
		expect(s.outbound).toEqual(["queued:first", "closed", "canceled:first"]);
		s.bundle.start();
		s.connections[1]?.emit(OPEN);
		expect(sends(s)).toEqual([]);
		expect(s.outbound).toHaveLength(3);
	});

	it("what is sent in the closed notice waits for the next start, made in it or later", () => {
		for (const startsInIt of [true, false]) {
			const s = closing((bundle) => {
				if (startsInIt) bundle.start();
				bundle.send("second");
			});
			const facts = ["queued:first", "closed", "queued:second", "canceled:first"];
			expect(s.outbound).toEqual(facts);
			if (!startsInIt) s.bundle.start();
			expect(s.connections).toHaveLength(2);
			s.connections[1]?.emit(OPEN);
			expect(sends(s)).toEqual(["send2:second"]);
			expect(s.outbound).toEqual([...facts, "sending:second"]);
		}
	});
});
