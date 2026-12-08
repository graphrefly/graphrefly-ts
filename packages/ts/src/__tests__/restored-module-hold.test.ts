/**
 * graphrefly-ts:RESTORED-MODULE-HOLD-TS (graphrefly-ts:D194 (1), D215; finding F10).
 *
 * restoreGraph returns a graph with no subscribers, a module's own hold included. Each module
 * that holds nodes from construction has an entry, `<module>Of(graph, name)`, that finds its
 * restored instance by name, takes that hold and gives the module's own handle; a second call
 * gives the same handle and takes no second hold, and a call after the module was released is
 * refused. A write that bypasses the entry before the hold is documented: only the last is seen.
 * A lookup made while the first lookup of the same instance is in progress is refused
 * (graphrefly-ts:D218 (1)).
 */
import { describe, expect, it, vi } from "vitest";
import {
	type CqrsCommand,
	type CqrsEvent,
	cqrs,
	cqrsCommandHandler,
	cqrsOf,
	cqrsProjection,
	cqrsProjectionOf,
	cqrsRestoreRegistry,
} from "../cqrs/index.js";
import type { GraphCheckpoint } from "../graph/checkpoint.js";
import { reactiveIndex, reactiveIndexOf } from "../graph/data-structures/reactive-index.js";
import { reactiveList, reactiveListOf } from "../graph/data-structures/reactive-list.js";
import { reactiveLog, reactiveLogOf } from "../graph/data-structures/reactive-log.js";
import { reactiveMap, reactiveMapOf } from "../graph/data-structures/reactive-map.js";
import { type Graph, graph } from "../graph/graph.js";
import { defaultRestoreRegistry, type GraphRestoreEntry, restoreGraph } from "../graph/restore.js";
import {
	markRestoredGraph,
	type RestoredModuleLookup,
	restoredModuleHandle,
} from "../graph/restored-modules.js";
import type { Node } from "../node/node.js";
import {
	type ProcessEffectOutcome,
	type ProcessReducer,
	processBundle,
	processBundleOf,
	processEffectRunner,
	processEffectRunnerOf,
	processRestoreRegistry,
} from "../orchestration/index.js";
import {
	type AdmissionHandoffCandidate,
	type AdmissionHandoffDecision,
	admissionHandoff,
	admissionHandoffOf,
	admissionHandoffRestoreRegistry,
} from "../patterns/admission-handoff.js";
import { asState } from "./helpers/as-state.js";

function roundTrip(g: Graph): GraphCheckpoint {
	return JSON.parse(JSON.stringify(g.checkpoint())) as GraphCheckpoint;
}

function definition(ref: string, fn: unknown): GraphRestoreEntry {
	return { kind: "definition", ref, fn: fn as (...args: unknown[]) => unknown };
}

function refusal(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected a refusal");
}

const lifecycle = (g: Graph, id: string) => g.find(id)?.status.lifecycle;

function data<T>(node: Node<T>): T[] {
	const seen: T[] = [];
	node.subscribe((msgs) => {
		if (msgs[0]?.[0] === "START") return;
		for (const m of msgs) if (m[0] === "DATA") seen.push(m[1] as T);
	});
	return seen;
}

describe("cqrsOf and cqrsProjectionOf", () => {
	type Deposit = { readonly amount: number };
	const deposit = (command: CqrsCommand<Deposit>) => [
		{ type: "deposited", payload: command.payload.amount, aggregateId: "acct-1" },
	];
	const fold = (balance: number, event: CqrsEvent<number>) => balance + event.payload;
	const registry = {
		...defaultRestoreRegistry,
		...cqrsRestoreRegistry,
		"bank.deposit": definition("bank.deposit", deposit),
		"bank.balance": definition("bank.balance", fold),
	};
	function restored(): Graph {
		const g = graph({ name: "bank" });
		const bank = cqrs<Deposit, number>(g, {
			name: "bank",
			handlers: [cqrsCommandHandler("deposit", deposit, { ref: "bank.deposit" })],
			events: ["deposited"],
		});
		cqrsProjection<number, number>(g, bank, {
			name: "balance",
			initial: 0,
			reducer: fold,
			reducerRef: "bank.balance",
		});
		bank.dispatch({ id: "c1", type: "deposit", payload: { amount: 10 } });
		return restoreGraph(roundTrip(g), { registry });
	}

	it("restore holds nothing; the entries take the modules' holds and give their handles", () => {
		const r = restored();
		for (const id of ["bank/runtime", "bank/events", "balance", "balance/value"])
			expect(lifecycle(r, id)).toBe("inactive");
		const bank = cqrsOf<Deposit, number>(r, "bank");
		const balance = cqrsProjectionOf<number>(r, "balance");
		for (const id of [
			"bank/runtime",
			"bank/events",
			"bank/status",
			"bank/errors",
			"bank/audit",
			"bank/cursor",
			"balance",
			"balance/value",
			"balance/status",
			"balance/errors",
		])
			expect(lifecycle(r, id)).toBe("active");
		expect(bank.command).toBe(r.find("bank/command"));
		expect(balance.value).toBe(r.find("balance/value"));
		const events = data(bank.events);
		bank.dispatch({ id: "c1", type: "deposit", payload: { amount: 10 } }); // a duplicate
		bank.dispatch({ id: "c2", type: "deposit", payload: { amount: 5 } });
		expect(events).toMatchObject([{ commandId: "c2", seq: 2 }]);
		expect(balance.value.cache).toBe(15);
	});

	it("a second call gives the same handle and takes no second hold", () => {
		const r = restored();
		const retain = vi.spyOn(r, "retain");
		const first = cqrsOf(r, "bank");
		const holds = retain.mock.calls.length;
		expect(holds).toBe(6);
		expect(cqrsOf(r, "bank")).toBe(first);
		expect(cqrsProjectionOf(r, "balance")).toBe(cqrsProjectionOf(r, "balance"));
		expect(retain.mock.calls.length).toBe(holds + 4);
	});

	it("is refused for a name that is not a restored instance of the module", () => {
		const r = restored();
		expect(refusal(() => cqrsOf(r, "nope"))).toBe("cqrsOf: no restored cqrs named 'nope'");
		expect(refusal(() => cqrsOf(r, "balance"))).toBe("cqrsOf: no restored cqrs named 'balance'");
		expect(refusal(() => cqrsProjectionOf(r, "bank"))).toBe(
			"cqrsProjectionOf: no restored cqrsProjection named 'bank'",
		);
		const live = graph();
		cqrs(live, { name: "bank" });
		expect(refusal(() => cqrsOf(live, "bank"))).toBe(
			"cqrsOf: the graph was not built by restoreGraph",
		);
	});

	it("a write that bypasses the entry before the hold: the runtime takes only the last, and the facts it makes then are lost (documented)", () => {
		const r = restored();
		const command = asState<CqrsCommand<Deposit>>(r.find("bank/command") as Node<never>);
		command.set({ id: "c2", type: "deposit", payload: { amount: 5 } });
		command.set({ id: "c3", type: "deposit", payload: { amount: 7 } });
		const balance = cqrsProjectionOf<number>(r, "balance");
		const bank = cqrsOf<Deposit, number>(r, "bank");
		// R-checkpoint: until its first activation a restored node receives no waves, so the
		// runtime's first run takes only c3. A node activating with it sees only the runtime's last
		// fact, its cursor: c3's event reaches no output.
		expect(bank.cursor.cache).toMatchObject({ commandCount: 2, eventSeq: 2 });
		expect(bank.events.cache).toMatchObject({ commandId: "c1" });
		expect(balance.value.cache).toBe(10);
		// A write through the handle after the hold is seen.
		bank.dispatch({ id: "c4", type: "deposit", payload: { amount: 1 } });
		expect(bank.events.cache).toMatchObject({ commandId: "c4", seq: 3 });
		expect(balance.value.cache).toBe(11);
	});
});

describe("processBundleOf and processEffectRunnerOf", () => {
	type Cmd = { readonly effect?: string };
	type State = { readonly runs: number; readonly results: number };
	const reduce: ProcessReducer<Cmd, State, never, { task: string }> = (command, state) =>
		command.type === "effect.result"
			? { state: { ...state, results: state.results + 1 } }
			: {
					state: { ...state, runs: state.runs + 1 },
					effects: [{ id: command.payload.effect ?? "none", type: "work", payload: { task: "t" } }],
				};
	const registry = {
		...defaultRestoreRegistry,
		...processRestoreRegistry,
		"test.reduce": definition("test.reduce", reduce),
	};
	function restored(): Graph {
		const g = graph({ name: "proc" });
		const process = processBundle<Cmd, State, never, { task: string }>(g, {
			name: "p",
			initialState: { runs: 0, results: 0 },
			reduce,
			reduceRef: "test.reduce",
		});
		const outcomes = g.node<ProcessEffectOutcome<string>>([], null, { name: "w/outcomeFacts" });
		processEffectRunner(g, process, { name: "w", outcomes: [outcomes] });
		process.dispatch({ id: "c1", type: "run", payload: { effect: "e1" } });
		return restoreGraph(roundTrip(g), { registry });
	}
	const outcome = (g: Graph, effectId: string) =>
		asState<ProcessEffectOutcome<string>>(g.find("w/outcomeFacts") as Node<never>).set({
			kind: "result",
			effectId,
			effectType: "work",
			value: "ok",
		});

	it("the entries take the holds; the restored runner feeds the restored process", () => {
		const r = restored();
		expect(lifecycle(r, "p/runtime")).toBe("inactive");
		expect(lifecycle(r, "w/commands")).toBe("inactive");
		const process = processBundleOf<Cmd, State>(r, "p");
		const runner = processEffectRunnerOf(r, "w");
		for (const id of [
			"p/runtime",
			"p/events",
			"p/state",
			"p/audit",
			"p/effectRequests",
			"p/status",
			"p/errors",
			"p/cursor",
			"w/requests",
			"w/outcomes",
			"w/commands",
			"w/status",
			"w/errors",
		])
			expect(lifecycle(r, id)).toBe("active");
		expect(runner.commands).toBe(r.find("w/commands"));
		outcome(r, "e1");
		expect(process.state.cache).toEqual({ runs: 1, results: 1 });
		process.dispatch({ id: "c2", type: "run", payload: { effect: "e2" } });
		expect(process.state.cache).toEqual({ runs: 2, results: 1 });
		expect(processBundleOf(r, "p")).toBe(process);
		expect(processEffectRunnerOf(r, "w")).toBe(runner);
	});

	it("a new runner attaches to the restored process's command input", () => {
		const r = restored();
		const process = processBundleOf<Cmd, State, never, { task: string }>(r, "p");
		const outcomes = r.node<ProcessEffectOutcome<string>>([], null, { name: "v/outcomeFacts" });
		const runner = processEffectRunner(r, process, { name: "v", outcomes: [outcomes] });
		asState<ProcessEffectOutcome<string>>(outcomes as Node<never>).set({
			kind: "result",
			effectId: "e1",
			effectType: "work",
			value: "ok",
		});
		expect(process.state.cache).toEqual({ runs: 1, results: 1 });
		runner.release();
		expect(r.find("v/commands")).toBeUndefined();
	});

	it("release ends the module as its constructor's release does; a later call is refused", () => {
		const r = restored();
		const process = processBundleOf<Cmd, State>(r, "p");
		const runner = processEffectRunnerOf(r, "w");
		runner.release();
		expect(r.find("w/commands")).toBeUndefined();
		// Nothing reaches the process from the released runner.
		outcome(r, "e1");
		expect(process.state.cache).toEqual({ runs: 1, results: 0 });
		expect(refusal(() => processEffectRunnerOf(r, "w"))).toBe(
			"processEffectRunnerOf: 'w' was released",
		);
		process.release();
		expect(r.find("p/runtime")).toBeUndefined();
		expect(refusal(() => processBundleOf(r, "p"))).toBe("processBundleOf: 'p' was released");
	});
});

describe("admissionHandoffOf", () => {
	const candidate = (id: string): AdmissionHandoffCandidate<{ id: string }> => ({
		kind: "admission-handoff-candidate",
		candidateId: id,
		candidateFingerprint: `cf-${id}`,
		value: { id },
	});
	const decision = (id: string): AdmissionHandoffDecision<{ p: string }> => ({
		kind: "admission-handoff-decision",
		decisionId: `d-${id}`,
		decisionFingerprint: `df-${id}`,
		candidateId: id,
		candidateFingerprint: `cf-${id}`,
		state: "admitted",
	});
	function restored(): Graph {
		const g = graph();
		const candidates = g.node<AdmissionHandoffCandidate<{ id: string }>>([], null, {
			name: "candidates",
		});
		const decisions = g.node<AdmissionHandoffDecision<{ p: string }>>([], null, {
			name: "decisions",
		});
		admissionHandoff(g, { name: "h", candidates, decisions, maxPending: 4, maxRecent: 4 });
		candidates.set(candidate("c1"));
		return restoreGraph(roundTrip(g), {
			registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry },
		});
	}

	it("takes the accepted node's hold; the handle's inputs are the correlation's", () => {
		const r = restored();
		expect(lifecycle(r, "h/accepted")).toBe("inactive");
		const handoff = admissionHandoffOf<{ id: string }, { p: string }>(r, "h");
		expect(lifecycle(r, "h/accepted")).toBe("active");
		expect(handoff.candidates).toBe(r.find("candidates"));
		expect(handoff.decisions).toBe(r.find("decisions"));
		const accepted = data(handoff.accepted);
		asState<AdmissionHandoffDecision<{ p: string }>>(handoff.decisions).set(decision("c1"));
		expect(accepted).toMatchObject([{ candidateId: "c1" }]);
		expect(admissionHandoffOf(r, "h")).toBe(handoff);
		handoff.release();
		expect(refusal(() => admissionHandoffOf(r, "h"))).toBe("admissionHandoffOf: 'h' was released");
	});
	it("is refused in its own words when a node it names was not restored", () => {
		const g = graph();
		const candidates = g.node<AdmissionHandoffCandidate<{ id: string }>>([], null, {
			name: "candidates",
		});
		const decisions = g.node<AdmissionHandoffDecision<{ p: string }>>([], null, {
			name: "decisions",
		});
		admissionHandoff(g, { name: "h", candidates, decisions, maxPending: 4, maxRecent: 4 });
		const checkpoint = roundTrip(g);
		const r = restoreGraph(
			{ ...checkpoint, nodes: checkpoint.nodes.filter((n) => n.id !== "h/rejected") },
			{ registry: { ...defaultRestoreRegistry, ...admissionHandoffRestoreRegistry } },
		);
		expect(refusal(() => admissionHandoffOf(r, "h"))).toBe(
			"admissionHandoffOf: no restored admissionHandoff named 'h'",
		);
		expect(lifecycle(r, "h/accepted")).toBe("inactive");
	});
});

describe("collection entries", () => {
	function restored(): Graph {
		const g = graph();
		reactiveList<number>(g, [1, 2], { name: "list" });
		reactiveLog<number>(g, [1], { name: "log" });
		const index = reactiveIndex<string, number>(g, { name: "idx" });
		index.upsert("a", 1, 1);
		const map = reactiveMap<string, number>(g, { name: "map" });
		map.set("a", 1);
		return restoreGraph(roundTrip(g), { registry: defaultRestoreRegistry });
	}

	it("reactiveMapOf takes the map's apply hold and gives its handle", () => {
		const r = restored();
		expect(lifecycle(r, "map/apply")).toBe("inactive");
		const map = reactiveMapOf<string, number>(r, "map");
		expect(lifecycle(r, "map/apply")).toBe("active");
		expect(map.get("a")).toBe(1);
		map.set("b", 2);
		expect(map.size).toBe(2);
		expect(reactiveMapOf(r, "map")).toBe(map);
		map.dispose();
		expect(lifecycle(r, "map/apply")).toBe("inactive");
		expect(refusal(() => reactiveMapOf(r, "map"))).toBe("reactiveMapOf: 'map' was released");
	});

	it("reactiveListOf, reactiveLogOf and reactiveIndexOf give the restored handles", () => {
		const r = restored();
		const list = reactiveListOf<number>(r, "list");
		list.append(3);
		expect(list.toArray()).toEqual([1, 2, 3]);
		expect(reactiveListOf(r, "list")).toBe(list);
		const log = reactiveLogOf<number>(r, "log");
		log.append(2);
		expect(log.toArray()).toEqual([1, 2]);
		const index = reactiveIndexOf<string, number>(r, "idx");
		expect(index.get("a")).toBe(1);
		expect(refusal(() => reactiveListOf(r, "log"))).toBe(
			"reactiveListOf: no restored reactiveList named 'log'",
		);
		// graphrefly-ts:D216 (3): an entry serves only a graph restoreGraph built.
		const live = graph();
		reactiveList<number>(live, [1], { name: "list" });
		expect(refusal(() => reactiveListOf(live, "list"))).toBe(
			"reactiveListOf: the graph was not built by restoreGraph",
		);
	});
});

describe("a lookup made while the first lookup of the same instance is in progress (graphrefly-ts:D218 (1))", () => {
	type Deposit = { readonly amount: number };
	type Bank = ReturnType<typeof cqrsOf<Deposit, number>>;
	const event = (command: CqrsCommand<Deposit>) => [
		{ type: "deposited", payload: command.payload.amount, aggregateId: "acct-1" },
	];
	/** A restored bank whose handler runs `inHandler`, with one command written before the hold. */
	function restoredBank(inHandler: (r: Graph, command: CqrsCommand<Deposit>) => void): Graph {
		let r: Graph | undefined;
		const deposit = (command: CqrsCommand<Deposit>) => {
			if (r !== undefined) inHandler(r, command);
			return event(command);
		};
		const g = graph({ name: "bank" });
		const bank = cqrs<Deposit, number>(g, {
			name: "bank",
			handlers: [cqrsCommandHandler("deposit", deposit, { ref: "bank.deposit" })],
			events: ["deposited"],
		});
		bank.dispatch({ id: "c1", type: "deposit", payload: { amount: 10 } });
		r = restoreGraph(roundTrip(g), {
			registry: {
				...defaultRestoreRegistry,
				...cqrsRestoreRegistry,
				"bank.deposit": definition("bank.deposit", deposit),
			},
		});
		// The write graphrefly-ts:D215 (4) allows: the runtime's first run, inside the first
		// lookup's hold, takes it and calls the handler.
		asState<CqrsCommand<Deposit>>(r.find("bank/command") as Node<never>).set({
			id: "c2",
			type: "deposit",
			payload: { amount: 5 },
		});
		return r;
	}

	it("cqrsOf: the handler's lookup is refused, and the first lookup takes one hold and gives its handle", () => {
		const seen: unknown[] = [];
		const r = restoredBank((graph) => {
			try {
				seen.push(cqrsOf<Deposit, number>(graph, "bank"));
			} catch (error) {
				seen.push((error as Error).message);
			}
		});
		const retain = vi.spyOn(r, "retain");
		const bank: Bank = cqrsOf<Deposit, number>(r, "bank");
		expect(seen).toEqual(["cqrsOf: the first lookup of 'bank' is in progress"]);
		expect(retain.mock.calls.length).toBe(6);
		expect(bank.cursor.cache).toMatchObject({ commandCount: 2, eventSeq: 2 });
		expect(cqrsOf(r, "bank")).toBe(bank);
		// After the first lookup returned, the handler's lookup gives the same handle.
		bank.dispatch({ id: "c3", type: "deposit", payload: { amount: 1 } });
		expect(seen[1]).toBe(bank);
		expect(bank.events.cache).toMatchObject({ commandId: "c3", seq: 3 });
		expect(retain.mock.calls.length).toBe(6);
	});

	it("cqrsOf: a refusal the handler does not catch fails that command only", () => {
		const r = restoredBank((graph, command) => {
			if (command.id === "c2") cqrsOf(graph, "bank");
		});
		const retain = vi.spyOn(r, "retain");
		const bank = cqrsOf<Deposit, number>(r, "bank");
		expect(retain.mock.calls.length).toBe(6);
		// c2 was counted and made no event: its handler threw the refusal.
		expect(bank.cursor.cache).toMatchObject({ commandCount: 2, eventSeq: 1 });
		expect(cqrsOf(r, "bank")).toBe(bank);
		bank.dispatch({ id: "c3", type: "deposit", payload: { amount: 1 } });
		expect(bank.events.cache).toMatchObject({ commandId: "c3", seq: 2 });
		expect(retain.mock.calls.length).toBe(6);
	});

	it("processBundleOf: the reducer's lookup is refused; the handle is released once", () => {
		type Cmd = { readonly n: number };
		type State = { readonly runs: number };
		let r: Graph | undefined;
		const seen: unknown[] = [];
		const reduce: ProcessReducer<Cmd, State> = (_command, state) => {
			if (r !== undefined) {
				try {
					seen.push(processBundleOf<Cmd, State>(r, "p"));
				} catch (error) {
					seen.push((error as Error).message);
				}
			}
			return { state: { runs: state.runs + 1 } };
		};
		const g = graph({ name: "proc" });
		const built = processBundle<Cmd, State>(g, {
			name: "p",
			initialState: { runs: 0 },
			reduce,
			reduceRef: "test.reduce",
		});
		built.dispatch({ id: "c1", type: "run", payload: { n: 1 } });
		r = restoreGraph(roundTrip(g), {
			registry: {
				...defaultRestoreRegistry,
				...processRestoreRegistry,
				"test.reduce": definition("test.reduce", reduce),
			},
		});
		asState(r.find("p/dispatch") as Node<never>).set({
			id: "c2",
			type: "run",
			payload: { n: 2 },
		} as never);
		const process = processBundleOf<Cmd, State>(r, "p");
		expect(seen).toEqual(["processBundleOf: the first lookup of 'p' is in progress"]);
		// The run inside the hold took c2; its state fact reached no output (graphrefly-ts:D215 (4)).
		expect(process.state.cache).toEqual({ runs: 1 });
		expect(processBundleOf(r, "p")).toBe(process);
		process.dispatch({ id: "c3", type: "run", payload: { n: 3 } });
		expect(seen[1]).toBe(process);
		expect(process.state.cache).toEqual({ runs: 3 });
		process.release();
		expect(r.find("p/runtime")).toBeUndefined();
		expect(refusal(() => processBundleOf(r, "p"))).toBe("processBundleOf: 'p' was released");
	});

	it("the shared lookup: every entry refuses it, takes once, and is released once", () => {
		const g = graph();
		markRestoredGraph(g, ["m"]);
		const lookup: RestoredModuleLookup = {
			entry: "thingOf",
			module: "thing",
			graph: g,
			name: "m",
			found: (ids) => ids.has("m"),
		};
		let takes = 0;
		let inner = "";
		let release = () => {};
		const take = (released: () => void) => {
			takes += 1;
			release = released;
			if (takes === 1) inner = refusal(() => restoredModuleHandle(lookup, take));
			return { take: takes };
		};
		const handle = restoredModuleHandle(lookup, take);
		expect(inner).toBe("thingOf: the first lookup of 'm' is in progress");
		expect(takes).toBe(1);
		expect(handle).toEqual({ take: 1 });
		expect(restoredModuleHandle(lookup, take)).toBe(handle);
		// Another instance of the module is looked up freely meanwhile.
		markRestoredGraph(g, ["m", "n"]);
		const other = restoredModuleHandle({ ...lookup, name: "n", found: (ids) => ids.has("n") }, () =>
			restoredModuleHandle(lookup, take),
		);
		expect(other).toBe(handle);
		release();
		expect(refusal(() => restoredModuleHandle(lookup, take))).toBe("thingOf: 'm' was released");
		expect(takes).toBe(1);
	});

	it("the shared lookup: a first lookup that fails leaves the instance to the next one", () => {
		const g = graph();
		markRestoredGraph(g, ["m"]);
		const lookup: RestoredModuleLookup = {
			entry: "thingOf",
			module: "thing",
			graph: g,
			name: "m",
			found: () => true,
		};
		expect(
			refusal(() =>
				restoredModuleHandle(lookup, () => {
					throw new Error("thingOf: 'm' registered no hold");
				}),
			),
		).toBe("thingOf: 'm' registered no hold");
		const handle = restoredModuleHandle(lookup, () => ({}));
		expect(restoredModuleHandle(lookup, () => ({}))).toBe(handle);
	});
});
