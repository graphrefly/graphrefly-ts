import { describe, expect, it } from "vitest";
import type { ObserveEvent } from "../index.js";
import { fromIter, graph, throwError } from "../index.js";

describe("observe terminal egress (Worker C)", () => {
	it("observe() sees terminal events at whole-graph scope", () => {
		const g = graph();
		const err = new Error("whole graph boom");
		g.initNode(fromIter([1]), [], { name: "done" });
		g.initNode(throwError(err), [], { name: "failed" });
		const events: ObserveEvent[] = [];

		g.observe(
			g.describe().map((n) => n.id),
			(e) => events.push(e),
		);

		const msgs = (id: string) => events.filter((e) => e.id === id).flatMap((e) => e.msgs);
		expect(msgs("done")).toContainEqual(["COMPLETE"]);
		expect(msgs("failed")).toContainEqual(["ERROR", err]);
		expect(new Set(events.map((e) => e.id))).toEqual(new Set(["done", "failed"]));
	});
});
