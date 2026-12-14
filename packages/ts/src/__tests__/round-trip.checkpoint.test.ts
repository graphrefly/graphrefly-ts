/**
 * R-checkpoint@6: what capture gives of a graph whose every recipe is how its instance was built is
 * restored. Every public function that builds a node with a recipe has a case here, cold (nothing
 * subscribed) and live (every node subscribed, then written to).
 *
 * Compared, the same in every package: the restore succeeds, and the restored graph's capture equals
 * the first one, each node's record in full and the creation order too. Where a replace moved a
 * dependency behind its dependent, restore builds it first (R-checkpoint), so there the records are
 * compared by id. Not compared: a state's `factory`, the display name its builder gave it, which a
 * restored state does not keep.
 */
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cqrs, cqrsCommandHandler, cqrsProjection, cqrsRestoreRegistry } from "../cqrs/index.js";
import {
	cqrsEventOutboxCommands,
	cqrsMessageAckCommands,
	cqrsMessagingRestoreRegistry,
} from "../cqrs/messaging.js";
import * as topology from "../graph/topology.js";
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
	empty,
	exhaustMap,
	filter,
	first,
	fromTimer,
	type Graph,
	type GraphCheckpoint,
	type GraphRestoreEntry,
	type GraphRestoreExtensionContext,
	graph,
	interval,
	last,
	latestAsync,
	map,
	merge,
	mergeMap,
	type Node,
	type NodeFn,
	never,
	type Operator,
	of,
	pairwise,
	pausable,
	pause,
	race,
	reactiveIndex,
	reactiveIndexOf,
	reactiveList,
	reactiveListOf,
	reactiveLog,
	reactiveLogOf,
	reactiveMap,
	reactiveMapOf,
	reduce,
	repeat,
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
	timer,
	valve,
	withLatestFrom,
	zip,
} from "../index.js";
import {
	breakerBundle,
	breakerRestoreRegistry,
	processBundle,
	processEffectRunner,
	processRestoreRegistry,
} from "../orchestration/index.js";
import {
	admissionHandoff,
	admissionHandoffRestoreRegistry,
} from "../patterns/admission-handoff.js";
import {
	keyedRateLimitAdmissionBundle,
	keyedRateLimitRestoreRegistry,
	localFixedWindowRateLimitBundle,
	localFixedWindowRateLimitRestoreRegistry,
} from "../rate-limit/index.js";
import { asState } from "./helpers/as-state.js";
import { constructors } from "./helpers/module-constructors.js";

/** Every recipe the package exports. */
const builtIn: Readonly<Record<string, GraphRestoreEntry>> = {
	...defaultRestoreRegistry,
	...cqrsRestoreRegistry,
	...cqrsMessagingRestoreRegistry,
	...processRestoreRegistry,
	...breakerRestoreRegistry,
	...keyedRateLimitRestoreRegistry,
	...localFixedWindowRateLimitRestoreRegistry,
	...admissionHandoffRestoreRegistry,
};

/** The graph a case is building, for a callback that gives one of its nodes. */
let current: Graph;
const toB = () => current.find("b") as Node<unknown>;
const fail = () => {
	throw new Error("no");
};

/** The host's named functions. */
const defined = {
	add: define("add", (acc: number, v: number) => acc + v),
	double: define("double", (v: number) => v * 2),
	yes: define("yes", () => true),
	same: define("same", (p: unknown, q: unknown) => p === q),
	nothing: define("nothing", () => {}),
	fail: define("fail", fail),
	toB: define("toB", toB),
	job: define("job", async (v: number) => v),
	clock: define("clock", () => 5),
	handler: define("handler", () => [{ type: "done", payload: 1 }]),
	fold: define("fold", (n: number) => n + 1),
	step: define("step", (_command: unknown, n: number) => ({ state: n + 1 })),
};
const registry: Record<string, GraphRestoreEntry> = { ...builtIn };
for (const d of Object.values(defined)) registry[d.ref] = d as GraphRestoreEntry;
/** The functions of the graph's own sugar nodes, each behind a recipe factory. */
const sugar = {
	one: ((ctx) => ctx.down([["DATA", 1]])) as NodeFn,
	plus: (v: number) => v + 1,
	ignore: () => {},
};
for (const [ref, fn] of Object.entries(sugar)) registry[ref] = { ref, build: () => ({ fn }) };

interface Case {
	readonly build: (g: Graph) => void;
	/** What a live graph does besides the writes to `a` and `b`. */
	readonly drive?: (g: Graph) => void;
}

const a = (g: Graph) => g.find("a") as Node<never>;
const b = (g: Graph) => g.find("b") as Node<never>;
const write = (g: Graph, id: string, value: unknown) =>
	asState(g.find(id) as Node<unknown>).set(value);
const unset = (g: Graph, name: string) => g.state<never>(undefined as never, { name });

/** An operator over `a`, or over `a` and `b`, named `op`. */
const over = (op: () => Operator<any, any>, deps: 0 | 1 | 2 = 1): Case => ({
	build: (g) => g.initNode(op(), [a(g), b(g)].slice(0, deps), { name: "op" }),
});

const { add, double, yes, same, nothing } = defined;
const inner = defined.toB as any;
const cases: Record<string, Case> = {
	state: { build: (g) => g.state({ x: 1 }, { name: "s" }) },
	"producer, derived and effect": {
		build: (g) => {
			g.producer(sugar.one, { name: "p", recipe: { ref: "one" } });
			g.derived([a(g)], sugar.plus, { name: "d", recipe: { ref: "plus" } });
			g.effect([a(g)], sugar.ignore, { name: "e", recipe: { ref: "ignore" } });
		},
	},
	map: over(() => map(double)),
	filter: over(() => filter(yes)),
	tap: over(() => tap(nothing)),
	scan: over(() => scan(add, 0)),
	reduce: over(() => reduce(add, 0)),
	distinctUntilChanged: over(() => distinctUntilChanged()),
	"distinctUntilChanged with its own comparison": over(() => distinctUntilChanged(same)),
	take: over(() => take(9)),
	"take, ended": over(() => take(2)),
	skip: over(() => skip(1)),
	takeWhile: over(() => takeWhile(yes)),
	first: over(() => first()),
	last: over(() => last()),
	merge: over(() => merge(), 2),
	pairwise: over(() => pairwise()),
	withLatestFrom: over(() => withLatestFrom(), 2),
	zip: over(() => zip(), 2),
	concat: over(() => concat(), 2),
	"concat, at its second source": {
		...over(() => concat(), 2),
		drive: (g) => asState(a(g)).complete(),
	},
	race: over(() => race(), 2),
	sample: over(() => sample(), 2),
	takeUntil: {
		build: (g) => g.initNode(takeUntil(), [a(g), unset(g, "stop")], { name: "op" }),
	},
	buffer: over(() => buffer(), 2),
	bufferCount: over(() => bufferCount(3)),
	valve: over(() => valve(), 2),
	pause: {
		build: (g) => g.initNode(pause(), [a(g), g.state(["l"], { name: "locks" })], { name: "op" }),
	},
	pausable: { build: (g) => pausable(g, a(g), { name: "op" }) },
	switchMap: over(() => switchMap(inner)),
	"switchMap, its name a path": {
		build: (g) => g.initNode(switchMap(inner), [a(g)], { name: "x/inner0/y" }),
	},
	"switchMap, its name two lines": {
		build: (g) => g.initNode(switchMap(inner), [a(g)], { name: "x\ny" }),
	},
	"switchMap, its name empty": {
		build: (g) => g.initNode(switchMap(inner), [a(g)], { name: "" }),
	},
	mergeMap: over(() => mergeMap(inner)),
	"mergeMap, bounded": over(() => mergeMap(inner, { concurrent: 1 })),
	concatMap: over(() => concatMap(inner)),
	exhaustMap: over(() => exhaustMap(inner)),
	catchError: over(() => catchError(inner)),
	"catchError, switched": {
		build: (g) => {
			const bad = g.initNode(map(defined.fail), [a(g)], { name: "bad" });
			g.initNode(catchError(inner), [bad], { name: "op" });
		},
	},
	latestAsync: over(() => latestAsync(defined.job)),
	retry: {
		build: (g) => retry(g, { of: map(double), deps: [a(g)], name: "op", maxAttempts: 2 }),
	},
	"retry, waiting": {
		build: (g) =>
			retry(g, {
				of: map(defined.fail),
				deps: [a(g)],
				name: "op",
				maxAttempts: 9,
				initialMs: 1000,
			}),
	},
	repeat: { build: (g) => repeat(g, { of: take(1), deps: [a(g)], name: "op", rounds: 2 }) },
	debounce: over(() => debounce(5)),
	throttle: over(() => throttle(5)),
	auditTime: over(() => auditTime(5)),
	delay: over(() => delay(5)),
	bufferTime: over(() => bufferTime(5)),
	timeout: over(() => timeout(5)),
	interval: over(() => interval(5), 0),
	fromTimer: over(() => fromTimer(5, { period: 5 }), 0),
	timer: over(() => timer(5), 0),
	of: over(() => of(1, 2), 0),
	empty: over(() => empty(), 0),
	never: over(() => never(), 0),
	reactiveList: {
		build: (g) => reactiveList(g, [1], { name: "c" }),
	},
	reactiveLog: {
		build: (g) => reactiveLog(g, [1, 2, 3], { name: "c", maxSize: 2 }),
	},
	reactiveIndex: {
		build: (g) => reactiveIndex<string, number>(g, { name: "c" }).upsert("k", 1, 2),
	},
	reactiveMap: {
		build: (g) => reactiveMap<string, number>(g, { name: "c" }).set("k", 1),
	},
	breakerBundle: {
		build: (g) =>
			breakerBundle(g, unset(g, "events"), {
				name: "br",
				failureThreshold: 1,
				resetAfterMs: 1000,
				now: defined.clock.fn,
				nowRef: "clock",
			}),
		drive: (g) => write(g, "events", { kind: "failure", attempt: 1, error: "boom" }),
	},
	"processBundle and processEffectRunner": {
		build: (g) => {
			const process = processBundle<unknown, number>(g, {
				name: "p",
				initialState: 0,
				reduce: defined.step.fn,
				reduceRef: "step",
				now: defined.clock.fn,
				nowRef: "clock",
			});
			processEffectRunner(g, process, { name: "w", outcomes: [unset(g, "outcomes")] });
		},
		drive: (g) => write(g, "p/dispatch", { id: "c1", type: "run", payload: 1 }),
	},
	"cqrs, its projection and its messaging": {
		build: (g) => {
			const bank = cqrs<unknown, number>(g, {
				name: "bank",
				handlers: [cqrsCommandHandler("deposit", defined.handler.fn, { ref: "handler" })],
				now: defined.clock.fn,
				nowRef: "clock",
			});
			cqrsProjection<number, number>(g, bank, {
				name: "view",
				initial: 0,
				reducer: defined.fold.fn,
				reducerRef: "fold",
			});
			cqrsEventOutboxCommands(g, bank.events, "orders", { name: "outbox" });
			cqrsMessageAckCommands(g, {
				commands: unset(g, "commands"),
				status: bank.status,
				name: "ack",
			});
		},
		drive: (g) => write(g, "bank/command", { id: "c1", type: "deposit", payload: 1 }),
	},
	admissionHandoff: {
		build: (g) =>
			admissionHandoff(g, {
				name: "h",
				candidates: unset(g, "candidates"),
				decisions: unset(g, "decisions"),
				maxPending: 2,
				maxRecent: 2,
			}),
		drive: (g) =>
			write(g, "candidates", {
				kind: "admission-handoff-candidate",
				candidateId: "c1",
				candidateFingerprint: "f1",
				value: 1,
			}),
	},
	keyedRateLimitAdmissionBundle: {
		build: (g) =>
			keyedRateLimitAdmissionBundle(g, {
				name: "limit",
				requests: unset(g, "requests"),
				outcomes: unset(g, "outcomes"),
			}),
	},
	localFixedWindowRateLimitBundle: {
		build: (g) =>
			localFixedWindowRateLimitBundle(g, a(g), {
				name: "rl",
				max: 1,
				windowMs: 1000,
				now: defined.clock.fn,
				nowRef: "clock",
			}),
	},
	"a mounted graph": {
		build: (g) => {
			const child = graph();
			child.initNode(pairwise(), [child.state(1, { name: "s" })], { name: "op" });
			topology.mount(g, child, "m");
		},
	},
};

for (const [kind, build] of [
	["reactiveList", (g: Graph) => reactiveList(g, [1], { name: "" })],
	["reactiveLog", (g: Graph) => reactiveLog(g, [1], { name: "" })],
	["reactiveIndex", (g: Graph) => reactiveIndex<string, number>(g, { name: "" }).upsert("k", 1, 2)],
	["reactiveMap", (g: Graph) => reactiveMap<string, number>(g, { name: "" }).set("k", 1)],
] as const)
	cases[`${kind}, its name empty`] = { build };

/** Replace `id` by a pairwise over `deps`, as the operator builds it. */
function replaceByPairwise(g: Graph, id: string, deps: readonly Node<unknown>[]): void {
	const own = g.initNode(pairwise(), [a(g)], { name: "own" });
	const { fn, recipe, setup } = g.definition(own);
	if (fn === null) throw new Error("pairwise has no function");
	g.replace(id, deps, fn, { recipe, ...(setup === undefined ? {} : { setup }) });
}

/** Each collection with its nodes. */
const collections: readonly (readonly [string, (g: Graph) => void, readonly string[]])[] = [
	[
		"reactiveList",
		(g) => reactiveList(g, [1], { name: "c" }),
		["c/delta", "c/snapshotRequest", "c/snapshot"],
	],
	[
		"reactiveLog",
		(g) => reactiveLog(g, [1], { name: "c", maxSize: 2 }),
		["c/delta", "c/snapshotRequest", "c/snapshot"],
	],
	[
		"reactiveIndex",
		(g) => reactiveIndex<string, number>(g, { name: "c" }).upsert("k", 1, 2),
		["c/delta", "c/snapshotRequest", "c/snapshot"],
	],
	[
		"reactiveMap",
		(g) => reactiveMap<string, number>(g, { name: "c" }).set("k", 1),
		["c/intent", "c/apply", "c/snapshotRequest", "c/snapshotPrep", "c/delta", "c/snapshot"],
	],
];

/** A collection whose member was replaced by another definition carrying its own recipe. */
const replacedMembers: readonly (readonly [string, (g: Graph) => void, readonly string[]])[] = [
	["reactiveList", (g) => reactiveList(g, [1], { name: "c" }), ["c/snapshot"]],
	["reactiveLog", (g) => reactiveLog(g, [1], { name: "c" }), ["c/snapshot"]],
	["reactiveIndex", (g) => reactiveIndex(g, { name: "c" }), ["c/snapshot"]],
	[
		"reactiveMap",
		(g) => reactiveMap(g, { name: "c" }),
		["c/apply", "c/snapshotPrep", "c/delta", "c/snapshot"],
	],
];
for (const [kind, build, members] of replacedMembers)
	for (const member of members)
		cases[`${kind}, its ${member.slice(2)} replaced`] = {
			build: (g) => {
				build(g);
				replaceByPairwise(g, member, [a(g)]);
			},
		};

// The other module constructors a capture accepts (checkpoint-coverage.test.ts lists every outcome).
for (const name of [
	"openPersistentAgenticMemoryRecords",
	"openPersistentReactiveIndex",
	"openPersistentReactiveList",
	"openPersistentReactiveLog",
	"openPersistentReactiveMap",
	"persistAgenticMemoryRecords",
])
	cases[name] = {
		build: (g) => {
			const construct = constructors.find(([known]) => known === name)?.[1];
			if (construct === undefined) throw new Error(`no constructor ${name}`);
			construct(g, (id) => g.find(`input/${id}`) ?? g.node([], null, { name: `input/${id}` }), "m");
		},
	};

const json = (c: GraphCheckpoint) => JSON.parse(JSON.stringify(c)) as GraphCheckpoint;
const isLive = (how: string) => how === "live";

function build(name: string, how: string): Graph {
	const g = graph();
	current = g;
	g.state(1, { name: "a" });
	g.state(2, { name: "b" });
	const { build, drive } = cases[name] as Case;
	build(g);
	if (isLive(how)) {
		for (const { id } of g.describe()) g.find(id)?.subscribe(() => {});
		write(g, "a", 3);
		write(g, "b", 4);
		drive?.(g);
	}
	return g;
}

/** Capture, restore, capture again; gives both captures. */
function roundTrip(g: Graph): readonly [GraphCheckpoint, GraphCheckpoint] {
	const captured = json(g.checkpoint());
	return [captured, json(restoreGraph(captured, { registry }).checkpoint())];
}

/** What a capture is compared by: all of it, with each state's `factory` set aside. */
const compared = (c: GraphCheckpoint) => ({
	...c,
	nodes: c.nodes.map((n) => (n.kind === "state" ? { ...n, factory: "" } : n)),
});
const byId = (c: GraphCheckpoint) => new Map(compared(c).nodes.map((n) => [n.id, n]));
/** The ids whose records differ, for a capture too large for `toEqual`. */
function unlike(one: GraphCheckpoint, other: GraphCheckpoint): string[] {
	const [a, b] = [byId(one), byId(other)];
	const ids = [...new Set([...a.keys(), ...b.keys()])];
	return ids.filter((id) => !isDeepStrictEqual(a.get(id), b.get(id)));
}

describe("every build function, captured, restored and captured again (R-checkpoint@6)", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("every recipe the package exports is in a case", () => {
		const built = new Set<string>();
		for (const name of Object.keys(cases))
			for (const how of ["cold", "live"])
				for (const n of build(name, how).checkpoint().nodes) if (n.recipe) built.add(n.recipe.ref);
		expect(Object.keys(builtIn).filter((ref) => !built.has(ref))).toEqual([]);
	}, 60_000);

	describe.each(["cold", "live"])("%s", (how) => {
		it.each(Object.keys(cases))("%s", async (name) => {
			const g = build(name, how);
			if (isLive(how)) await vi.advanceTimersByTimeAsync(0);
			const [first, second] = roundTrip(g);
			expect(compared(second)).toEqual(compared(first));
		});

		it.each(
			collections.flatMap(([kind, build, members]) =>
				members.map((member) => [kind, member, build] as const),
			),
		)("a node replaced onto a %s's %s, made after it", (_, member, build) => {
			const g = graph();
			current = g;
			g.state(1, { name: "a" });
			g.initNode(pairwise(), [a(g)], { name: "x" });
			build(g);
			replaceByPairwise(g, "x", [g.find(member) as Node<unknown>]);
			if (isLive(how)) g.find("x")?.subscribe(() => {});
			const [first, second] = roundTrip(g);
			expect(byId(second)).toEqual(byId(first));
		});
	});

	it.each(
		replacedMembers.flatMap(([kind, build, members]) =>
			members.map((member) => [kind, member, build] as const),
		),
	)("a %s's %s, replaced, goes on from its value and state as it would have", (_, member, build) => {
		const g = graph();
		current = g;
		g.state(1, { name: "a" });
		build(g);
		replaceByPairwise(g, member, [a(g)]);
		g.find(member)?.subscribe(() => {});
		write(g, "a", 3);
		const restored = restoreGraph(json(g.checkpoint()), { registry });
		const [went, goesOn] = [g, restored].map((on) => {
			const got: unknown[] = [];
			on.find(member)?.subscribe((msgs) => {
				for (const m of msgs) if (m[0] === "DATA") got.push(m[1]);
			});
			write(on, "a", 5);
			return got;
		});
		expect(went).toEqual([
			[1, 3],
			[3, 5],
		]);
		expect(goesOn).toEqual(went);
	});

	it.each([
		[
			"reactiveList",
			(g: Graph) => reactiveList(g, [1], { name: "" }),
			(g: Graph) => reactiveListOf(g, ""),
		],
		[
			"reactiveLog",
			(g: Graph) => reactiveLog(g, [1], { name: "" }),
			(g: Graph) => reactiveLogOf(g, ""),
		],
		[
			"reactiveIndex",
			(g: Graph) => reactiveIndex(g, { name: "" }),
			(g: Graph) => reactiveIndexOf(g, ""),
		],
		["reactiveMap", (g: Graph) => reactiveMap(g, { name: "" }), (g: Graph) => reactiveMapOf(g, "")],
	] as const)("a %s named with nothing is named as any other (D249)", (_kind, make, of) => {
		const g = graph();
		const { delta, snapshot } = make(g);
		expect([g.find("/delta"), g.find("/snapshot")]).toEqual([delta, snapshot]);
		const before = g.describe();
		expect(() => make(g)).toThrow(/duplicate/);
		expect(g.describe()).toEqual(before);
		const restored = restoreGraph(json(g.checkpoint()), { registry });
		expect(of(restored).delta).toBe(restored.find("/delta"));
	});

	const named = { name: "c" };
	it.each<[string, string, (g: Graph) => void, unknown]>([
		["reactiveList", "as built", (g) => reactiveList(g, [1], named), [1]],
		["reactiveList", "changed", (g) => reactiveList(g, [1], named).append(2), [1, 2]],
		["reactiveLog", "as built", (g) => reactiveLog(g, [1], named), [1]],
		["reactiveLog", "changed", (g) => reactiveLog(g, [1], named).append(2), [1, 2]],
		["reactiveIndex", "as built", (g) => reactiveIndex(g, named), []],
		[
			"reactiveIndex",
			"changed",
			(g) => reactiveIndex<string, number>(g, named).upsert("k", 1, 2),
			[{ primary: "k", secondary: 1, value: 2 }],
		],
		["reactiveMap", "as built", (g) => reactiveMap(g, named), new Map()],
		["reactiveMap", "changed", (g) => reactiveMap(g, named).set("k", 1), new Map([["k", 1]])],
	])("a %s, %s, gives its rows at the first snapshot request, as after a restore", (_, __, make, rows) => {
		const g = graph();
		make(g);
		const restored = restoreGraph(json(g.checkpoint()), { registry });
		for (const on of [g, restored]) {
			const got: unknown[] = [];
			on.find("c/snapshot")?.subscribe((msgs) => {
				for (const m of msgs) if (m[0] === "DATA") got.push(m[1]);
			});
			expect(got).toEqual([]);
			write(on, "c/snapshotRequest", true);
			expect(got).toEqual([rows]);
		}
	});

	// A host's own recipe that looks the node up, beside the package's for the rest.
	const lookUp = (ref: string, before: (g: Graph) => void = () => {}) => ({
		[ref]: {
			ref,
			create: ({ graph: g, id }: GraphRestoreExtensionContext) => {
				before(g);
				const node = g.find(id);
				if (node === undefined) throw new Error(`the host has no ${id}`);
				return node;
			},
		},
	});
	const again = (c: GraphCheckpoint, own: Record<string, GraphRestoreEntry>) =>
		json(restoreGraph(c, { registry: { ...defaultRestoreRegistry, ...own } }).checkpoint());

	it.each([
		["reactiveList", (g: Graph) => reactiveList(g, [1], { name: "c" }), ["request", "snapshot"]],
		[
			"reactiveLog",
			(g: Graph) => reactiveLog(g, [1], { name: "c", maxSize: 3 }),
			["request", "snapshot"],
		],
		[
			"reactiveIndex",
			(g: Graph) => reactiveIndex<string, number>(g, { name: "c" }).upsert("k", 1, 2),
			["request", "snapshot"],
		],
		[
			"reactiveMap",
			(g: Graph) => reactiveMap<string, number>(g, { name: "c" }).set("k", 1),
			["apply", "request", "snapshotPrep", "delta", "snapshot"],
		],
	])("a host's recipe finds a %s's node by its id", (kind, build, members) => {
		const g = graph();
		build(g);
		const first = json(g.checkpoint());
		const each = members.map((member) => lookUp(`${kind}.${member}`));
		for (const own of [...each, Object.assign({}, ...each)])
			expect(again(first, own)).toEqual(first);
	});

	it("a host's lookup before a node's turn does not build one replaced, or one over it", () => {
		const g = graph();
		current = g;
		g.state(1, { name: "a" });
		reactiveMap(g, { name: "c" });
		replaceByPairwise(g, "c/snapshotPrep", [a(g)]);
		const first = json(g.checkpoint());
		const members = ["c/snapshotPrep", "c/snapshot", "c/snapshotRequest"];
		let found: boolean[] = [];
		const early = lookUp("reactiveMap.apply", (on) => {
			found = members.map((id) => on.find(id) !== undefined);
		});
		expect(unlike(again(first, early), first)).toEqual([]);
		expect(found).toEqual([false, false, true]);
	});

	/** A map `c`, its nodes in `replaced` replaced, and `x`, made before it, over its `member`. */
	function overMap(member: string, replaced: readonly string[]): Graph {
		const g = graph();
		current = g;
		g.state(1, { name: "a" });
		g.initNode(pairwise(), [a(g)], { name: "x" });
		reactiveMap<string, number>(g, { name: "c" }).set("k", 1);
		for (const id of replaced) {
			const { fn, recipe, setup } = g.definition("x");
			if (fn === null) throw new Error("pairwise has no function");
			g.replace(id, [a(g)], fn, { recipe, ...(setup === undefined ? {} : { setup }) });
		}
		replaceByPairwise(g, "x", [g.find(member) as Node<unknown>]);
		return g;
	}

	it("a node replaced onto a map's node made after it, others of the map's replaced too", () => {
		const [, , members] = collections[3] as (typeof collections)[number];
		const [, , replaceable] = replacedMembers[3] as (typeof replacedMembers)[number];
		for (const member of members)
			for (let chosen = 0; chosen < 2 ** replaceable.length; chosen++) {
				const replaced = replaceable.filter((_, i) => chosen & (2 ** i));
				const [first, second] = roundTrip(overMap(member, replaced));
				expect(unlike(second, first), `${member}, replaced ${replaced}`).toEqual([]);
			}
	});

	it("a map's nodes built before its intent are of the one map", () => {
		const first = json(overMap("c/snapshotPrep", ["c/apply"]).checkpoint());
		const restored = restoreGraph(first, { registry });
		expect(restored.describe().map(({ id }) => id)).toEqual(
			["a", "c/apply", "c/snapshotRequest", "c/snapshotPrep", "x", "c/intent", "c/delta"].concat([
				"c/snapshot",
				"own",
			]),
		);
		const map = reactiveMapOf<string, number>(restored, "c");
		const got: unknown[] = [];
		map.snapshot.subscribe((msgs) => {
			for (const m of msgs) if (m[0] === "DATA") got.push([...(m[1] as Map<string, number>)]);
		});
		write(restored, "c/snapshotRequest", true);
		expect([map.size, got]).toEqual([1, [[["k", 1]]]]);
	});

	it("a map whose intent a host's own recipe builds is not read before it", () => {
		const create = vi.fn(() => {
			throw new Error("not reached");
		});
		const own = { "reactiveMap.intent": { ref: "reactiveMap.intent", create } };
		const first = json(overMap("c/snapshot", ["c/snapshotPrep"]).checkpoint());
		expect(() => restoreGraph(first, { registry: { ...defaultRestoreRegistry, ...own } })).toThrow(
			"not restorable: c/snapshot: 'reactiveMap.snapshot' node 'c/snapshot' is missing restored 'c/intent'",
		);
		expect(create).not.toHaveBeenCalled();
	});

	it("a map's saved entries refused before its intent's turn name the intent", () => {
		const first = json(overMap("c/snapshot", ["c/snapshotPrep"]).checkpoint());
		const nodes = first.nodes.map((n) => (n.id === "c/intent" ? { ...n, backendState: [1] } : n));
		expect(() => restoreGraph({ ...first, nodes }, { registry })).toThrow(
			"not restorable: c/intent: c/intent.backendState[0] must be a [key, value] map entry",
		);
	});

	it("a request another node is over is built just before it, its collection in its own turn", () => {
		const g = graph();
		current = g;
		g.state(1, { name: "a" });
		g.initNode(pairwise(), [a(g)], { name: "x" });
		reactiveList(g, [1], { name: "c" });
		replaceByPairwise(g, "x", [g.find("c/snapshotRequest") as Node<unknown>]);
		const [first, second] = roundTrip(g);
		const order = ["a", "c/snapshotRequest", "x", "c/delta", "c/snapshot", "own"];
		expect(second.nodes.map(({ id }) => id)).toEqual(order);

		// The restored list answers a request, and x is told of it.
		const restored = restoreGraph(first, { registry });
		const list = reactiveListOf<number>(restored, "c");
		const got: unknown[] = [];
		list.snapshot.subscribe((msgs) => {
			for (const m of msgs) if (m[0] === "DATA") got.push(m[1]);
		});
		restored.find("x")?.subscribe(() => {});
		list.append(2);
		write(restored, "c/snapshotRequest", true);
		expect(got).toEqual([[1, 2]]);
	});

	it("a request without its collection is refused", () => {
		const g = graph();
		current = g;
		g.state(1, { name: "a" });
		reactiveList(g, [1], { name: "c" });
		const first = json(g.checkpoint());
		const request = first.nodes.filter((n) => n.id === "c/snapshotRequest");
		const other = first.nodes.filter((n) => n.id === "a").map((n) => ({ ...n, id: "c/delta" }));
		for (const nodes of [request, [...other, ...request]])
			expect(() => restoreGraph({ ...first, nodes }, { registry })).toThrow(
				"not restorable: c/snapshotRequest: 'reactiveList.request' node 'c/snapshotRequest' is missing restored 'c/delta'",
			);
	});

	it("a state built by g.node is captured as a state after a restore, all else the same", () => {
		const g = graph();
		g.node([], null, { name: "a" });
		const [first, second] = roundTrip(g);
		expect(first.nodes.map((n) => n.factory)).toEqual(["node"]);
		expect(second).toEqual({
			...first,
			nodes: first.nodes.map((n) => ({ ...n, factory: "state" })),
		});
	});

	it("a chain deeper than the call stack, each dependency made after its dependent", () => {
		const depth = 8_000;
		const g = graph();
		current = g;
		const source = g.state(1, { name: "a" });
		const nodes = Array.from({ length: depth }, (_, i) =>
			g.initNode(pairwise(), [source], { name: `n${i}` }),
		);
		const { fn, recipe, setup } = g.definition("n0");
		if (fn === null) throw new Error("pairwise has no function");
		const opts = { recipe, ...(setup === undefined ? {} : { setup }) };
		for (let i = 0; i + 1 < depth; i++)
			g.replace(nodes[i] as Node<unknown>, [nodes[i + 1] as Node<unknown>], fn, opts);
		const [first, second] = roundTrip(g);
		expect(second.nodes.length).toBe(depth + 1);
		expect(unlike(second, first)).toEqual([]);
	}, 60_000);
});
