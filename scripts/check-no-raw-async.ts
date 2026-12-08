/**
 * R-no-raw-async enforcement for the clean-slate @graphrefly/ts package (B21 / D43) and the
 * @graphrefly/ts-executors bindings built on it (graphrefly-ts:D209).
 *
 * Raw async primitives must live ONLY at the sanctioned async boundary: sources,
 * environment drivers/adapters, and the pool/runner layer (R-no-raw-async /
 * F-SYNC-CORE). The sync wave core and the rest of the graph layer must stay sync. This catches a raw
 * `setTimeout`/`Promise`/`for await`/`async` leaking outside that boundary.
 *
 * Biome's GritQL can't express this (same reason `check-layer-boundary.ts` is a
 * script), and `noRestrictedGlobals` can't cover `new Promise`/`Promise.resolve`/
 * `for await` (not globals) — so the full R-no-raw-async surface lives here, wired
 * into `pnpm lint`.
 *
 * Comment-aware: strips `//` and block comments (newlines preserved) so prose
 * mentions ("kicks off async work") don't trip the scan. Test files are exempt.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SRCS = [join(ROOT, "packages/ts/src"), join(ROOT, "packages/ts-executors/src")];

/**
 * Files where raw async IS the sanctioned boundary (R-no-raw-async / D130). Keep this set
 * as small as possible — every entry is a hole in the guard. When a real async pool
 * (WorkerPool/RemotePool, D20) lands, add the pool/runner file here.
 */
const ALLOW_ALL = new Set<string>([
	"packages/ts/src/adapters/bridge.ts",
	"packages/ts/src/adapters/bridge-remote-responder.ts",
	"packages/ts/src/adapters/environment.ts",
	"packages/ts/src/graph/environment.ts",
	"packages/ts/src/graph/sources.ts",
	"packages/ts/src/graph/worker.ts",
	"packages/ts-executors/src/postgresql-tool-provider.ts",
	// D604 concrete injected container-driver runtime boundary; never part of the sync wave core.
	"packages/ts-executors/src/local-container-postgresql.ts",
	// D624 concrete Docker Engine API host-runtime broker/certifier; never part of the sync wave core.
	"packages/ts-executors/src/local-container-postgresql-docker-engine-api-v0.ts",
	// D624 Node-local Docker Engine API transport entry; sockets/IDs stay implementation-private.
	"packages/ts-executors/src/local-container-postgresql-docker-engine-api-v0/node.ts",
	// D645 native rootless Libpod runtime contract; never part of the sync wave core.
	"packages/ts-executors/src/local-container-postgresql-podman-libpod-api-v0-rootless.ts",
	// D645 Node-local Podman transport entry; sockets/IDs stay implementation-private.
	"packages/ts-executors/src/local-container-postgresql-podman-libpod-api-v0-rootless/node.ts",
	// D667 independently certified local untrusted-JS driver/runtime boundary.
	"packages/ts-executors/src/local-untrusted-js-compute.ts",
	// D667 Node-local rootless Podman broker; sockets/IDs stay implementation-private.
	"packages/ts-executors/src/local-untrusted-js-compute/node.ts",
	// graphrefly-ts:D195 the executor modules' shared closing flow (bounded steps, in-flight wait).
	"packages/ts/src/executors/module-closing.ts",
	// D605 concrete managed control-store, WSS transport, and worker runtime boundary.
	"packages/ts-executors/src/managed-cloud-postgresql.ts",
	// D606 concrete customer endpoint, CAS store, outbound transport, and worker boundary.
	"packages/ts-executors/src/customer-hosted-postgresql.ts",
	// D607 concrete host-owned PostgreSQL run-operations ledger boundary.
	"packages/ts-executors/src/postgresql-run-operations.ts",
	// D609 database-neutral host authority facade and testing-only conformance backend.
	"packages/ts-executors/src/solutions/shared-control-panel-authority.ts",
	"packages/ts-executors/src/testing/shared-control-panel-memory-persistence.ts",
	// D612 concrete E2B Cloud v0 untrusted-compute driver/runtime boundary.
	"packages/ts-executors/src/managed-untrusted-js-compute.ts",
	"packages/ts-executors/src/solutions/production-evaluation-authority.ts",
	"packages/ts-executors/src/testing/production-evaluation-memory-persistence.ts",
]);

/**
 * Pattern-scoped exceptions. D82 storage binding helpers are adapter-owned async
 * outside the sync wave core, but only the Promise forms used for adapter I/O
 * normalization/serialization are allowed there. D416 allows the HTTP tool-provider
 * runtime helper to host async driver execution at the Layer C adapter/runtime boundary.
 * Timers, async/await, for-await, and unrelated Promise combinators remain banned
 * unless explicitly listed for a sanctioned boundary file.
 */
const ALLOW_LABELS = new Map<string, ReadonlySet<string>>([
	// graphrefly-ts:D197 the host's timers, the default a graph gives its nodes; every timed node
	// starts its timers on its graph's timers, never on the host's directly.
	["packages/ts/src/graph/timers.ts", new Set<string>(["setTimeout("])],
	// The node-only sources wait on their graph's timers (graphrefly-ts:D197); what is left on the
	// host's is the kill grace of a child process the source started.
	["packages/ts/src/sources/node.ts", new Set<string>(["setTimeout("])],
	// D641 committed-fact journal is application-infrastructure over passive storage.
	// Promise.resolve installs its single-handle serializer before caller/backend code
	// and normalizes synchronous host adapter throws; it never enters the graph wave core.
	["packages/ts/src/committed-facts/index.ts", new Set<string>(["Promise.resolve()"])],
	// D628 focused ClickHouse adapter glue is the host-injected async runtime boundary.
	// Keep the exception pattern-scoped so the surrounding DTO/validation surface stays synchronous.
	[
		"packages/ts-executors/src/solutions/clickhouse-trusted-query-evaluation.ts",
		new Set<string>([
			"new Promise",
			"Promise.<other>()",
			"async function/method/arrow",
			"setTimeout(",
			"await",
		]),
	],
	[
		"packages/ts/src/executors/tool-provider-adapters.ts",
		new Set<string>(["Promise.resolve()", "setTimeout("]),
	],
	[
		"packages/ts/src/storage/append-log.ts",
		new Set<string>(["Promise.resolve()", "Promise.all()"]),
	],
	["packages/ts/src/storage/content-addressed.ts", new Set<string>(["Promise.resolve()"])],
	["packages/ts/src/storage/kv.ts", new Set<string>(["Promise.resolve()"])],
	["packages/ts/src/storage/read-through.ts", new Set<string>(["Promise.resolve()"])],
	["packages/ts/src/storage/wal.ts", new Set<string>(["Promise.resolve()"])],
	["packages/ts/src/storage/browser.ts", new Set<string>(["new Promise"])],
]);

/** Risky code patterns, matched AFTER comment-stripping. */
const PATTERNS: Array<[RegExp, string]> = [
	[/\bsetTimeout\s*\(/, "setTimeout("],
	[/\bsetInterval\s*\(/, "setInterval("],
	[/\bsetImmediate\s*\(/, "setImmediate("],
	[/\bqueueMicrotask\s*\(/, "queueMicrotask("],
	[/\bprocess\s*\.\s*nextTick\b/, "process.nextTick"],
	[/\bnew\s+Promise\b/, "new Promise"],
	[/\bPromise\s*\.\s*resolve\s*\(/, "Promise.resolve()"],
	[/\bPromise\s*\.\s*all\s*\(/, "Promise.all()"],
	[/\bPromise\s*\.\s*(?:reject|race|allSettled|any)\s*\(/, "Promise.<other>()"],
	[/\bfor\s+await\b/, "for await"],
	[/\basync\s+(?:function|\*|\(|[A-Za-z_$])/, "async function/method/arrow"],
	[/\bawait\s/, "await"],
];

/** Strip `//` line comments and `/* *\/` block comments, preserving newlines for line numbers. */
function stripComments(text: string): string {
	let out = "";
	let state: "code" | "line" | "block" = "code";
	for (let i = 0; i < text.length; i++) {
		const two = text.slice(i, i + 2);
		if (state === "code") {
			if (two === "//") {
				state = "line";
				i++;
			} else if (two === "/*") {
				state = "block";
				i++;
			} else {
				out += text[i];
			}
		} else if (state === "line") {
			if (text[i] === "\n") {
				state = "code";
				out += "\n";
			}
		} else {
			// block
			if (two === "*/") {
				state = "code";
				i++;
			} else if (text[i] === "\n") {
				out += "\n";
			}
		}
	}
	return out;
}

function walk(dir: string, out: string[]): void {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.name === "node_modules" || e.name === "dist" || e.name === "__tests__") continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else if (/\.(ts|tsx|mts|cts)$/.test(e.name)) out.push(p);
	}
}

const files: string[] = [];
for (const src of SRCS) {
	try {
		if (statSync(src).isDirectory()) walk(src, files);
	} catch {
		console.error(`check-no-raw-async: ${relative(ROOT, src)} not found`);
		process.exit(1);
	}
}

let violations = 0;
for (const fileAbs of files) {
	const repoRel = relative(ROOT, fileAbs).split("\\").join("/");
	if (ALLOW_ALL.has(repoRel)) continue;
	const allowedLabels = ALLOW_LABELS.get(repoRel);
	const lines = stripComments(readFileSync(fileAbs, "utf8")).split("\n");
	for (let i = 0; i < lines.length; i++) {
		for (const [re, label] of PATTERNS) {
			if (re.test(lines[i])) {
				if (allowedLabels?.has(label)) continue;
				violations++;
				console.error(
					`check-no-raw-async: ${repoRel}:${i + 1} uses raw async \`${label}\` — ` +
						"async boundaries live ONLY in sources / the pool-runner layer (R-no-raw-async / F-SYNC-CORE). " +
						"Move it into a source (graph/sources.ts), or add this file to the ALLOW set if it IS the pool/runner boundary.",
				);
			}
		}
	}
}

if (violations > 0) {
	console.error(`\ncheck-no-raw-async: ${violations} violation(s).`);
	process.exit(1);
}
console.log(
	`check-no-raw-async: ${files.length} files checked, no raw async outside the sanctioned boundary ` +
		`(${ALLOW_ALL.size} whole-file allowlisted, ${ALLOW_LABELS.size} pattern-scoped).`,
);
