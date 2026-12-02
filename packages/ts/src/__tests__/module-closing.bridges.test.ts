/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against the three
 * bridges whose `release()` is a synchronous close (wireBridgeAckDriver, wireBridgeProtobuf,
 * remoteResponder), and the bridge rule of graphrefly-ts:D195 (3): a refused release leaves the
 * bridge stopped (it never re-attaches its feed, so it never replays a cached value) and a later
 * `release()` retries only the release.
 */
import { describe, expect, it } from "vitest";
import {
	type RemoteCallRequest,
	type RemoteCallResponse,
	remoteResponder,
	remoteResponderHandler,
	type WireBridgeProtobufData,
	wireBridge,
	wireBridgeAckDriver,
	wireBridgeEnvelope,
	wireBridgeProtobuf,
} from "../adapters/index.js";
import type { DataIssue } from "../data/index.js";
import { graph } from "../graph/graph.js";
import { retryPolicy } from "../graph/resilience.js";
import type { Node, StateNode } from "../node/node.js";
import { asState } from "./helpers/as-state.js";
import {
	type Built,
	type ClosingHarness,
	closingSuite,
	spyWrites,
} from "./helpers/closing-suite.js";

const bytes = new Uint8Array([0xff, 0xff]);

const NO_RESOURCE =
	"no external resource: a bridge holds no transport, store or driver to close; its close is synchronous";
const NO_RUN = "no run: a bridge forwards messages and starts no run the close could stop";
const NO_ASYNC =
	"no asynchronous work: a bridge's work runs inside graph waves, so nothing is in flight when release() runs and no bound applies";
const FEED_UNSUBSCRIBE =
	"the bridge's one input is its own feed's subscription to an internal node of its group; that unsubscribe runs no host code, so it can neither throw nor re-enter release()";
const NO_SUBSCRIBED_INPUT =
	"no input subscription: the ack driver's inputs are graph dependencies its group release removes; stopping it is its active flag, which runs no host code";
const BATCH =
	"a synchronous release cannot wait for a batch to end, and a release mid-batch is refused (D124); the bridge test below covers what release() inside a batch does instead";

const closeCalls = () => [] as string[];

/** The feed's writes into the bridge state it targets are the bridge's external calls. */
function feedCalls(target: StateNode<unknown>, label: string): string[] {
	const calls: string[] = [];
	const set = (target as unknown as { set(value: unknown): void }).set.bind(target);
	(target as unknown as { set(value: unknown): void }).set = (value: unknown) => {
		calls.push(label);
		set(value);
	};
	return calls;
}

function protobufBridge() {
	const g = graph();
	const bridge = wireBridge<WireBridgeProtobufData, WireBridgeProtobufData>(g, {
		name: "bridge",
		sessionId: "s1",
	});
	// The bridge's inbound state, which the protobuf feed writes.
	const target = asState(g.find("bridge/inbound") as Node<unknown>);
	const calls = feedCalls(target, "bridge.inbound.set");
	const protobuf = wireBridgeProtobuf(g, bridge, { name: "bridge/protobuf" });
	return { g, bridge, target, calls, protobuf };
}

const request = (seq: number) =>
	wireBridgeEnvelope({
		sessionId: "session-a",
		type: "data",
		seq,
		cursor: seq - 1,
		payload: {
			kind: "data",
			value: { operation: "upper", requestId: `req-${seq}`, payload: "hello" },
		},
		requestId: `req-${seq}`,
	});

function responderBridge() {
	const g = graph();
	const bridge = wireBridge<RemoteCallResponse<string>, RemoteCallRequest<string>>(g, {
		name: "bridge",
		sessionId: "session-a",
	});
	const target = asState(bridge.command as Node<unknown>);
	const calls = feedCalls(target, "bridge.command.set");
	const responder = remoteResponder<string, string>(g, bridge, {
		name: "responder",
		handlers: [remoteResponderHandler("upper", (req) => req.payload.toUpperCase())],
	});
	let seq = 0;
	const sendRequest = () => {
		seq += 1;
		bridge.inbound.set(request(seq));
	};
	return { g, bridge, target, calls, responder, sendRequest };
}

function ackDriverBridge() {
	const g = graph();
	const clock = g.node<number>([], null, { name: "clock" });
	const bridge = wireBridge<string, unknown>(g, {
		name: "bridge",
		sessionId: "session-a",
		retry: retryPolicy(2, { kind: "constant", delayMs: 10 }),
	});
	const driver = wireBridgeAckDriver(g, bridge, { name: "ackDriver", clock, timeoutMs: 5 });
	return { g, clock, bridge, driver };
}

const harnesses: ClosingHarness[] = [
	{
		module: "wireBridgeAckDriver",
		sync: true,
		build(): Built {
			const { g, clock, driver } = ackDriverBridge();
			let now = 1000;
			return {
				g,
				dispose: () => driver.release(),
				memberId: "ackDriver/commands",
				member: driver.commands as Node<unknown>,
				issues: [] as DataIssue[],
				// The driver writes no state: its commands are a derived output.
				calls: [],
				closeCalls,
				lateInput() {
					now += 10;
					clock.set(now);
				},
			};
		},
		notApplicable: {
			"re-entrant dispose": NO_SUBSCRIBED_INPUT,
			"throwing unsubscribe": NO_SUBSCRIBED_INPUT,
			"hung transport": NO_RESOURCE,
			"hung store": NO_RESOURCE,
			"reply after close": NO_ASYNC,
			"expired bound": NO_ASYNC,
			"run stopped within its bound": NO_RUN,
			"run answering once closing began": NO_RUN,
			"run failing once closing began": NO_RUN,
			"dispose inside a batch": BATCH,
			"internal write after a holder ended a state":
				"the ack driver writes no state: its commands, status and issues are derived nodes, which a holder cannot end",
		},
	},
	{
		module: "wireBridgeProtobuf",
		sync: true,
		build(): Built {
			const { g, target, calls, protobuf } = protobufBridge();
			// The state the bridge's feed writes stands for its issue state: the suite counts its writes.
			const written: unknown[] = [];
			spyWrites(target as unknown as Node<unknown>, written);
			return {
				g,
				dispose: () => protobuf.release(),
				memberId: "bridge/protobuf/status",
				member: protobuf.status as Node<unknown>,
				issues: written as DataIssue[],
				calls,
				closeCalls,
				lateInput: () => asState(protobuf.inboundBytes).set(bytes),
				// The state the bridge writes is the semantic bridge's inbound state.
				provokeIssue: () => asState(protobuf.inboundBytes).set(bytes),
				issueState: target,
			};
		},
		notApplicable: {
			"re-entrant dispose": FEED_UNSUBSCRIBE,
			"throwing unsubscribe": FEED_UNSUBSCRIBE,
			"hung transport": NO_RESOURCE,
			"hung store": NO_RESOURCE,
			"reply after close": NO_ASYNC,
			"expired bound": NO_ASYNC,
			"run stopped within its bound": NO_RUN,
			"run answering once closing began": NO_RUN,
			"run failing once closing began": NO_RUN,
			"dispose inside a batch": BATCH,
		},
	},
	{
		module: "remoteResponder",
		sync: true,
		build(): Built {
			const { g, target, calls, responder, sendRequest } = responderBridge();
			// The state the bridge's feed writes stands for its issue state: the suite counts its writes.
			const written: unknown[] = [];
			spyWrites(target as unknown as Node<unknown>, written);
			return {
				g,
				dispose: () => responder.release(),
				memberId: "responder/status",
				member: responder.status as Node<unknown>,
				issues: written as DataIssue[],
				calls,
				closeCalls,
				lateInput: sendRequest,
				// The state the bridge writes is the semantic bridge's command state.
				provokeIssue: sendRequest,
				issueState: target,
			};
		},
		notApplicable: {
			"re-entrant dispose": FEED_UNSUBSCRIBE,
			"throwing unsubscribe": FEED_UNSUBSCRIBE,
			"hung transport": NO_RESOURCE,
			"hung store": NO_RESOURCE,
			"reply after close": NO_ASYNC,
			"expired bound": NO_ASYNC,
			"run stopped within its bound": NO_RUN,
			"run answering once closing began": NO_RUN,
			"run failing once closing began": NO_RUN,
			"dispose inside a batch": BATCH,
		},
	},
];

for (const harness of harnesses) closingSuite(harness);

const releaseError = (release: () => void): unknown => {
	try {
		release();
		return "released";
	} catch (error) {
		return error;
	}
};

describe("bridges: a refused release leaves the bridge stopped (graphrefly-ts:D195 (3))", () => {
	it("wireBridgeProtobuf: no cached value is replayed to the bridge; a later release() succeeds", () => {
		const { g, calls, protobuf } = protobufBridge();
		asState(protobuf.inboundBytes).set(bytes);
		expect(calls).toEqual(["bridge.inbound.set"]);
		const hold = protobuf.status.subscribe(() => {});
		expect(releaseError(() => protobuf.release())).toMatchObject({
			name: "ReleaseRefusedError",
			module: "bridge/protobuf",
		});
		// The feed stays stopped: nothing re-attaches, so the cached decoded value is not written again.
		expect(calls).toEqual(["bridge.inbound.set"]);
		// A write after the refusal still lands on the (unended) input but never reaches the bridge.
		asState(protobuf.inboundBytes).set(bytes);
		expect(calls).toEqual(["bridge.inbound.set"]);
		expect(releaseError(() => protobuf.release())).toMatchObject({ name: "ReleaseRefusedError" });
		expect(calls).toEqual(["bridge.inbound.set"]);
		hold();
		protobuf.release();
		expect(g.find("bridge/protobuf/status")).toBeUndefined();
		expect(calls).toEqual(["bridge.inbound.set"]);
	});

	it("remoteResponder: no cached response is replayed to the bridge; a later release() succeeds", () => {
		const { g, calls, responder, sendRequest } = responderBridge();
		sendRequest();
		expect(calls).toEqual(["bridge.command.set"]);
		const hold = responder.status.subscribe(() => {});
		expect(releaseError(() => responder.release())).toMatchObject({
			name: "ReleaseRefusedError",
			module: "responder",
		});
		expect(calls).toEqual(["bridge.command.set"]);
		// A request after the refusal is answered by no one: the feed stays stopped.
		sendRequest();
		expect(calls).toEqual(["bridge.command.set"]);
		hold();
		responder.release();
		expect(g.find("responder/status")).toBeUndefined();
		expect(calls).toEqual(["bridge.command.set"]);
	});

	it("wireBridgeAckDriver: a later clock emits no ack-timeout command; a later release() succeeds", () => {
		const { g, clock, bridge, driver } = ackDriverBridge();
		const commands: unknown[] = [];
		const hold = driver.commands.subscribe((msgs) => {
			for (const m of msgs) if (m[0] === "DATA") commands.push(m[1]);
		});
		clock.set(1000);
		bridge.send("payload");
		expect(releaseError(() => driver.release())).toMatchObject({
			name: "ReleaseRefusedError",
			module: "ackDriver",
		});
		// Past the timeout: a driver left running would emit an ack-timeout command here.
		clock.set(1005);
		expect(commands).toEqual([]);
		hold();
		driver.release();
		expect(g.find("ackDriver/commands")).toBeUndefined();
	});

	it("a holder ended the bridge state a feed writes: the feed's next write is dropped before it lands", () => {
		const protobuf = protobufBridge();
		protobuf.target.complete();
		asState(protobuf.protobuf.inboundBytes).set(bytes);
		expect(protobuf.calls).toEqual([]);
		protobuf.protobuf.release();
		const responder = responderBridge();
		responder.target.complete();
		responder.sendRequest();
		expect(responder.calls).toEqual([]);
		responder.responder.release();
	});

	describe("release() inside a batch is refused mid-wave (D124), leaves the bridge stopped, and a release() after the batch succeeds", () => {
		it("wireBridgeProtobuf: the same-batch write, delivered after the feed stopped, never reaches the bridge", () => {
			const { g, calls, protobuf } = protobufBridge();
			let refused: unknown;
			g.batch(() => {
				asState(protobuf.inboundBytes).set(bytes);
				refused = releaseError(() => protobuf.release());
			});
			expect(refused).toMatchObject({ name: "ReleaseRefusedError" });
			expect(calls).toEqual([]);
			protobuf.release();
			expect(g.find("bridge/protobuf/status")).toBeUndefined();
		});

		it("remoteResponder: the same-batch request is answered by no one", () => {
			const { g, calls, responder, sendRequest } = responderBridge();
			let refused: unknown;
			g.batch(() => {
				sendRequest();
				refused = releaseError(() => responder.release());
			});
			expect(refused).toMatchObject({ name: "ReleaseRefusedError" });
			expect(calls).toEqual([]);
			responder.release();
			expect(g.find("responder/status")).toBeUndefined();
		});

		it("wireBridgeAckDriver, held by a holder: the same-batch clock past the timeout derives no command", () => {
			const { g, clock, bridge, driver } = ackDriverBridge();
			const commands: unknown[] = [];
			const hold = driver.commands.subscribe((msgs) => {
				for (const m of msgs) if (m[0] === "DATA") commands.push(m[1]);
			});
			clock.set(1000);
			bridge.send("payload");
			let refused: unknown;
			g.batch(() => {
				clock.set(1005);
				refused = releaseError(() => driver.release());
			});
			expect(refused).toMatchObject({ name: "ReleaseRefusedError" });
			expect(commands).toEqual([]);
			hold();
			driver.release();
			expect(g.find("ackDriver/commands")).toBeUndefined();
		});
	});
});
