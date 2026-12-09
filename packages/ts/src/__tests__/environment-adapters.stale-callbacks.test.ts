/**
 * Codex's second re-review of 2026-12-09, item 3: a connection's callbacks act only for the session
 * or lifetime that started it. A start, a close or the last subscriber leaving inside one of its
 * notices ends it; what the callback still had to do (clean up, retry, call the driver) is not done
 * for the session that follows (R-lifetime@2).
 */
import { describe, expect, it } from "vitest";
import { toHttp, webSocketSession } from "../adapters/index.js";
import {
	EnvironmentDrivers,
	type HttpResponse,
	type WebSocketDriverEvent,
	type WebSocketRequest,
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
