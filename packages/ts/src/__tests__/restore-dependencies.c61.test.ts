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
	reduce,
	restoreGraph,
	retry,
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
