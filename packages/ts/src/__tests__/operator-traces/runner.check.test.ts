/**
 * The trace runner refuses a retry's or a repeat's inner it cannot take as written, as it does a
 * node (graphrefly operators/README.md "A runner refuses"; graphrefly finding F20, answered by the
 * root: the reference runner's innerOf at the pinned commit checks the inner the same way).
 */
import { describe, expect, it } from "vitest";
import { checkTrace, type Trace } from "./runner.js";

const trace = (of: unknown, deps: readonly string[] = ["s"]): Trace => ({
	id: "OT-test",
	name: "a retry over one state",
	detail: "messages",
	nodes: [
		{ id: "s", state: [1] },
		{ id: "t", state: [2] },
		{ id: "r", op: "retry", deps, args: { of: of as never, maxAttempts: 2 } },
	],
	steps: [["subscribe", "k", "r"]],
	expect: [[]],
});

describe("the runner checks a retry's or a repeat's inner as a node", () => {
	it("takes an inner of one node with its own options and dependency count", () => {
		expect(() => checkTrace(trace({ op: "map", args: { f: "double" } }))).not.toThrow();
	});

	it("refuses an option the inner's operator does not take", () => {
		expect(() => checkTrace(trace({ op: "map", args: { f: "double", ms: 5 } }))).toThrow(
			/option ms/,
		);
	});

	it("refuses an inner given a number of dependencies its operator does not take", () => {
		expect(() => checkTrace(trace({ op: "map", args: { f: "double" } }, ["s", "t"]))).toThrow(
			/2 dependencies for map/,
		);
	});

	it("refuses a key of `of` other than op and args", () => {
		expect(() => checkTrace(trace({ op: "map", args: { f: "double" }, extra: 1 }))).toThrow(
			/key extra of its inner/,
		);
	});

	it("refuses an inner whose operator does not build one node", () => {
		expect(() => checkTrace(trace({ op: "switchMap", args: { project: "follow" } }))).toThrow(
			/operator of one node/,
		);
		expect(() => checkTrace(trace({ op: "nope" }))).toThrow(/operator of one node/);
	});
});
