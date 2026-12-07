import { describe, expect, it, vi } from "vitest";
import { persistAgenticMemoryRecords } from "../adapters/agentic-memory-storage.js";
import { wireBridge, wireBridgeAckDriver } from "../adapters/bridge.js";
import { wireEdgeGroupIn, wireEdgeGroupOut } from "../adapters/bridge-wire-edge-group.js";
import {
	openPersistentReactiveIndex,
	openPersistentReactiveList,
	openPersistentReactiveLog,
	openPersistentReactiveMap,
	persistReactiveCollection,
} from "../adapters/reactive-collection-storage.js";
import { reactiveIndex } from "../graph/data-structures/reactive-index.js";
import { reactiveList } from "../graph/data-structures/reactive-list.js";
import { reactiveLog } from "../graph/data-structures/reactive-log.js";
import { reactiveMap } from "../graph/data-structures/reactive-map.js";
import { type Graph, graph } from "../graph/graph.js";
import * as topology from "../graph/topology.js";
import type { Node } from "../node/node.js";
import { readinessMeasurements } from "../solutions/reactive-layout/measurements.js";
import { memoryKv } from "../storage/index.js";
import { constructors, type Input } from "./helpers/module-constructors.js";

function words(segment: string): string[] {
	return (segment.replace(/\d+$/, "").match(/[A-Z]?[a-z]+|[A-Z]+(?=[A-Z]|$)/g) ?? []).map((word) =>
		word.toLowerCase(),
	);
}
function checkName(name: string) {
	const segments = name.split("/");
	for (const segment of segments) expect(segment, name).toMatch(/^[a-z][a-zA-Z0-9]*$/);
	for (let i = 1; i < segments.length; i++) {
		const prefix = new Set(words(segments[i - 1]!));
		const repeated = words(segments[i]!).filter((word) => prefix.has(word));
		// Keep qualifiers that separate existing outputs or stages with identical child roles.
		const qualified =
			(segments[i] === "runtimeStatus" && prefix.has("runtime")) ||
			(segments[i - 1] === "agenticMemoryConsolidationApplication" &&
				["consolidation", "application", "applicationInput"].includes(segments[i]!));
		if (!qualified) expect(repeated, name).toEqual([]);
	}
}
describe("R-naming@1 public module default names", () => {
	it.each(constructors)("%s builds compliant node and group names", async (_name, build) => {
		const g = graph();
		const inputs = new Set<string>();
		const input: Input = (name) => {
			const id = `input/${name}`;
			inputs.add(id);
			return g.find(id) ?? g.node([], null, { name: id });
		};
		const groups: string[] = [];
		const original = topology.group;
		const spy = vi.spyOn(topology, "group").mockImplementation((host, opts) => {
			if (opts?.name) groups.push(opts.name);
			return original(host, opts);
		});
		try {
			await build(g, input);
			const nodes = g.describe().filter((node) => !inputs.has(node.id));
			expect(nodes.length).toBeGreaterThan(0);
			for (const node of nodes) {
				if (!node.id.startsWith("~")) checkName(node.id);
			}
			for (const name of groups) checkName(name);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("R-naming@1 semantic default names", () => {
	it.each([
		["agenticMemoryConsolidationApplicationBundle", "agenticMemoryConsolidationApplication/input"],
		[
			"agenticWorkItemMemoryApplicationRecipeBundle",
			"agenticWorkItemMemoryApplicationRecipe/input",
		],
		["agenticMemoryContextPackingBundle", "agenticMemoryContextPacking/packed"],
		["agenticMemoryRecordAdmissionPolicySourceBundle", "agenticMemoryRecordAdmissionPolicySource"],
		["imageSizeMeasurements", "imageSizeMeasurements"],
		["svgBoundsMeasurements", "svgBoundsMeasurements"],
		["reactNativeLayoutMeasurements", "reactNativeLayoutMeasurements"],
	])("preserves semantic words in %s", async (factory, expected) => {
		const g = graph();
		const input: Input = (name) =>
			g.find(`input/${name}`) ?? g.node([], null, { name: `input/${name}` });
		const entry = constructors.find(([name]) => name === factory);
		expect(entry, factory).toBeDefined();
		await entry![1](g, input);
		expect(g.find(expected), expected).toBeDefined();
	});
});

describe("R-naming@1 corresponding collection and aggregate roles", () => {
	it.each([
		["reactiveList", "reactiveList", "request", "snapshotRequest"],
		["reactiveLog", "reactiveLog", "request", "snapshotRequest"],
		["reactiveMap", "reactiveMap", "request", "snapshotRequest"],
		["reactiveIndex", "reactiveIndex", "request", "snapshotRequest"],
		["agenticMemoryRetentionBundle", "agenticMemoryRetention", "projection", "snapshot"],
		["agenticMemoryConsolidationBundle", "agenticMemoryConsolidation", "projection", "snapshot"],
		["agenticMemoryContextPackingBundle", "agenticMemoryContextPacking", "projection", "snapshot"],
		["agenticMemoryKgProjectionBundle", "agenticMemoryKgProjection", "projection", "snapshot"],
	])("exposes %s through its unchanged public handle", async (factory, scope, field, role) => {
		const g = graph();
		const input: Input = (name) =>
			g.find(`input/${name}`) ?? g.node([], null, { name: `input/${name}` });
		const entry = constructors.find(([name]) => name === factory);
		expect(entry, factory).toBeDefined();
		const result = (await entry![1](g, input)) as Record<string, Node<unknown>>;
		expect(result[field]).toBeDefined();
		expect(g.find(`${scope}/${role}`)).toBe(result[field]);
	});
});

describe("R-naming@1 deferred module construction", () => {
	it("names lazy collection views and binding nodes", () => {
		const g = graph();
		const list = reactiveList<number>(g);
		const source = g.node<number>([], null, { name: "source" });
		const stop1 = list.appendFrom(source),
			stop2 = list.appendFrom(source),
			stop3 = list.appendFrom(source);
		const map = reactiveMap<string, number>(g);
		const positive = (value: number) => value > 0;
		const selected = map.select(positive);
		expect(map.select(positive)).toBe(selected);
		map.select((value) => value < 0);
		map.select((value) => value === 0);
		const index = reactiveIndex<string, number>(g);
		const range = index.range("a", "z");
		expect(index.range("a", "z")).toBe(range);
		index.range("a", "b");
		index.range("c", "d");
		const log = reactiveLog<number>(g);
		const page = log.page(0, 2);
		expect(log.page(0, 2)).toBe(page);
		log.page(2, 4);
		log.page(4, 6);
		for (const node of g.describe()) if (!node.id.startsWith("~")) checkName(node.id);
		expect(g.describe().map((node) => node.id)).toEqual(
			expect.arrayContaining([
				"reactiveList/bind",
				"reactiveList/bind1",
				"reactiveList/bind2",
				"reactiveMap/select/delta",
				"reactiveMap/select1/delta",
				"reactiveMap/select2/delta",
				"reactiveIndex/range/delta",
				"reactiveIndex/range1/delta",
				"reactiveIndex/range2/delta",
				"reactiveLog/page/delta",
				"reactiveLog/page1/delta",
				"reactiveLog/page2/delta",
			]),
		);
		stop1();
		stop2();
		stop3();
	});
	it.each(
		constructors.filter(([name]) =>
			[
				"wireBridge",
				"wireBridgeAckDriver",
				"reactiveCascadingCache",
				"reactiveList",
				"messageBus",
				"readinessMeasurements",
				"workItemSeedProjector",
				"agenticMemoryContextPackingBundle",
			].includes(name),
		),
	)("allocates independent default scopes for %s", async (_name, build) => {
		const g = graph();
		const input: Input = (name) =>
			g.find(`input/${name}`) ?? g.node([], null, { name: `input/${name}` });
		await build(g, input);
		const before = new Set(g.describe().map((node) => node.id));
		await build(g, input);
		const added = g.describe().filter((node) => !before.has(node.id));
		expect(added.length).toBeGreaterThan(0);
		for (const node of added) if (!node.id.startsWith("~")) checkName(node.id);
	});
	it("keeps readiness payload identity separate from its generated node name", () => {
		const g = graph();
		const readiness = g.state({ ready: true }, { name: "input" });
		const facts = readinessMeasurements({ graph: g, readiness });
		const values: unknown[] = [];
		const stop = facts.subscribe((wave) => {
			for (const msg of wave) if (msg[0] === "DATA") values.push(msg[1]);
		});
		expect(values).toEqual([
			expect.arrayContaining([
				expect.objectContaining({
					targetId: "measurement-readiness",
					source: "measurement-readiness-measurements",
				}),
			]),
		]);
		stop();
	});
});

describe("public module input names", () => {
	it.each(constructors)("%s validates raw local scopes", async (_name, build) => {
		for (const suppliedName of ["bad::name", ":bad", "bad:"]) {
			const g = graph();
			const input: Input = (name) =>
				g.find(`input/${name}`) ?? g.node([], null, { name: `input/${name}` });
			const error = suppliedName.includes("::")
				? "name must not contain '::'"
				: "name must not start or end with ':'";
			await expect(async () => {
				await build(g, input, suppliedName);
			}).rejects.toThrow(new Error(error));
		}
	});
});

describe("module scope preflight", () => {
	it("does not consume a default scope when an edge name is refused", () => {
		for (const edge of ["bad::edge", ":edge", "edge:"]) {
			const g = graph();
			const frames = g.node([], null, { name: "frames" });
			const before = g.describe();
			expect(() => wireEdgeGroupIn(g, { group: "bridge", frames, edges: ["x", edge] })).toThrow();
			expect(g.describe()).toEqual(before);
			const incoming = wireEdgeGroupIn(g, { group: "bridge", frames, edges: ["x"] });
			expect(g.find("bridge/in/edges/x")).toBe(incoming.inbound.get("x"));
			expect(g.find("bridge/in1")).toBeUndefined();
		}
	});
	it("rejects dynamic wire scopes atomically while retaining explicitly named payload identities", () => {
		const g = graph();
		const frames = g.node<Uint8Array>([], null, { name: "frames" });
		const clock = g.state(0, { name: "clock" });
		const bridge = wireBridge(g, { sessionId: "session:" });
		for (const bad of [":bad", "bad:", "bad::name"]) {
			const error = bad.includes("::")
				? "name must not contain '::'"
				: "name must not start or end with ':'";
			const before = g.describe();
			expect(() => wireEdgeGroupIn(g, { group: bad, frames, edges: ["x"] })).toThrow(
				new Error(error),
			);
			expect(() => wireEdgeGroupOut(g, { group: bad, edges: { x: frames } })).toThrow(
				new Error(error),
			);
			expect(() => wireEdgeGroupIn(g, { group: "g", name: bad, frames, edges: ["x"] })).toThrow(
				new Error(error),
			);
			expect(g.describe()).toEqual(before);
		}
		const before = g.describe();
		expect(() => wireBridgeAckDriver(g, bridge, { timeoutMs: 1, clock })).toThrow(
			"name must not start or end with ':'",
		);
		expect(g.describe()).toEqual(before);
		expect(() =>
			wireEdgeGroupIn(g, { name: "explicit", group: "payload:", frames, edges: ["x"] }),
		).not.toThrow();
	});
	it("allocates around explicit and retired scopes without normalizing caller labels", () => {
		const g = graph();
		const first = reactiveList(g, [], { name: "reactiveList" });
		first.dispose();
		const second = reactiveList(g);
		const third = reactiveList(g);
		expect(g.find("reactiveList1/delta")).toBe(second.delta);
		expect(g.find("reactiveList2/delta")).toBe(third.delta);
		const custom = reactiveList(g, [], { name: "custom.name-with/a:b" });
		expect(g.find("custom.name-with/a:b/delta")).toBe(custom.delta);
	});
});

describe("naming preserves persistence contracts", () => {
	const openers = [
		[
			"reactiveList",
			(g: Graph, name?: string) =>
				openPersistentReactiveList(g, { snapshotStore: memoryKv(), name }),
		],
		[
			"reactiveLog",
			(g: Graph, name?: string) =>
				openPersistentReactiveLog(g, { snapshotStore: memoryKv(), name }),
		],
		[
			"reactiveMap",
			(g: Graph, name?: string) =>
				openPersistentReactiveMap(g, { snapshotStore: memoryKv(), name }),
		],
		[
			"reactiveIndex",
			(g: Graph, name?: string) =>
				openPersistentReactiveIndex(g, { snapshotStore: memoryKv(), name }),
		],
	] as const;
	it.each(openers)("keeps default and explicit recipe eligibility for %s", async (kind, open) => {
		const g = graph();
		const first = await open(g);
		const second = await open(g);
		const named = await open(g, "custom");
		expect(g.definition(first.collection.delta).recipe).toBeUndefined();
		expect(g.definition(second.collection.delta).recipe).toBeUndefined();
		expect(g.definition(named.collection.delta).recipe).toEqual(
			expect.objectContaining({ ref: `${kind}.delta` }),
		);
		expect(g.find("reactiveCollection/persistence/status")).toBe(first.persistence.status);
		expect(g.find("reactiveCollection/persistence1/status")).toBe(second.persistence.status);
		expect(g.find("custom/persistence/status")).toBe(named.persistence.status);
	});
	it("keeps an empty wrapper name on the default persistence scope", async () => {
		const g = graph();
		const opened = await openPersistentReactiveList(g, {
			name: "",
			storagePrefix: "store",
			snapshotStore: memoryKv(),
		});
		expect(g.find("reactiveCollection/persistence/status")).toBe(opened.persistence.status);
		expect(g.find("/persistence/status")).toBeUndefined();
	});
	it("keeps default storage keys independently of generated graph ids", async () => {
		const g = graph();
		const list = reactiveList(g, [1]);
		const listStore = memoryKv();
		const listPersistence = persistReactiveCollection(g, list, {
			kind: "reactiveList",
			snapshotStore: listStore,
		});
		await new Promise<void>((resolve) => listPersistence.snapshot(() => resolve()));
		expect(await listStore.list()).toContain("reactiveList.persistence/snapshot");
		const records = g.state([], { name: "records" });
		const recordStore = memoryKv();
		const recordPersistence = persistAgenticMemoryRecords(g, records, {
			snapshotStore: recordStore,
		});
		await new Promise<void>((resolve) => recordPersistence.snapshot(() => resolve()));
		expect(await recordStore.list()).toContain("agenticMemoryRecords.persistence/records.snapshot");
	});
});
