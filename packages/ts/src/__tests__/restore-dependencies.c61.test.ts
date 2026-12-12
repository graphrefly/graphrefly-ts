/**
 * C-61, R-checkpoint@4 (graphrefly:D836): a restore refuses a node over dependencies building it
 * would not give it, such as a number it does not take or one twice. Every built-in recipe here is
 * built once; each node's saved dependencies are then edited, one edit per restore, as a checkpoint
 * edited by hand would have them.
 */
import { describe, expect, it, vi } from "vitest";
import {
	auditTime,
	buffer,
	bufferCount,
	bufferTime,
	type Ctx,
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
	type GraphRecipeFactory,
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

// The follow-up to Codex's fourth re-review, 2026-12-12: an operator that keeps its inner in a slot
// of its own rewires to it, and a slot is a computed node (R-node@4). A live operator saves it as a
// dependency of its lifetime, so one whose record is a state's is refused, naming the operator.
describe("C-61: a live operator whose inner slot is a state is not restored", {
	timeout: 60_000,
}, () => {
	const named = define("c61.named", (name: string) => current?.find(name) as Node<unknown>, {
		registry,
	});
	const double = define("c61.double", (v: number) => v * 2, { registry });
	const operators = {
		switchMap: () => switchMap(follow),
		mergeMap: () => mergeMap(follow),
		concatMap: () => concatMap(follow),
		exhaustMap: () => exhaustMap(follow),
		catchError: () => catchError(recover),
	};
	type Name = keyof typeof operators;
	const names = Object.keys(operators) as Name[];
	const saved = (g: Graph) => JSON.parse(JSON.stringify(g.checkpoint())) as GraphCheckpoint;

	/** `s` over a, its slot following b: active at the capture, or released before it. */
	function withSlot(name: Name, live: boolean): GraphCheckpoint {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state(1, { name: "a" });
		g.state(2, { name: "b" });
		g.initNode(map(double), [g.state(3, { name: "c" })], { name: "twice" });
		const s = g.initNode(operators[name]() as never, [a], { name: "s" }) as Node<unknown>;
		const stop = s.subscribe(() => {});
		if (name === "catchError") a.error("boom");
		if (!live) stop();
		return saved(g);
	}
	function slotAs(cp: GraphCheckpoint, node: string, slot = "s/inner"): GraphCheckpoint {
		const copy = JSON.parse(JSON.stringify(cp)) as GraphCheckpoint;
		const record = copy.nodes.find((n) => n.id === node);
		copy.nodes = copy.nodes.map((n) =>
			n.id === slot ? { ...JSON.parse(JSON.stringify(record)), id: slot, name: slot } : n,
		) as never;
		return copy;
	}
	const refusal = `not restorable: s: ${UNBUILT_DEPENDENCIES}`;

	it.each(names)("refuses a live %s whose slot is a state, once restored too", (name) => {
		const cp = withSlot(name, true);
		for (const checkpoint of [cp, saved(restore(cp))])
			expect(() => restore(slotAs(checkpoint, "b"))).toThrow(refusal);
	});

	it.each(
		names,
	)("restores a %s over its own slot, live and cold, and live over another computed node", (name) => {
		const live = withSlot(name, true);
		for (const [cp, over, sent] of [
			[live, "b", 5],
			[withSlot(name, false), "b", 5],
			[slotAs(live, "twice"), "c", 10],
		] as const) {
			const g = restore(saved(restore(cp)));
			current = g;
			const values: unknown[] = [];
			g.find("s")?.subscribe((wave) => {
				for (const m of wave) if (m[0] === "DATA") values.push(m[1]);
			});
			(g.find(over) as StateNode<number>).set(5);
			expect(values.at(-1)).toBe(sent);
			expect(g.find("s")?.status.output).toBe("open");
		}
	});

	it("refuses a live mergeMap over a state in its second slot as in its first", () => {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state("b", { name: "a" });
		g.state(2, { name: "b" });
		g.state(3, { name: "c" });
		const s = g.initNode(mergeMap(named) as never, [a], { name: "s" }) as Node<unknown>;
		s.subscribe(() => {});
		a.set("c");
		const cp = saved(g);
		expect(cp.nodes.find((n) => n.id === "s")?.lifetime?.deps).toEqual([
			"a",
			"s/inner",
			"s/inner1",
		]);
		expect(() => restore(cp)).not.toThrow();
		for (const slot of ["s/inner", "s/inner1"])
			expect(() => restore(slotAs(cp, "b", slot)), slot).toThrow(refusal);
	});

	it("refuses a retry's inner that is such an operator, naming the inner", () => {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state(1, { name: "a" });
		g.state(2, { name: "b" });
		retry(g, { of: switchMap(follow), deps: [a], maxAttempts: 2, name: "r" } as never);
		g.find("r")?.subscribe(() => {});
		const cp = saved(g);
		expect(() => restore(cp)).not.toThrow();
		expect(() => restore(slotAs(cp, "b", "r/inner/inner"))).toThrow(
			`not restorable: r/inner: ${UNBUILT_DEPENDENCIES}`,
		);
	});

	it("restores a host's own node that rewired to a state, under an operator's recipe name too", () => {
		for (const ref of ["c61.mine", "switchMap", "catchError"]) {
			const g = graph({ timers: manualClock().timers });
			const a = g.state(1, { name: "a" });
			const b = g.state(2, { name: "b" });
			const mine = (ctx: Ctx) => {
				if (ctx.deps.length === 1) ctx.rewire([a as Node<unknown>, b as Node<unknown>]);
				else ctx.down([["DATA", ctx.deps[1]?.value]]);
			};
			g.node([a as Node<unknown>], mine, { name: "n", recipe: { ref } }).subscribe(() => {});
			const r = restoreGraph(saved(g), {
				registry: { ...registry, [ref]: { ref, build: () => ({ fn: mine }) } },
			});
			const values: unknown[] = [];
			r.find("n")?.subscribe((wave) => {
				for (const m of wave) if (m[0] === "DATA") values.push(m[1]);
			});
			(r.find("b") as StateNode<number>).set(5);
			expect(values.at(-1), ref).toBe(5);
		}
	});

	it("restores a switchMap never run beside a host's state at its slot's name", () => {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state(1, { name: "a" });
		g.state(2, { name: "b" });
		g.initNode(switchMap(follow) as never, [a], { name: "s" });
		g.state(2, { name: "s/inner" });
		expect(() => restore(saved(g))).not.toThrow();
	});

	// Codex's fifth re-review, 2026-12-12, F5: what a live operator depends on is checked by what its
	// own function admits, not by which registry entry built it nor by its declared dependencies.
	type Saved = GraphCheckpoint["nodes"][number];
	function editing(cp: GraphCheckpoint, edit: (s: Saved) => void): GraphCheckpoint {
		const copy = JSON.parse(JSON.stringify(cp)) as GraphCheckpoint;
		edit(copy.nodes.find((n) => n.id === "s") as Saved);
		return copy;
	}
	/** The registry with each operator's entry copied, or calling the built-in one. */
	const standIns = [
		Object.fromEntries(names.map((ref) => [ref, { ...(defaultRestoreRegistry[ref] as object) }])),
		Object.fromEntries(
			names.map((ref) => {
				const entry = defaultRestoreRegistry[ref] as GraphRecipeFactory<unknown>;
				return [
					ref,
					{ ...entry, build: (config: unknown, ctx: never) => entry.build(config, ctx) },
				];
			}),
		),
	].map((entries) => ({ ...registry, ...entries }) as typeof registry);

	it("refuses a switched catchError over a state in its slot, its declared dependency edited to it too", () => {
		const cp = editing(slotAs(withSlot("catchError", true), "b"), (s) => {
			s.deps = ["s/inner"];
		});
		expect(() => restore(cp)).toThrow(refusal);
	});

	it.each(names)("refuses a live %s whose slot is a state under a stand-in entry", (name) => {
		for (const standIn of standIns) {
			const cp = withSlot(name, true);
			expect(() => restoreGraph(slotAs(cp, "b"), { registry: standIn })).toThrow(refusal);
			expect(() => restoreGraph(cp, { registry: standIn })).not.toThrow();
		}
	});

	it.each(names)("refuses a live %s over lifetime dependencies no run of it requests", (name) => {
		const cp = withSlot(name, true);
		// Another node in the slot's place, the slot twice, and the slot ahead of the source.
		for (const deps of [["a", "twice"], ["a", "s/inner", "s/inner"], ["s/inner", "a"], ["twice"]]) {
			const edited = editing(cp, (s) => {
				const lifetime = s.lifetime as NonNullable<Saved["lifetime"]>;
				const [received] = lifetime.received;
				s.lifetime = { ...lifetime, deps, received: deps.map(() => received) } as never;
			});
			expect(() => restore(edited), deps.join()).toThrow(refusal);
		}
	});

	it("refuses an operator marked as a producer, and any producer given a declared dependency", () => {
		for (const name of names) {
			const cp = editing(slotAs(withSlot(name, true), "b"), (s) => {
				s.recipe = { ...s.recipe, sugar: "producer" } as never;
			});
			expect(() => restore(cp), name).toThrow(refusal);
		}
		const g = graph({ timers: manualClock().timers });
		const a = g.state(1, { name: "a" });
		// Honest: one that rewired for its lifetime declares none and restores.
		const follows = (ctx: Ctx) => {
			if (ctx.deps.length === 0) ctx.rewire([a as Node<unknown>]);
			else ctx.down([["DATA", ctx.deps[0]?.value]]);
		};
		g.producer(follows, { name: "s", recipe: { ref: "c61.follows" } }).subscribe(() => {});
		const cp = saved(g);
		const withFollows = {
			registry: {
				...registry,
				"c61.follows": { ref: "c61.follows", build: () => ({ fn: follows }) },
			},
		};
		expect(cp.nodes.find((n) => n.id === "s")?.lifetime?.deps).toEqual(["a"]);
		expect(() => restoreGraph(cp, withFollows)).not.toThrow();
		const declared = editing(cp, (s) => {
			s.deps = ["a"];
		});
		expect(() => restoreGraph(declared, withFollows)).toThrow(refusal);
	});

	it.each(names)("restores an ended %s whatever lifetime its record holds", (name) => {
		for (const lifetime of [undefined, { received: 5 }, { deps: ["gone"], received: [] }]) {
			const cp = editing(slotAs(withSlot(name, true), "b"), (s) => {
				s.terminal = { kind: "COMPLETE" };
				if (lifetime !== undefined) s.lifetime = lifetime as never;
			});
			const got: unknown[] = [];
			const g = restore(cp);
			g.find("s")?.subscribe((wave) => got.push(...wave));
			expect(got).toEqual([["START"], ["DATA", 2], ["COMPLETE"]]);
			expect(saved(g).nodes.find((n) => n.id === "s")?.lifetime).toBeNull();
		}
	});

	// A slot that exists is replaced after the wave, and then the kernel refuses the rewire to one
	// that follows the operator: its state holds a slot its dependencies lack; nothing was edited.
	it.each(
		names,
	)("restores a %s whose rewire to an inner that depends on it was refused", (name) => {
		const g = graph({ timers: manualClock().timers });
		current = g;
		const a = g.state("b", { name: "a" });
		g.state(2, { name: "b" });
		const op =
			name === "catchError"
				? catchError(named as never)
				: { switchMap, mergeMap, concatMap, exhaustMap }[name](named as never);
		const s = g.initNode(op as never, [a], { name: "s" }) as Node<unknown>;
		// Its first lifetime makes the slot; its second is given the operator itself.
		const stop = s.subscribe(() => {});
		if (name === "catchError") a.error("b");
		stop();
		const cp = saved(g);
		expect(cp.nodes.find((n) => n.id === "s/inner")).toBeDefined();
		const r = restore(
			JSON.parse(JSON.stringify(cp).replace('"error":"b"', '"error":"s"')) as GraphCheckpoint,
		);
		current = r;
		if (name !== "catchError") (r.find("a") as StateNode<string>).set("s");
		const reported = vi.spyOn(console, "error").mockImplementation(() => {});
		r.find("s")?.subscribe(() => {});
		expect(reported).toHaveBeenCalled();
		reported.mockRestore();
		const ahead = saved(r).nodes.find((n) => n.id === "s");
		expect(ahead?.lifetime?.deps).toBeUndefined();
		expect(ahead?.lifetime?.state).toMatchObject(
			name === "catchError" ? { switched: true } : { inners: ["s/inner"] },
		);
		expect(saved(restore(saved(r))).nodes.find((n) => n.id === "s")).toEqual(ahead);
	});
});
