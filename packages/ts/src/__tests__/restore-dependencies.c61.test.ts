/**
 * C-61, R-checkpoint@4 (graphrefly:D836): a restore refuses a node over dependencies building it
 * would not give it, such as a number it does not take or one twice. Every built-in recipe here is
 * built once; each node's saved dependencies are then edited, one edit per restore, as a checkpoint
 * edited by hand would have them.
 */
import { describe, expect, it } from "vitest";
import {
	auditTime,
	buffer,
	bufferCount,
	bufferTime,
	catchError,
	concat,
	concatMap,
	debounce,
	defaultRestoreRegistry,
	define,
	delay,
	distinctUntilChanged,
	exhaustMap,
	filter,
	first,
	type Graph,
	type GraphCheckpoint,
	graph,
	last,
	map,
	merge,
	mergeMap,
	type Node,
	pairwise,
	pausable,
	pause,
	race,
	reactiveIndex,
	reactiveList,
	reactiveLog,
	reactiveMap,
	reduce,
	restoreGraph,
	retry,
	type StateNode,
	sample,
	scan,
	skip,
	switchMap,
	take,
	takeUntil,
	takeWhile,
	tap,
	throttle,
	timeout,
	valve,
	withLatestFrom,
	zip,
} from "../index.js";
import { manualClock } from "./helpers/manual-clock.js";

const registry = {
	...defaultRestoreRegistry,
	"c61.sum": { ref: "c61.sum", build: () => ({ fn: (p: number, q: number) => p + q }) },
};
const id = define("c61.id", (v: number) => v, { registry });
const yes = define("c61.yes", (_v: number) => true, { registry });
const add = define("c61.add", (acc: number, v: number) => acc + v, { registry });
let current: Graph | undefined;
/** The inner a higher-order operator or catchError follows: the state b of the graph built last. */
const inner = (): Node<unknown> => current?.find("b") as Node<unknown>;
const follow = define("c61.follow", (_v: unknown) => inner(), { registry });
const recover = define("c61.recover", (_error: unknown) => inner(), { registry });

function everyRecipe(): GraphCheckpoint {
	const g = graph({ timers: manualClock().timers });
	current = g;
	const a = g.state(1, { name: "a" });
	const b = g.state(2, { name: "b" });
	g.state(9, { name: "x" });
	const locks = g.state<readonly unknown[]>([], { name: "locks" });
	const one = [
		["map", map(id)],
		["filter", filter(yes)],
		["tap", tap(id)],
		["scan", scan(add, 0)],
		["reduce", reduce(add, 0)],
		["distinctUntilChanged", distinctUntilChanged()],
		["pairwise", pairwise()],
		["take", take(2)],
		["skip", skip(1)],
		["takeWhile", takeWhile(yes)],
		["first", first()],
		["last", last()],
		["bufferCount", bufferCount(2)],
		["debounce", debounce(5)],
		["throttle", throttle(5)],
		["auditTime", auditTime(5)],
		["delay", delay(5)],
		["bufferTime", bufferTime(5)],
		["timeout", timeout(5)],
		["switchMap", switchMap(follow)],
		["mergeMap", mergeMap(follow)],
		["concatMap", concatMap(follow)],
		["exhaustMap", exhaustMap(follow)],
		["catchError", catchError(recover)],
	] as const;
	for (const [name, op] of one) g.initNode(op as never, [a], { name });
	const two = [
		["withLatestFrom", withLatestFrom()],
		["valve", valve()],
		["sample", sample()],
		["takeUntil", takeUntil()],
		["buffer", buffer()],
	] as const;
	for (const [name, op] of two) g.initNode(op as never, [a, b], { name });
	g.initNode(pause() as never, [a, locks as Node<unknown>], { name: "pause" });
	for (const [name, op] of [
		["merge", merge()],
		["zip", zip()],
		["concat", concat()],
		["race", race()],
	] as const)
		g.initNode(op as never, [a, b], { name });
	g.derived([a, b], (p: number, q: number) => p + q, {
		name: "derived",
		recipe: { ref: "c61.sum" },
	});
	pausable(g, a, { name: "pausable" });
	retry(g, { of: map(id), deps: [a], maxAttempts: 2, name: "retry" });
	return JSON.parse(JSON.stringify(g.checkpoint())) as GraphCheckpoint;
}

const restore = (cp: GraphCheckpoint) =>
	restoreGraph(cp, { registry, timers: manualClock().timers });

function edited(cp: GraphCheckpoint, node: string, deps: readonly string[]): GraphCheckpoint {
	const copy = JSON.parse(JSON.stringify(cp)) as GraphCheckpoint;
	const found = copy.nodes.find((n) => n.id === node);
	if (found === undefined) throw new Error(`no node ${node}`);
	(found as { deps: readonly string[] }).deps = deps;
	return copy;
}

/** A node a built-in recipe builds; a callback's own recipe is the host's to check. */
const builtIn = (n: GraphCheckpoint["nodes"][number]) =>
	n.recipe !== undefined &&
	!n.recipe.ref.startsWith("c61.") &&
	n.recipe.ref !== "higherOrder.inner";

/** Every such refusal's reason, the same in every package (graphrefly:D836; the root's
 * spec/fixtures/d797-rereview.v1.json, checkpointReasons.unbuiltDependencies). */
const UNBUILT_DEPENDENCIES = "its dependencies are not those building it would give";

function refused(cp: GraphCheckpoint, node: string, deps: readonly string[]): void {
	let error: unknown;
	try {
		restore(edited(cp, node, deps));
	} catch (e) {
		error = e;
	}
	expect(error, `${node} over ${JSON.stringify(deps)}`).toBeInstanceOf(Error);
	expect((error as Error).message, `${node} over ${JSON.stringify(deps)}`).toBe(
		`not restorable: ${node}: ${UNBUILT_DEPENDENCIES}`,
	);
}

// Each case is a restore of the whole graph, some eighty in all.
describe("C-61: a restore refuses a node over dependencies building it would not give it", {
	timeout: 60_000,
}, () => {
	it("restores the unedited checkpoint", () => {
		expect(() => restore(everyRecipe())).not.toThrow();
	});

	it("refuses each built-in node over no dependency and over one of them twice", () => {
		const cp = everyRecipe();
		for (const n of cp.nodes.filter(builtIn)) {
			refused(cp, n.id, []);
			refused(cp, n.id, [...n.deps, n.deps[0] as string]);
		}
	});

	it("refuses a node of two inputs over its first alone, and names a builder never gives", () => {
		const cp = everyRecipe();
		for (const node of [
			"withLatestFrom",
			"valve",
			"pause",
			"sample",
			"takeUntil",
			"buffer",
			"pausable",
		])
			refused(cp, node, ["a"]);
		for (const n of cp.nodes.filter(builtIn))
			if (n.deps.length === 1 && n.id !== "pausable/locks") refused(cp, n.id, ["a", "x"]);
		refused(cp, "concat", ["b"]);
		refused(cp, "concat", ["x"]);
		refused(cp, "retry", ["x", "retry/inner", "retry/restart"]);
		expect(() => restore(edited(cp, "merge", ["b", "x", "a"]))).not.toThrow();
		expect(() => restore(edited(cp, "map", ["x"]))).not.toThrow();
	});

	it("refuses a restored derived over no dependency and over one twice", () => {
		const cp = everyRecipe();
		refused(cp, "derived", []);
		refused(cp, "derived", ["a", "a"]);
	});
});

/** A cold graph's checkpoint: what was subscribed is unsubscribed first, as C-61's graphs are. */
function coldCheckpoint(g: Graph, subscribed: readonly Node<unknown>[], then?: () => void) {
	const stops = subscribed.map((n) => n.subscribe(() => {}));
	then?.();
	for (const stop of stops) stop();
	return JSON.parse(JSON.stringify(g.checkpoint())) as GraphCheckpoint;
}

// The re-review of 2026-12-09 (its findings F1 to F3): what the edits above did not reach.
describe("C-61: what the re-review of 2026-12-09 found a restore still built", {
	timeout: 60_000,
}, () => {
	it("refuses a pausable whose lock state is not a plain state, and keeps one lock state shared by two (F1)", () => {
		const cp = everyRecipe();
		// The right count and the wrong role: its second dependency is a computed node (R-pause@2).
		refused(cp, "pausable", ["a", "concat"]);
		expect(() => restore(edited(cp, "pausable", ["x", "pausable/locks"]))).not.toThrow();

		const g = graph({ timers: manualClock().timers });
		const a = g.state(1, { name: "a" });
		const b = g.state(2, { name: "b" });
		const p = pausable(g, a, { name: "p" });
		pausable(g, b, { name: "q", locks: p });
		const restored = restore(coldCheckpoint(g, []));
		const [input, locks] = restored.definition("q").deps;
		expect(input).toBe(restored.find("b"));
		expect(locks).toBe(restored.find("p/locks"));
	});

	it("refuses a restart owner whose restart state is a computed node (re-review 3 item E)", () => {
		const cp = everyRecipe();
		const computed = cp.nodes.find((n) => n.id === "map");
		const copy = JSON.parse(JSON.stringify(cp)) as GraphCheckpoint;
		copy.nodes = copy.nodes.map((n) =>
			n.id === "retry/restart" ? { ...JSON.parse(JSON.stringify(computed)), id: n.id } : n,
		) as never;
		expect(() => restore(copy)).toThrow(`not restorable: retry: ${UNBUILT_DEPENDENCIES}`);
	});

	// Codex's fourth re-review of 2026-12-11, finding 1: a restart replaces the inner, which a state
	// never is (R-restart@3, R-node@4).
	const innerAs = (cp: GraphCheckpoint, node: string): GraphCheckpoint => {
		const copy = JSON.parse(JSON.stringify(cp)) as GraphCheckpoint;
		const record = cp.nodes.find((n) => n.id === node);
		copy.nodes = copy.nodes.map((n) =>
			n.id === "retry/inner" ? { ...JSON.parse(JSON.stringify(record)), id: n.id } : n,
		) as never;
		return copy;
	};

	it("refuses a restart owner whose inner is a state (re-review 4 finding 1)", () => {
		expect(() => restore(innerAs(everyRecipe(), "b"))).toThrow(
			`not restorable: retry: ${UNBUILT_DEPENDENCIES}`,
		);
	});

	it("restores and restarts a restart owner over its inner, and over another computed node in its place", () => {
		const cp = everyRecipe();
		for (const checkpoint of [cp, innerAs(cp, "distinctUntilChanged"), innerAs(cp, "zip")]) {
			const restored = restore(checkpoint);
			const values: unknown[] = [];
			restored.find("retry")?.subscribe((wave) => {
				for (const m of wave) if (m[0] === "DATA") values.push(m[1]);
			});
			const before = values.length;
			const control = restored.find("retry/restart") as StateNode<number>;
			control.set((n) => (n ?? 0) + 1);
			expect(values.length).toBe(before + 1);
			expect(values.at(-1)).toEqual(values[0]);
			expect(restored.find("retry")?.status.output).toBe("open");
		}
	});

	it("refuses a state given a dependency, a collection's own state too, with the shared reason (F3)", () => {
		refused(everyRecipe(), "b", ["a"]);
		const g = graph({ timers: manualClock().timers });
		g.state(1, { name: "a" });
		reactiveList(g, [1], { name: "list" });
		reactiveMap(g, { name: "map" });
		const cp = coldCheckpoint(g, []);
		refused(cp, "list/delta", ["a"]);
		refused(cp, "map/intent", ["a"]);
	});

	it("refuses a collection's computed node over dependencies other than its own (F3)", () => {
		const g = graph({ timers: manualClock().timers });
		g.state(1, { name: "a" });
		g.state(2, { name: "b" });
		reactiveList(g, [1], { name: "list" });
		reactiveLog(g, [1], { name: "log" });
		reactiveIndex(g, { name: "idx" });
		reactiveMap(g, { name: "map" });
		const cp = coldCheckpoint(g, []);
		for (const id of ["list/snapshot", "log/snapshot", "idx/snapshot"]) {
			refused(cp, id, []);
			refused(cp, id, ["a", "b"]);
		}
		for (const id of ["map/apply", "map/snapshotPrep", "map/delta", "map/snapshot"]) {
			refused(cp, id, []);
			refused(cp, id, ["a"]);
		}
		expect(() => restore(cp)).not.toThrow();
	});

	it("refuses an inner slot over more than one node, and restores a free one over none (F2)", () => {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state(1, { name: "a" });
		g.state(2, { name: "b" });
		const e = g.state(3, { name: "e" });
		const s = g.initNode(switchMap(follow) as never, [a], { name: "s" }) as Node<unknown>;
		const c = g.initNode(catchError(recover) as never, [e], { name: "c" }) as Node<unknown>;
		const cp = coldCheckpoint(g, [s, c], () => e.error("boom"));
		// Cold: each slot was freed when its operator deactivated, and follows nothing.
		expect(cp.nodes.find((n) => n.id === "s/inner")?.deps).toEqual([]);
		expect(cp.nodes.find((n) => n.id === "c/inner")?.deps).toEqual([]);
		expect(() => restore(cp)).not.toThrow();
		expect(() => restore(edited(cp, "s/inner", ["b"]))).not.toThrow();
		for (const slot of ["s/inner", "c/inner"]) {
			refused(cp, slot, ["a", "b"]);
			refused(cp, slot, ["b", "b"]);
		}
	});
});
