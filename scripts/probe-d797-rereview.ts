import { deepStrictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { runCheckpointReasonProbes, runRereviewProbes } from "./fixtures/d797-rereview-probes.js";

const fixturePath = process.argv[2];
if (!fixturePath) throw new Error("usage: tsx scripts/probe-d797-rereview.ts <root fixture JSON>");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const actual = runRereviewProbes();
deepStrictEqual(actual, fixture.probeExpected);
const reasons = runCheckpointReasonProbes();
// The fixture gives exactly the reasons probed here, unbuiltDependencies (graphrefly:D836)
// included, and each is compared.
if (typeof fixture.checkpointReasons?.unbuiltDependencies !== "string")
	throw new Error("the fixture gives no checkpointReasons.unbuiltDependencies");
deepStrictEqual(Object.keys(fixture.checkpointReasons).sort(), Object.keys(reasons).sort());
deepStrictEqual(
	reasons,
	Object.fromEntries(
		Object.entries(fixture.checkpointReasons).map(([key, reason]) => [
			key,
			`not restorable: n: ${reason}`,
		]),
	),
);
console.log(JSON.stringify(process.argv.includes("--reasons") ? reasons : actual, null, 2));
