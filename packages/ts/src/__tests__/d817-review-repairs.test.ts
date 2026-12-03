/**
 * graphrefly-ts:D817-KERNEL-REPORT-TS phase 3: repairs of the independent before-merge review
 * (D192) at 1395343f. Each test reproduces one finding; each failed on 1395343f before its fix.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WireBridgeProtobufData, wireBridge, wireBridgeProtobuf } from "../adapters/index.js";
import type { Ctx } from "../ctx/types.js";
import { markRequestFirstRun, requestWrites } from "../ctx/types.js";
import {
	CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
	CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
	CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
	customerHostedPostgresqlRuntime,
} from "../executors/customer-hosted-postgresql.js";
import {
	MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY,
	MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
	MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
	managedCloudPostgresqlRuntime,
} from "../executors/managed-cloud-postgresql.js";
import { concat, sample, zip } from "../graph/combinators.js";
import { prepareConstruction } from "../graph/construction-scope.js";
import { reactiveIndex } from "../graph/data-structures/reactive-index.js";
import { reactiveLog } from "../graph/data-structures/reactive-log.js";
import { reactiveMap } from "../graph/data-structures/reactive-map.js";
import { pause } from "../graph/gate.js";
import { type Graph, graph, releaseGraphNodes } from "../graph/graph.js";
import { mergeMap, switchMap } from "../graph/higher-order.js";
import { observeTopology } from "../graph/inspect.js";
import { ReleaseRefusedError } from "../graph/module-closing.js";
import { define, map, reduce, restoreRegistry, scan, take } from "../graph/operators.js";
import { pausable } from "../graph/pause.js";
import { catchError, retry } from "../graph/recover.js";
import { defaultRestoreRegistry, restoreGraph } from "../graph/restore.js";
import { fromTimer } from "../graph/sources.js";
import * as topology from "../graph/topology.js";
import { messageBus } from "../messaging/index.js";
import { attachMessageBusCommandSource } from "../messaging/internal.js";
import { type Node, StateNode } from "../node/node.js";
import { processBundle } from "../orchestration/process.js";
import type { Message } from "../protocol/messages.js";
import { asState } from "./helpers/as-state.js";
import { manualClock } from "./helpers/manual-clock.js";

type Msgs = readonly Message[];
const record = (node: Node<unknown>): Msgs[] => {
	const seen: Msgs[] = [];
	node.subscribe((msgs) => seen.push(msgs));
	return seen;
};
const flat = (seen: Msgs[]): Message[] => seen.flat();
const errors = (seen: Msgs[]): unknown[] =>
	flat(seen)
		.filter((m) => m[0] === "ERROR")
		.map((m) => m[1]);
const datas = (seen: Msgs[]): unknown[] =>
	flat(seen)
		.filter((m) => m[0] === "DATA")
		.map((m) => m[1]);
const ids = (g: Graph): string[] => g.describe().map((d) => d.id);

describe("review finding 1: a non-JSON seed or timer config makes the node local-only", () => {
	for (const [label, seed] of [
		["Map", new Map()],
		["NaN", Number.NaN],
		["bigint", 1n],
	] as const) {
		it(`scan and reduce with a ${label} seed build, and capture refuses them as local-only`, () => {
			for (const op of [scan, reduce]) {
				const g = graph();
				const s = g.state(1, { name: "s" });
				// The accumulator becomes the input value, which is JSON: only the seed is not.
				const reducer = define("latest", (_acc: unknown, v: unknown) => v);
				const n = g.initNode(op(reducer, seed as unknown), [s], { name: "acc" });
				record(n);
				expect(() => g.checkpoint()).toThrow(/not restorable: acc: local-only/);
				const plain = graph();
				const ps = plain.state(1);
				expect(() =>
					plain.initNode(
						op((acc: unknown) => acc, seed as unknown),
						[ps],
					),
				).not.toThrow();
			}
		});
	}

	it("a JSON seed with a definition still carries a recipe", () => {
		const g = graph();
		const s = g.state(1, { name: "s" });
		g.initNode(
			scan(
				define("sum", (a: number, v: number) => a + v),
				0,
			),
			[s],
			{ name: "acc" },
		);
		expect(g.definition("acc").recipe).toEqual({ ref: "scan", config: { f: "sum", seed: 0 } });
	});

	it("a timer whose ms is not JSON builds local-only", () => {
		const g = graph();
		expect(() => g.initNode(fromTimer(Number.POSITIVE_INFINITY), [], { name: "t" })).not.toThrow();
		expect(g.definition("t").recipe).toBeUndefined();
	});
});

describe("review finding 2: a restored first run compares terminals by kind", () => {
	const ops: Array<[string, () => unknown, boolean]> = [
		["take", () => take(5), false],
		["pause", () => pause(), true],
	];
	for (const [name, make, locked] of ops) {
		it(`${name}: an input that ended with ERROR(null) while saved ends the restored node`, () => {
			const g = graph();
			const s = g.state(1, { name: "s" });
			const deps: Node<unknown>[] = [s];
			if (locked) deps.push(g.state<string[]>([], { name: "locks" }));
			record(g.initNode(make() as never, deps as never, { name: "op" }));
			const g2 = restoreGraph(g.checkpoint(), { registry: defaultRestoreRegistry });
			(g2.find("s") as StateNode<number>).error(null);
			const seen = record(g2.find("op") as Node<unknown>);
			expect(errors(seen)).toEqual([null]);
			expect(g2.find("op")?.status.output).toBe("errored");
		});
	}
});

describe("review finding 3: host.find gives a restored project or handler the new graph", () => {
	it("switchMap: a define()d project finds its inner through host.find after a restore", () => {
		const g = graph();
		g.state("A", { name: "a" });
		g.state("B", { name: "b" });
		g.state("a", { name: "outer" });
		const pick = define("pick", (k: string, host) => host.find(k) as Node<string>);
		g.initNode(switchMap(pick), [g.find("outer") as Node<string>], { name: "view" });
		record(g.find("view") as Node<unknown>);
		const g2 = restoreGraph(g.checkpoint(), {
			registry: restoreRegistry([pick], defaultRestoreRegistry),
		});
		const seen = record(g2.find("view") as Node<unknown>);
		// A new outer value makes the restored operator call project again, in the new graph.
		(g2.find("outer") as StateNode<string>).set("b");
		expect(errors(seen)).toEqual([]);
		expect(datas(seen)).toEqual(["A", "B"]);
		expect(g2.definition("view/inner").deps).toEqual([g2.find("b")]);
	});

	it("catchError: a define()d handler finds its replacement through host.find after a restore", () => {
		const g = graph();
		g.state("F", { name: "fb" });
		const live = g.state("live", { name: "live" });
		const fb = define("fb", (_e: unknown, host) => host.find("fb") as Node<string>);
		g.initNode(catchError(fb), [live], { name: "shown" });
		record(g.find("shown") as Node<unknown>);
		const g2 = restoreGraph(g.checkpoint(), {
			registry: restoreRegistry([fb], defaultRestoreRegistry),
		});
		const seen = record(g2.find("shown") as Node<unknown>);
		// The source's ERROR in the new graph calls the restored handler.
		(g2.find("live") as StateNode<string>).error("boom");
		(g2.find("fb") as StateNode<string>).set("G");
		expect(errors(seen)).toEqual([]);
		expect(datas(seen)).toEqual(["live", "F", "G"]);
	});

	it("host.find gives only registered ids of the operator's own graph", () => {
		const g = graph();
		const a = g.state(1, { name: "a" });
		const found: unknown[] = [];
		const probe = switchMap((k: string, host) => {
			found.push(host.find(k), host.find("nope"));
			return a;
		});
		const outer = g.state("a", { name: "outer" });
		record(g.initNode(probe, [outer], { name: "p" }));
		expect(found).toEqual([a, undefined]);
	});
});

describe("review finding 4a: the release guard reads declared, current and seed dependencies", () => {
	it("refuses while an outside node declares a member it rewired away from", () => {
		const g = graph();
		const grp = topology.group(g, { name: "grp" });
		const m = grp.state(1, { name: "m" });
		const other = g.state(2, { name: "other" });
		const x = g.node(
			[m],
			(ctx: Ctx) => {
				if (ctx.state.get() === undefined) {
					ctx.state.set(true);
					ctx.rewire([other]);
				}
			},
			{ name: "x" },
		);
		// x is active on [other]; m is inactive, and only x's declared dependencies name it.
		x.subscribe(() => {});
		expect(x.deps).toEqual([other]);
		expect(() => grp.release()).toThrow(/'x' still depends on 'm'/);
		expect(g.find("m")).toBe(m);
	});

	it("refuses while an outside restored node's seed names a member", () => {
		const g = graph();
		const m = g.state(1, { name: "m" });
		const other = g.state(2, { name: "other" });
		let cur: Graph = g;
		const fn = (ctx: Ctx) => {
			if (ctx.state.get() === undefined) {
				ctx.state.set(true);
				ctx.rewire([cur.find("m") as Node<unknown>]);
			}
		};
		void m;
		record(g.node([other], fn, { name: "y", recipe: { ref: "yr" } }));
		const g2 = restoreGraph(g.checkpoint(), {
			registry: { ...defaultRestoreRegistry, yr: { ref: "yr", build: () => ({ fn }) } },
		});
		cur = g2;
		const grp = topology.group(g2, { name: "grp" });
		grp.add(g2.find("m") as Node<unknown>);
		expect(() => grp.release()).toThrow(/'y' still depends on 'm'/);
		expect(() => g2.find("y")?.subscribe(() => {})).not.toThrow();
	});
});

describe("review finding 4b: a released node is refused as a dependency or a retain target", () => {
	const released = () => {
		const g = graph();
		const grp = topology.group(g, { name: "grp" });
		const m = grp.state<unknown>(1, { name: "m" });
		const a = g.state(0, { name: "a" });
		const x = g.node([a], () => {}, { name: "x" });
		grp.release();
		return { g, m, a, x };
	};
	const tries: Array<[string, (f: ReturnType<typeof released>) => unknown]> = [
		["node", ({ g, m }) => g.node([m], () => {})],
		["derived", ({ g, m }) => g.derived([m], (v) => v)],
		["effect", ({ g, m }) => g.effect([m], () => {})],
		[
			"initNode",
			({ g, m }) =>
				g.initNode(
					map((v: unknown) => v),
					[m],
				),
		],
		["initNode of a concat's later source", ({ g, a, m }) => g.initNode(concat(), [a, m])],
		["replace", ({ g, m, x }) => g.replace(x, [m], () => {})],
		["retain", ({ g, m }) => g.retain(m)],
	];
	for (const [label, attempt] of tries)
		it(`refuses it for ${label}, and adds nothing to the graph`, () => {
			const f = released();
			const before = ids(f.g);
			expect(() => attempt(f)).toThrow(/released/);
			expect(ids(f.g)).toEqual(before);
		});

	it("refuses it as a message bus command source", () => {
		const g = graph();
		const bus = messageBus(g, { name: "bus", topics: ["t"] });
		const grp = topology.group(g, { name: "grp" });
		const m = grp.node<never>([], null, { name: "m" });
		grp.release();
		expect(() => attachMessageBusCommandSource(g, bus, m)).toThrow(/released/);
	});

	it("lets a holder subscribe to a released state, which the release ended (D193 (8), item 2b)", () => {
		const { m } = released();
		const seen = record(m);
		expect(flat(seen)).toEqual([["START"], ["DATA", 1], ["COMPLETE"]]);
		expect(() => (m as StateNode<unknown>).set(2)).toThrow(/this node has ended \(R-terminals\)/);
	});
});

describe("review repairs, item 2: a released module's inputs refuse later writes", () => {
	// The user's decision of 2026-11-30: when its group's release succeeds, the module ends the input
	// with COMPLETE in the same release operation, so a later write is refused by the input's own
	// terminal (R-terminals), not by a released state; a refused release ends nothing.
	const ENDED = /this node has ended \(R-terminals\)/;
	const bytes = new Uint8Array([0xff, 0xff]);
	const protobufBundle = (g: Graph) =>
		wireBridgeProtobuf(
			g,
			wireBridge<WireBridgeProtobufData, WireBridgeProtobufData>(g, {
				name: "bridge",
				sessionId: "s1",
			}),
			{ name: "bridge/protobuf" },
		);

	it("wireBridgeProtobuf: after release inboundBytes.set throws; a subscriber sees the last value and COMPLETE", () => {
		const g = graph();
		const protobuf = protobufBundle(g);
		const input = asState(protobuf.inboundBytes);
		const seen: Msgs[] = [];
		const stopHolder = input.subscribe((msgs) => seen.push(msgs));
		input.set(bytes);
		// graphrefly-ts:D195 (3): the refusal is a ReleaseRefusedError whose cause is the group's.
		expect(() => protobuf.release()).toThrow(ReleaseRefusedError);
		expect(() => protobuf.release()).toThrow(
			expect.objectContaining({
				cause: expect.objectContaining({ message: expect.stringMatching(/live subscribers/) }),
			}),
		);
		// A refused release ends nothing: the input still takes a write.
		input.set(bytes);
		stopHolder();
		const holderSeen = seen.length;
		protobuf.release();
		// The holder that left before the release is sent nothing by it.
		expect(seen).toHaveLength(holderSeen);
		expect(() => input.set(bytes)).toThrow(ENDED);
		expect(() => input.set(bytes)).not.toThrow(/released/);
		const after = record(input);
		expect(flat(after)).toEqual([["START"], ["DATA", bytes], ["COMPLETE"]]);
	});

	it("wireBridgeProtobuf: no write lands between the release and the end", () => {
		const g = graph();
		const protobuf = protobufBundle(g);
		const input = asState(protobuf.inboundBytes);
		const writes: string[] = [];
		const stop = observeTopology(g).subscribe((event) => {
			if (event.kind !== "node-released" || event.path !== "bridge/protobuf/inboundBytes") return;
			try {
				input.set(bytes);
				writes.push("written");
			} catch (error) {
				writes.push(String(error));
			}
		});
		protobuf.release();
		stop();
		expect(writes).toHaveLength(1);
		expect(writes[0]).toMatch(ENDED);
	});

	const views = [
		{
			name: "reactiveMap.select",
			make: (g: Graph) => reactiveMap<string, number>(g).select((v) => v > 0),
		},
		{ name: "reactiveLog.page", make: (g: Graph) => reactiveLog<number>(g).page(0, 2) },
		{
			name: "reactiveIndex.range",
			make: (g: Graph) => reactiveIndex<string, number>(g).range("a", "z"),
		},
	] as const;

	for (const { name, make } of views) {
		it(`${name}: after dispose request.set throws; a subscriber sees the last value and COMPLETE`, () => {
			const g = graph();
			const view = make(g);
			const request = asState(view.request);
			request.set(true);
			const seen: Msgs[] = [];
			const stopHolder = request.subscribe((msgs) => seen.push(msgs));
			expect(() => view.dispose()).toThrow(/live subscribers/);
			// A refused release ends nothing: the request still takes a write.
			request.set(true);
			stopHolder();
			const holderSeen = seen.length;
			view.dispose();
			expect(seen).toHaveLength(holderSeen);
			expect(() => request.set(true)).toThrow(ENDED);
			const after = record(request);
			expect(flat(after)).toEqual([["START"], ["DATA", true], ["COMPLETE"]]);
		});

		it(`${name}: a request the caller already ended is left as it is by the release`, () => {
			const g = graph();
			const view = make(g);
			const request = asState(view.request);
			request.complete();
			view.dispose();
			expect(() => request.set(true)).toThrow(ENDED);
			expect(flat(record(request))).toEqual([["START"], ["COMPLETE"]]);
		});

		it(`${name}: no write lands between the release and the end`, () => {
			const g = graph();
			const view = make(g);
			const request = asState(view.request);
			const requestId = g.describe().find((d) => g.find(d.id) === request)?.id;
			expect(requestId).toBeDefined();
			const writes: string[] = [];
			const stop = observeTopology(g).subscribe((event) => {
				if (event.kind !== "node-released" || event.path !== requestId) return;
				try {
					request.set(true);
					writes.push("written");
				} catch (error) {
					writes.push(String(error));
				}
			});
			view.dispose();
			stop();
			expect(writes).toHaveLength(1);
			expect(writes[0]).toMatch(ENDED);
		});
	}
});

describe("review repairs, item 2b: a group's release ends every state member", () => {
	// The user's decision of 2026-11-30 ("end every state of the group"): a release that succeeds
	// ends each state member (built by the group or handed to it with add) with COMPLETE, inside the
	// release, after every refusal and before the bookkeeping and node-released events. A refused
	// release ends nothing; a state already ended is skipped. No released state is added anywhere.
	const ENDED = /this node has ended \(R-terminals\)/;
	const build = () => {
		const g = graph();
		const group = topology.group(g, { name: "view" });
		const built = group.state(1, { name: "view/built" });
		const added = group.add(g.state(2, { name: "view/added" }));
		const empty = group.node<number>([], null, { name: "view/empty" });
		return { g, group, built, added, empty };
	};

	it("after the release every host input of a built or an added state throws the ended error", () => {
		const { group, built, added, empty } = build();
		group.release();
		for (const s of [built, added, empty]) {
			expect(() => s.set(9)).toThrow(ENDED);
			expect(() => s.invalidate()).toThrow(ENDED);
			expect(() => s.complete()).toThrow(ENDED);
			expect(() => s.error("late")).toThrow(ENDED);
		}
	});

	it("a later subscriber of an ended state gets START, its last value and COMPLETE", () => {
		const { group, built, added, empty } = build();
		built.set(5);
		group.release();
		expect(flat(record(built))).toEqual([["START"], ["DATA", 5], ["COMPLETE"]]);
		expect(flat(record(added))).toEqual([["START"], ["DATA", 2], ["COMPLETE"]]);
		expect(flat(record(empty))).toEqual([["START"], ["COMPLETE"]]);
	});

	it("a refused release ends nothing", () => {
		const { g, group, built, added } = build();
		const stopHolder = added.subscribe(() => {});
		expect(() => group.release()).toThrow(/live subscribers/);
		stopHolder();
		g.derived([built], (x) => x, { name: "outside" });
		expect(() => group.release()).toThrow(/still depends on/);
		for (const s of [built, added]) {
			expect(s.status.output).not.toBe("completed");
			s.set(7);
			expect(s.cache).toBe(7);
		}
	});

	it("no write lands between the release and the end", () => {
		const { g, group, built } = build();
		const writes: string[] = [];
		const stop = observeTopology(g).subscribe((event) => {
			if (event.kind !== "node-released" || event.path !== "view/built") return;
			try {
				built.set(3);
				writes.push("written");
			} catch (error) {
				writes.push(String(error));
			}
		});
		group.release();
		stop();
		expect(writes).toHaveLength(1);
		expect(writes[0]).toMatch(ENDED);
	});

	it("a state the caller already ended is skipped", () => {
		const { group, built } = build();
		built.error("before");
		group.release();
		expect(flat(record(built))).toEqual([["START"], ["DATA", 1], ["ERROR", "before"]]);
	});

	it("processBundle.dispatch after release is refused by the ended dispatch input", () => {
		const g = graph();
		const process = processBundle(g, {
			name: "process",
			initialState: { count: 0 },
			reduce: (_command, state) => ({ state }),
		});
		process.release();
		expect(() => process.dispatch({ id: "late", type: "run", payload: {} })).toThrow(ENDED);
	});

	it("a direct graph release ends its states too (releaseGraphNodes, cold construction abort)", () => {
		const g = graph();
		const s = g.state(1, { name: "s" });
		releaseGraphNodes(g, [s]);
		expect(() => s.set(2)).toThrow(ENDED);

		const scope = prepareConstruction(g, {
			name: "c",
			epoch: 1,
			inputs: [],
			names: ["c/startup", "c/a"],
		});
		scope.startupSource();
		const a = scope.node([], null, { name: "c/a", initial: 1 }) as StateNode<number>;
		expect(() => scope.abort(new Error("seal failed"))).toThrow();
		expect(() => a.set(2)).toThrow(ENDED);
	});

	it("a node already in another live group is refused by a second add, and nothing changes", () => {
		// The user's decision of 2026-11-30: a node belongs to at most one topology group.
		const g = graph();
		const first = topology.group(g, { name: "first" });
		const second = topology.group(g, { name: "second" });
		const built = first.state(1, { name: "built" });
		const added = first.add(g.state(2, { name: "added" }));
		const sum = first.derived([built, added], (x, y) => x! + y!, { name: "sum" });
		const other = second.state(3, { name: "other" });
		for (const node of [built, added, sum])
			expect(() => second.add(node)).toThrow(/already a member of topology group 'first'/);
		// The node's registration is as it was.
		expect(g.find("built")).toBe(built);
		expect(g.find("added")).toBe(added);
		expect(g.find("sum")).toBe(sum);
		expect(ids(g)).toEqual(["built", "added", "sum", "other"]);
		// The second group's members are as they were: its release takes only "other".
		second.release();
		expect(ids(g)).toEqual(["built", "added", "sum"]);
		expect(() => other.set(5)).toThrow(ENDED);
		built.set(4);
		expect(built.cache).toBe(4);
		// The first group's members are as they were: its release takes all three.
		first.release();
		expect(ids(g)).toEqual([]);
		expect(() => built.set(5)).toThrow(ENDED);
		expect(() => added.set(5)).toThrow(ENDED);
	});

	it("the refusal names an unnamed group by a stable label", () => {
		const g = graph();
		const unnamed = topology.group(g);
		const s = unnamed.state(1, { name: "s" });
		expect(() => topology.group(g, { name: "second" }).add(s)).toThrow(
			/already a member of an unnamed topology group/,
		);
		expect(g.find("s")).toBe(s);
	});

	it("adding a node again to its own group is a no-op that returns it", () => {
		const g = graph();
		const group = topology.group(g, { name: "group" });
		const s = group.state(1, { name: "s" });
		expect(group.add(s)).toBe(s);
		group.release();
		expect(g.find("s")).toBeUndefined();
		expect(() => s.set(2)).toThrow(ENDED);
	});

	it("after its group's release a node cannot be added to any group (it is unregistered)", () => {
		const g = graph();
		const first = topology.group(g, { name: "first" });
		const s = first.state(1, { name: "s" });
		first.release();
		const second = topology.group(g, { name: "second" });
		expect(() => second.add(s)).toThrow(/not a registered graph node/);
		expect(() => topology.group(g, { name: "third" }).add(s)).toThrow(
			/not a registered graph node/,
		);
	});

	it("a group whose release was refused keeps its nodes: another group still cannot add them", () => {
		const g = graph();
		const first = topology.group(g, { name: "first" });
		const s = first.state(1, { name: "s" });
		const stop = s.subscribe(() => {});
		expect(() => first.release()).toThrow(/live subscribers/);
		expect(() => topology.group(g, { name: "second" }).add(s)).toThrow(
			/already a member of topology group 'first'/,
		);
		stop();
		first.release();
		expect(g.find("s")).toBeUndefined();
	});

	it("after release a holder may subscribe to a computed member; over ended states only it runs once and ends", () => {
		const { group, built, added } = build();
		const sum = group.derived([built, added], (x, y) => x! + y!, { name: "view/sum" });
		group.release();
		const seen = record(sum);
		expect(flat(seen)).toEqual([["START"], ["DATA", 3], ["COMPLETE"]]);
		expect(sum.status.output).toBe("completed");
	});

	it("after release a computed member that still depends on a live outside node keeps running", () => {
		const g = graph();
		const source = g.state(1, { name: "source" });
		const group = topology.group(g, { name: "view" });
		const s = group.state(10, { name: "view/s" });
		const d = group.derived([source, s], (x, y) => x! + y!, { name: "view/d" });
		group.release();
		const seen = record(d);
		expect(datas(seen)).toEqual([11]);
		source.set(2);
		expect(datas(seen)).toEqual([11, 12]);
		expect(d.status.output).not.toBe("completed");
		expect(g.find("view/d")).toBeUndefined();
		source.complete();
		expect(flat(seen).at(-1)).toEqual(["COMPLETE"]);
	});
});

describe("review finding 5: a fixed slot id never takes over a node the operator did not make", () => {
	it("refuses to build a switchMap whose slot id a derived holds", () => {
		const g = graph();
		const src = g.state(10, { name: "src" });
		const mine = g.derived([src], (v: number) => v + 1, { name: "view/inner" });
		const outer = g.state("a", { name: "outer" });
		expect(() =>
			g.initNode(
				switchMap((k: string) => g.find(k) as Node<unknown>),
				[outer],
				{
					name: "view",
				},
			),
		).toThrow(/view\/inner/);
		expect(g.find("view")).toBeUndefined();
		expect(g.definition(mine).deps).toEqual([src]);
	});

	it("refuses to build a switchMap whose slot id a state holds", () => {
		const g = graph();
		g.state(0, { name: "view/inner" });
		const outer = g.state("a", { name: "outer" });
		expect(() =>
			g.initNode(
				switchMap((k: string) => g.find(k) as Node<unknown>),
				[outer],
				{
					name: "view",
				},
			),
		).toThrow(/view\/inner/);
	});

	it("ends with ERROR naming the collision when the id is taken after the build", () => {
		for (const kind of ["derived", "state"] as const) {
			const g = graph();
			const src = g.state(10, { name: "src" });
			g.state("A", { name: "a" });
			const outer = g.state("a", { name: "outer" });
			const view = g.initNode(
				switchMap((k: string) => g.find(k) as Node<unknown>),
				[outer],
				{ name: "view" },
			);
			const mine =
				kind === "derived"
					? g.derived([src], (v: number) => v + 1, { name: "view/inner" })
					: g.state(0, { name: "view/inner" });
			const mineSeen = record(mine);
			const seen = record(view);
			expect(errors(seen)).toEqual([expect.stringMatching(/view\/inner/)]);
			expect(g.definition(mine).deps).toEqual(kind === "derived" ? [src] : []);
			expect(datas(mineSeen)).toEqual([kind === "derived" ? 11 : 0]);
		}
	});

	it("catchError refuses a slot id a user's node holds", () => {
		const g = graph();
		const src = g.state(1, { name: "src" });
		g.derived([src], (v: number) => v * 100, { name: "shown/inner" });
		const live = g.state("live", { name: "live" });
		const fb = g.state("fallback", { name: "fb" });
		expect(() =>
			g.initNode(
				catchError(() => fb),
				[live],
				{ name: "shown" },
			),
		).toThrow(/shown\/inner/);
	});
});

describe("review finding 6: a deactivated higher-order operator frees its slots", () => {
	it("frees its slots at deactivation, and a group release takes them with the operator", () => {
		const g = graph();
		const outer = g.state("A", { name: "outer" });
		const grp = topology.group(g, { name: "grp" });
		grp.state(1, { name: "A" });
		const sw = grp.initNode(
			switchMap((v: string) => g.find(v) as Node<unknown>),
			[outer],
			{ name: "sw" },
		);
		sw.subscribe(() => {})();
		expect(g.definition("sw/inner").deps).toEqual([]);
		expect(() => grp.release()).not.toThrow();
		expect(ids(g)).toEqual(["outer"]);
		expect(() => g.node([], null, { name: "sw/inner" })).toThrow(/released/);
	});

	it("a restored operator's slots are released with it", () => {
		const g = graph();
		const outer = g.state("A", { name: "outer" });
		g.state(1, { name: "A" });
		let cur: Graph = g;
		const pick = define("pickA", (v: string) => cur.find(v) as Node<unknown>);
		record(g.initNode(switchMap(pick), [outer], { name: "sw" }));
		const g2 = restoreGraph(g.checkpoint(), {
			registry: restoreRegistry([pick], defaultRestoreRegistry),
		});
		cur = g2;
		expect(g2.definition("sw/inner").deps).toEqual([g2.find("A")]);
		const grp = topology.group(g2, { name: "grp" });
		grp.add(g2.find("sw") as Node<unknown>);
		// Never activated in the restored graph: its slot still follows A, and goes with it.
		grp.release();
		expect(ids(g2)).toEqual(["outer", "A"]);
		expect(g2.find("sw/inner")).toBeUndefined();
	});

	it("a catchError that switched frees its slot at deactivation", () => {
		const g = graph();
		const live = g.state("live", { name: "live" });
		const fb = g.state("F", { name: "fb" });
		const shown = g.initNode(
			catchError(() => fb),
			[live],
			{ name: "shown" },
		);
		const stop = shown.subscribe(() => {});
		live.error("boom");
		expect(g.definition("shown/inner").deps).toEqual([fb]);
		stop();
		expect(g.definition("shown/inner").deps).toEqual([]);
	});
});

describe("review finding 7: a refused build leaves nothing registered", () => {
	it("retry with the wrong inputs or a taken name registers nothing", () => {
		const g = graph();
		const a = g.state(1, { name: "a" });
		const b = g.state(2, { name: "b" });
		expect(() => retry(g, { of: take(1) as never, deps: [a, b], name: "r" })).toThrow();
		expect(() =>
			retry(g, { of: map((v: number) => v) as never, deps: [a, a], name: "r2" }),
		).toThrow();
		g.state(0, { name: "r3/inner" });
		expect(() => retry(g, { of: map((v: number) => v) as never, deps: [a], name: "r3" })).toThrow();
		expect(ids(g)).toEqual(["a", "b", "r3/inner"]);
		expect(() => retry(g, { of: take(1) as never, deps: [a], name: "r" })).not.toThrow();
	});

	it("pausable whose name is taken registers nothing", () => {
		const g = graph();
		const p = g.state(1, { name: "p" });
		expect(() => pausable(g, p, { name: "p" })).toThrow();
		expect(ids(g)).toEqual(["p"]);
	});
});

describe("review finding 8: a construction scope's operator host knows its node's id", () => {
	it("a switchMap and a catchError built in a construction scope place their slots", () => {
		const g = graph();
		const outer = g.state("a", { name: "outer" });
		const a = g.state(1, { name: "a" });
		const scope = prepareConstruction(g, {
			name: "run",
			epoch: 1,
			inputs: [outer, a],
			names: ["run/sw", "run/ce"],
		});
		const sw = scope.initNode(
			switchMap((k: string) => g.find(k) as Node<unknown>),
			[outer as Node<unknown>],
			{ name: "run/sw" },
		);
		const ce = scope.initNode(
			catchError(() => a),
			[outer as Node<unknown>],
			{ name: "run/ce" },
		);
		const seenSw = record(sw);
		const seenCe = record(ce);
		outer.error("boom");
		expect(datas(seenSw)).toEqual([1]);
		expect(errors(seenSw)).toEqual(["boom"]);
		expect(errors(seenCe)).toEqual([]);
		expect(datas(seenCe)).toEqual(["a", 1]);
	});
});

describe("review finding 9: a restored first run is the marked first run of a request node", () => {
	it("a request written while the restored node was inactive is not served at activation", () => {
		const fn = (ctx: Ctx) => {
			const w = requestWrites(ctx, 1);
			if (w !== null) ctx.down([["DATA", `served:${JSON.stringify(w)}`]]);
		};
		const build = (g: Graph) => {
			const src = g.state(1, { name: "src" });
			const req = g.state<boolean>(undefined as never, { name: "req" });
			return g.node([src, req], fn, {
				name: "snap",
				setup: markRequestFirstRun,
				recipe: { ref: "snap" },
			});
		};
		const g = graph();
		record(build(g));
		const g2 = restoreGraph(g.checkpoint(), {
			registry: {
				...defaultRestoreRegistry,
				snap: { ref: "snap", build: () => ({ fn, setup: markRequestFirstRun }) },
			},
		});
		(g2.find("req") as StateNode<boolean>).set(true);
		const seen = record(g2.find("snap") as Node<unknown>);
		expect(datas(seen)).toEqual([]);
		(g2.find("req") as StateNode<boolean>).set(true);
		expect(datas(seen)).toEqual(["served:[true]"]);
	});
});

describe("review finding 10: restore checks an operator's inputs as building it does", () => {
	const edited = (edit: (cp: { nodes: Array<Record<string, unknown>> }) => void) => {
		const g = graph();
		const a = g.state(1, { name: "a" });
		const b = g.state(2, { name: "b" });
		g.initNode(zip(), [a, b], { name: "z" });
		g.initNode(sample(), [a, b], { name: "smp" });
		g.initNode(take(1), [a], { name: "tk" });
		pausable(g, a, { name: "p" });
		const cp = JSON.parse(JSON.stringify(g.checkpoint()));
		edit(cp);
		return () => restoreGraph(cp, { registry: defaultRestoreRegistry });
	};
	const node = (cp: { nodes: Array<Record<string, unknown>> }, id: string) =>
		cp.nodes.find((n) => n.id === id) as Record<string, unknown>;
	it("refuses zip over [a, a], sample over [a] and take over [a, b]", () => {
		expect(
			edited((cp) => {
				node(cp, "z").deps = ["a", "a"];
			}),
		).toThrow(/not restorable: z: .*distinct/);
		expect(
			edited((cp) => {
				node(cp, "smp").deps = ["a"];
			}),
		).toThrow(/not restorable: smp: /);
		expect(
			edited((cp) => {
				node(cp, "tk").deps = ["a", "b"];
			}),
		).toThrow(/not restorable: tk: /);
	});

	it("refuses a pausable recipe with a config", () => {
		expect(
			edited((cp) => {
				(node(cp, "p").recipe as Record<string, unknown>).config = { anything: [1] };
			}),
		).toThrow(/not restorable: p: /);
	});
});

describe("review finding 11: capture names the first node in creation order it cannot save", () => {
	it("an earlier unregistered helper is named before a later registered node", () => {
		const g = graph();
		const outer = g.state(1, { name: "outer" });
		const mk = define("mk", (v: number, host) =>
			host.node([outer], (ctx: Ctx) => ctx.down([["DATA", v]])),
		);
		record(g.initNode(switchMap(mk), [outer], { name: "view" }));
		g.state(new Map() as never, { name: "late" });
		expect(() => g.checkpoint()).toThrow(/not restorable: ~[^:]*: local-only/);
	});
});

describe("review finding 12: a restart owner removes the abort listener of each delay", () => {
	it("leaves no abort listener per delayed retry", () => {
		let live = 0;
		const proto = AbortSignal.prototype as unknown as {
			addEventListener: (...a: unknown[]) => void;
			removeEventListener: (...a: unknown[]) => void;
		};
		const add = proto.addEventListener;
		const rem = proto.removeEventListener;
		proto.addEventListener = function (this: AbortSignal, ...a: unknown[]) {
			if (a[0] === "abort") live++;
			return add.apply(this, a);
		};
		proto.removeEventListener = function (this: AbortSignal, ...a: unknown[]) {
			if (a[0] === "abort") live--;
			return rem.apply(this, a);
		};
		try {
			const clock = manualClock();
			const g = graph({ timers: clock.timers });
			const s = g.state(0, { name: "s" });
			const r = retry(g, {
				of: map((v: number) => {
					if (v % 2 === 1) throw new Error("odd");
					return v;
				}) as never,
				deps: [s],
				maxAttempts: 1000,
				initialMs: 1,
				name: "r",
			});
			r.node.subscribe(() => {});
			const base = live;
			for (let i = 0; i < 50; i++) {
				s.set(2 * i + 1);
				clock.advance(1);
				s.set(2 * i + 2);
			}
			expect(live - base).toBeLessThanOrEqual(1);
		} finally {
			proto.addEventListener = add;
			proto.removeEventListener = rem;
		}
	});
});

describe("review finding 13: a restored producer reopens its work through its recipe's setup", () => {
	it("a timer-like producer ticks again after a restore", () => {
		const clock = manualClock();
		let opened = 0;
		const setup = (ctx: Ctx) => {
			opened += 1;
			const h = clock.timers.set(() => ctx.down([["DATA", "tick"]]), 10);
			return () => clock.timers.clear(h);
		};
		const fn = () => {};
		const g = graph();
		const p = g.producer(fn, { name: "p", recipe: { ref: "ticker" }, setup });
		const seen = record(p);
		clock.advance(10);
		expect(datas(seen)).toEqual(["tick"]);
		const cp = g.checkpoint();
		clock.drop();
		const g2 = restoreGraph(cp, {
			registry: {
				...defaultRestoreRegistry,
				ticker: { ref: "ticker", build: () => ({ fn, setup }) },
			},
		});
		const seen2 = record(g2.find("p") as Node<unknown>);
		expect(opened).toBe(2);
		clock.advance(10);
		expect(datas(seen2)).toEqual(["tick", "tick"]);
	});

	it("a derived with a recipe still refuses a setup", () => {
		const g = graph();
		const s = g.state(1);
		expect(() =>
			g.derived([s], (v) => v, { recipe: { ref: "d" }, setup: () => undefined }),
		).toThrow(/takes no setup/);
	});
});

describe("review finding 14: a project that throws mid-admission changes no slot", () => {
	it("mergeMap: a slot placed for an earlier value of the same run is not made", () => {
		const g = graph();
		const s = g.state(0, { name: "s" });
		const a = g.state("A", { name: "a" });
		const src = g.node(
			[s],
			(ctx: Ctx) => {
				for (const w of ctx.deps[0]!.waves)
					for (const v of w)
						if (v === 1)
							ctx.down([
								["DATA", 1],
								["DATA", 2],
							]);
			},
			{ name: "src" },
		);
		const mm = g.initNode(
			mergeMap((v: number) => {
				if (v === 2) throw new Error("no inner for 2");
				return a;
			}),
			[src as Node<number>],
			{ name: "mm" },
		);
		const seen = record(mm);
		s.set(1);
		expect(errors(seen)).toHaveLength(1);
		const slot = g.find("mm/inner");
		expect(slot === undefined || g.definition(slot).deps.length === 0).toBe(true);
	});
});

/**
 * Repairs of the re-review at a4921b4e. Each test failed on a4921b4e before its fix (the module
 * tests by an unhandled rejection from a late write to a state the release ended), except the
 * holder's write, which pins that dropping a module's late writes leaves a holder's write refused.
 * The local-container module's test is in local-container-postgresql.test.ts, with its fixtures.
 */
describe("re-review repairs", () => {
	const ENDED = /this node has ended \(R-terminals\)/;
	/** Unhandled rejections seen while `run` runs and for a few turns after it. */
	const unhandled = async (run: () => Promise<void>): Promise<unknown[]> => {
		const seen: unknown[] = [];
		const listener = (reason: unknown) => seen.push(reason);
		process.on("unhandledRejection", listener);
		try {
			await run();
			for (let k = 0; k < 3; k += 1) await new Promise((r) => setTimeout(r, 5));
		} finally {
			process.off("unhandledRejection", listener);
		}
		return seen;
	};
	afterEach(() => {
		vi.useRealTimers();
	});

	it("managed-cloud: work that ends after the dispose's release drops its write", async () => {
		const g = graph();
		let failStart: (error: unknown) => void = () => {};
		const runtime = managedCloudPostgresqlRuntime(g, {
			expirySweeps: [],
			cancellationRedeliveries: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			admittedRunRequests: [g.node([], null, { name: "admitted" }) as never],
			manifests: [g.node([], null, { name: "manifests" }) as never],
			readiness: [g.node([], null, { name: "readiness" }) as never],
			store: {
				compatibility: MANAGED_CLOUD_POSTGRESQL_CONTROL_STORE,
				schemaRevision: MANAGED_CLOUD_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
				start: () =>
					new Promise<void>((_resolve, reject) => {
						failStart = reject;
					}),
				send() {},
				close() {},
			} as never,
			authorizationRecheck: { compatibility: MANAGED_CLOUD_POSTGRESQL_COMPATIBILITY } as never,
		});
		const seen = await unhandled(async () => {
			// The dispose waits on the pending start at most 5 s, then releases the group and
			// reports the expired bound (graphrefly-ts:D195 (2)).
			vi.useFakeTimers();
			const disposing = runtime.dispose().catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(5_001);
			expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
			vi.useRealTimers();
			expect(ids(g).some((id) => id.endsWith("/issues"))).toBe(false);
			failStart(new TypeError("Control-store late failure"));
		});
		expect(seen).toEqual([]);
		// The release ended the issues state; the late failure wrote nothing to it: its last value is
		// the timed-out issue the close wrote before the release.
		const issues = record(runtime.issues as Node<unknown>);
		expect(datas(issues)).toEqual([expect.objectContaining({ code: "dispose-timed-out" })]);
		expect(flat(issues).at(-1)?.[0]).toBe("COMPLETE");
	});

	it("customer-hosted: a transport start that fails after the release drops its issue", async () => {
		const g = graph();
		let failStart: (error: unknown) => void = () => {};
		const runtime = customerHostedPostgresqlRuntime(g, {
			expirySweepNodes: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			approvedRunRequestNodes: [],
			releaseNodes: [],
			enrollmentNodes: [],
			readinessNodes: [],
			store: {
				compatibility: CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
				schemaRevision: CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
				start: () =>
					new Promise<void>((_resolve, reject) => {
						failStart = reject;
					}),
				send() {},
				close() {},
			} as never,
			trust: {} as never,
			workerDriver: {} as never,
		});
		const seen = await unhandled(async () => {
			// The dispose waits on the pending start at most 5 s, then releases the group and
			// reports the expired bound (graphrefly-ts:D195 (2)).
			vi.useFakeTimers();
			const disposing = runtime.dispose().catch((error: unknown) => error);
			await vi.advanceTimersByTimeAsync(5_001);
			expect(await disposing).toMatchObject({ name: "DisposeTimedOutError" });
			vi.useRealTimers();
			expect(ids(g).some((id) => id.endsWith("/issues"))).toBe(false);
			failStart(new Error("late transport failure"));
		});
		expect(seen).toEqual([]);
		// The late failure wrote nothing: the issues state's last value is the timed-out issue the
		// close wrote before the release.
		const issues = record(runtime.issues as Node<unknown>);
		expect(datas(issues)).toEqual([expect.objectContaining({ code: "dispose-timed-out" })]);
		expect(flat(issues).at(-1)?.[0]).toBe("COMPLETE");
	});

	it("a holder's write to a released module's ended state is still refused", async () => {
		const g = graph();
		const runtime = customerHostedPostgresqlRuntime(g, {
			expirySweepNodes: [],
			inputs: g.node([], null, { name: "inputs" }) as never,
			approvedRunRequestNodes: [],
			releaseNodes: [],
			enrollmentNodes: [],
			readinessNodes: [],
			store: {
				compatibility: CUSTOMER_HOSTED_POSTGRESQL_CONTROL_STORE,
				schemaRevision: CUSTOMER_HOSTED_POSTGRESQL_SCHEMA_REVISION,
				close() {},
			} as never,
			transport: {
				protocolRevision: CUSTOMER_HOSTED_POSTGRESQL_PROTOCOL,
				start() {},
				close() {},
			} as never,
			trust: {} as never,
			workerDriver: {} as never,
		});
		await runtime.dispose();
		expect(() =>
			(runtime.issues as StateNode<unknown>).set({ code: "x", message: "x", severity: "error" }),
		).toThrow(ENDED);
	});

	it("a group refuses to add an operator's inner slot, naming the operator", () => {
		const g = graph();
		const src = g.state(1, { name: "src" });
		const inner = g.state(10, { name: "innerSrc" });
		const a = topology.group(g, { name: "A" });
		const op = a.initNode(
			switchMap(() => inner),
			[src],
			{ name: "op" },
		);
		op.subscribe(() => {})();
		const slot = g.find("op/inner") as Node<unknown>;
		expect(slot).toBeDefined();
		const b = topology.group(g, { name: "B" });
		expect(() => b.add(slot)).toThrow(/'op\/inner' is an inner slot of operator 'op'/);
		// Its own operator's group refuses it as well: the slot goes with the operator.
		expect(() => a.add(slot)).toThrow(/'op\/inner' is an inner slot of operator 'op'/);
		b.release();
		expect(g.find("op/inner")).toBe(slot);
		// The operator still runs.
		const seen = record(op);
		expect(errors(seen)).toEqual([]);
		expect(datas(seen).at(-1)).toBe(10);
	});

	it("a graph release refuses an inner slot without its operator, naming the operator", () => {
		const g = graph();
		const src = g.state(1, { name: "src" });
		const inner = g.state(10, { name: "innerSrc" });
		const fb = g.state(5, { name: "fb" });
		const op = g.initNode(
			switchMap(() => inner),
			[src],
			{ name: "op" },
		);
		op.subscribe(() => {})();
		const shown = g.initNode(
			catchError(() => fb),
			[src],
			{ name: "shown" },
		);
		const stop = shown.subscribe(() => {});
		src.error("boom");
		stop();
		for (const [slot, owner] of [
			["op/inner", "op"],
			["shown/inner", "shown"],
		] as const) {
			const node = g.find(slot) as Node<unknown>;
			expect(() => releaseGraphNodes(g, [node])).toThrow(
				new RegExp(`'${slot.replace("/", "\\/")}' is an inner slot of operator '${owner}'`),
			);
			expect(g.find(slot)).toBe(node);
		}
		expect(ids(g)).toContain("op/inner");
		// Released with its operator in the same call, it goes.
		releaseGraphNodes(g, [op, g.find("op/inner") as Node<unknown>]);
		expect(g.find("op/inner")).toBeUndefined();
		expect(g.find("op")).toBeUndefined();
		releaseGraphNodes(g, [shown]);
		expect(g.find("shown/inner")).toBeUndefined();
	});

	it("a released operator that a holder runs says its node was released", () => {
		const g = graph();
		const src = g.state<number>(undefined as never, { name: "src" });
		const inner = g.state(10, { name: "innerSrc" });
		const fb = g.state(5, { name: "fb" });
		const a = topology.group(g, { name: "A" });
		const op = a.initNode(
			switchMap(() => inner),
			[src],
			{ name: "op" },
		);
		const shown = a.initNode(
			catchError(() => fb),
			[src],
			{ name: "shown" },
		);
		a.release();
		const seenOp = record(op);
		const seenShown = record(shown);
		src.set(1);
		src.error("boom");
		expect(String(errors(seenOp)[0])).toMatch(
			/switchMap: its node 'op' was released from its graph/,
		);
		expect(String(errors(seenShown)[0])).toMatch(
			/catchError: its node 'shown' was released from its graph/,
		);
	});

	it("an unnamed group names itself as it is named by another group", () => {
		const g = graph();
		const named = topology.group(g, { name: "A" });
		const s = named.state(1, { name: "s" });
		const unnamed = topology.group(g);
		expect(() => unnamed.add(s)).toThrow(
			/^an unnamed topology group: the node is already a member of topology group 'A'/,
		);
		unnamed.release();
		expect(() => unnamed.state(1)).toThrow(/^an unnamed topology group has been released/);
	});
});

void StateNode;
