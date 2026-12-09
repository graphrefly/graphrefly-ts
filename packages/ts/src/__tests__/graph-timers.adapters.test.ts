/**
 * graphrefly:D832, graphrefly-ts:D197: a graph gives its nodes the timers they wait on. The waits
 * of the node-only watch sources, the outbound and WebSocket session adapters and fromRaf's timed
 * fallback run on the timers of the graph they are built in, and start no host timer (the
 * four-repository review of 2026-12-07, finding 4).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import type { Node } from "../node/node.js";
import { fromRaf } from "../sources/browser.js";
import { type FSEvent, fromFSWatch, fromGitPoll, type GitEvent } from "../sources/node.js";
import { manualClock } from "./helpers/manual-clock.js";

const dirs: string[] = [];
const tempDir = (prefix: string) => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
};

/** The DATA values a node sends, and the function that ends the subscription. */
function record<T>(n: Node<T>) {
	const data: T[] = [];
	const stop = n.subscribe((wave) => {
		for (const m of wave) if (m[0] === "DATA") data.push(m[1] as T);
	});
	return { data, stop };
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the waits of watch sources and transport adapters run on the graph's timers (graphrefly:D832, graphrefly-ts:D197)", () => {
	it("fromFSWatch's debounce", () => {
		const dir = tempDir("graphrefly-fs-timers-");
		writeFileSync(join(dir, "a.txt"), "a");
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const r = record<FSEvent>(
			g.initNode(fromFSWatch(dir, { debounceMs: 100, initialScan: true }), []),
		);
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(1);
		clock.advance(99);
		expect(r.data).toEqual([]);
		clock.advance(1);
		expect(r.data.map((e) => [e.type, e.relativePath])).toEqual([["create", "a.txt"]]);
		expect(clock.running).toBe(0);
		r.stop();
	});

	it("fromFSWatch's cleanup clears a debounce that waits", () => {
		const dir = tempDir("graphrefly-fs-timers-");
		writeFileSync(join(dir, "a.txt"), "a");
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const r = record<FSEvent>(
			g.initNode(fromFSWatch(dir, { debounceMs: 100, initialScan: true }), []),
		);
		expect(clock.running).toBe(1);
		r.stop();
		expect(clock.running).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("fromGitPoll's polling, each poll arming the next", () => {
		const dir = tempDir("graphrefly-git-timers-");
		const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
		git("init");
		git("config", "core.fsmonitor", "false");
		git("config", "user.email", "test@example.com");
		git("config", "user.name", "GraphReFly Test");
		writeFileSync(join(dir, "a.txt"), "a");
		git("add", "a.txt");
		git("commit", "-m", "initial");
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const r = record<GitEvent>(g.initNode(fromGitPoll(dir, { pollMs: 50 }), []));
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(1);
		expect(r.data).toEqual([]); // the first poll is the baseline

		writeFileSync(join(dir, "b.txt"), "b");
		git("add", "b.txt");
		git("commit", "-m", "second");
		clock.advance(49);
		expect(r.data).toEqual([]);
		clock.advance(1);
		expect(r.data.map((e) => [e.message, e.files])).toEqual([["second", ["b.txt"]]]);
		expect(clock.running).toBe(1); // the next poll is armed
		clock.advance(50);
		expect(r.data).toHaveLength(1);
		expect(clock.running).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
		r.stop();
		expect(clock.running).toBe(0);
	}, 30_000);

	it("an outbound adapter's retry delay", () => {
		type Reply = { ok: true; value: HttpResponse } | { ok: false; error: unknown };
		const calls: Array<(result: Reply) => void> = [];
		const http = {
			request(_request: unknown, callback: (result: Reply) => void) {
				calls.push(callback);
				return () => {};
			},
		};
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers, environment: new EnvironmentDrivers({ http }) });
		const source = g.node<string>([], null, { name: "source" });
		const bundle = toHttp(g, source, (value) => ({ method: "POST", url: "/events", body: value }), {
			name: "egress",
			retry: retryPolicy(2, { kind: "constant", delayMs: 10 }),
		});
		const r = record(bundle.events);
		source.set("alpha");
		expect(calls).toHaveLength(1);
		calls[0]?.({ ok: false, error: "down" });
		expect(r.data.at(-1)).toMatchObject({ kind: "retry", attempt: 1, delayMs: 10 });
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(1);
		clock.advance(9);
		expect(calls).toHaveLength(1);
		clock.advance(1);
		expect(calls).toHaveLength(2);
		expect(r.data.at(-1)).toMatchObject({ kind: "attempt", attempt: 2 });
		expect(clock.running).toBe(0);

		// A retry that waits when the lifetime closes is cleared on the graph's timers.
		source.set("beta");
		calls[2]?.({ ok: false, error: "down" });
		expect(clock.running).toBe(1);
		r.stop();
		expect(clock.running).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("a WebSocket session's reconnect delay", () => {
		const connects: Array<(event: WebSocketDriverEvent) => void> = [];
		const websocket = {
			connect: (): never => {
				throw new Error("webSocketSession does not call connect");
			},
			connectSession(_request: WebSocketRequest, callback: (event: WebSocketDriverEvent) => void) {
				connects.push(callback);
				if (connects.length !== 2) callback({ kind: "error", error: "boom" });
				else callback({ kind: "event", event: { kind: "open" } });
				return {
					send() {
						return () => {};
					},
					close() {},
					cancel() {},
				} satisfies WebSocketSessionHandle;
			},
		};
		const session = (clock: ReturnType<typeof manualClock>, maxAttempts: number) => {
			const g = graph({
				timers: clock.timers,
				environment: new EnvironmentDrivers({ websocket }),
			});
			const bundle = webSocketSession(
				g,
				{ url: "ws://example.test/socket" },
				{ name: "session", retry: retryPolicy(maxAttempts, { kind: "constant", delayMs: 10 }) },
			);
			return { bundle, attempts: record(bundle.attempts) };
		};
		vi.useFakeTimers();
		const clock = manualClock();
		const s = session(clock, 2);
		s.bundle.start();
		expect(connects).toHaveLength(1);
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(1);
		clock.advance(9);
		expect(connects).toHaveLength(1);
		clock.advance(1);
		expect(connects).toHaveLength(2);
		expect(s.attempts.data).toEqual([1, 2]);
		expect(clock.running).toBe(0);

		// A reconnect that waits is cleared on the graph's timers by a close command.
		const clock2 = manualClock();
		const s2 = session(clock2, 3);
		s2.bundle.start(); // the third connect fails
		expect(clock2.running).toBe(1);
		s2.bundle.close();
		expect(clock2.running).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	// The re-review of 2026-12-09, finding F4: a close made while the retry event is delivered.
	it("a close made inside a WebSocket session's retrying callback cancels that retry", () => {
		const connects: Array<(event: WebSocketDriverEvent) => void> = [];
		const websocket = {
			connect: (): never => {
				throw new Error("webSocketSession does not call connect");
			},
			connectSession(_request: WebSocketRequest, callback: (event: WebSocketDriverEvent) => void) {
				connects.push(callback); // it fails later, when the test says
				return {
					send() {
						return () => {};
					},
					close() {},
					cancel() {},
				} satisfies WebSocketSessionHandle;
			},
		};
		const clock = manualClock();
		const g = graph({ timers: clock.timers, environment: new EnvironmentDrivers({ websocket }) });
		const bundle = webSocketSession(
			g,
			{ url: "ws://example.test/socket" },
			{ name: "session", retry: retryPolicy(2, { kind: "constant", delayMs: 10 }) },
		);
		const kinds: string[] = [];
		const stop = bundle.lifecycle.subscribe((wave) => {
			for (const m of wave) {
				if (m[0] !== "DATA") continue;
				const kind = (m[1] as { kind: string }).kind;
				kinds.push(kind);
				if (kind === "retrying") bundle.close();
			}
		});
		bundle.start();
		connects[0]?.({ kind: "error", error: "boom" });
		expect(kinds).toEqual(["starting", "retrying", "closing", "closed"]);
		expect(clock.running).toBe(0);
		clock.advance(10);
		expect(connects).toHaveLength(1);
		expect(kinds).toEqual(["starting", "retrying", "closing", "closed"]);
		stop();
	});

	it("an outbound adapter whose last subscriber leaves inside the retry event leaves no timer waiting", () => {
		type Reply = { ok: true; value: HttpResponse } | { ok: false; error: unknown };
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
			for (const m of wave)
				if (m[0] === "DATA" && (m[1] as { kind: string }).kind === "retry") {
					stop?.();
					stop = undefined;
				}
		});
		source.set("alpha");
		calls[0]?.({ ok: false, error: "down" });
		expect(stop).toBeUndefined();
		expect(clock.running).toBe(0);
		clock.advance(10);
		expect(calls).toHaveLength(1);
	});

	it("fromRaf's timed fallback, where the host has no animation frames", () => {
		vi.stubGlobal("requestAnimationFrame", undefined);
		vi.stubGlobal("cancelAnimationFrame", undefined);
		vi.useFakeTimers();
		const clock = manualClock();
		const g = graph({ timers: clock.timers });
		const r = record(g.initNode(fromRaf({ fallbackMs: 20 }), []));
		expect(vi.getTimerCount()).toBe(0);
		expect(clock.running).toBe(1);
		clock.advance(19);
		expect(r.data).toEqual([]);
		clock.advance(1);
		expect(r.data).toHaveLength(1);
		expect(clock.running).toBe(1); // the next frame is armed
		clock.advance(40);
		expect(r.data).toHaveLength(3);
		expect(vi.getTimerCount()).toBe(0);
		r.stop();
		expect(clock.running).toBe(0);
	});
});
