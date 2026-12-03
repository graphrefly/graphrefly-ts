import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const packageRoot = dirname(fileURLToPath(import.meta.url));
const coreRoot = resolve(packageRoot, "../ts");
const core = JSON.parse(readFileSync(resolve(coreRoot, "package.json"), "utf8"));
const coreRevision = `graphrefly-ts:${core.version}`;

// Tests run before either package is built: each public @graphrefly/ts subpath resolves to the core
// source file its export builds from, and nothing else does (graphrefly:D833: public entries only).
const coreAliases = Object.entries(core.exports as Record<string, unknown>).flatMap(
	([subpath, target]) => {
		const types = (target as { import?: { types?: string } }).import?.types;
		if (typeof types !== "string") return [];
		const source = resolve(
			coreRoot,
			types.replace(/^\.\/dist\//, "src/").replace(/\.d\.ts$/, ".ts"),
		);
		const name = subpath === "." ? "@graphrefly/ts" : `@graphrefly/ts/${subpath.slice(2)}`;
		return [{ find: new RegExp(`^${name.replaceAll("/", "\\/")}$`), replacement: source }];
	},
);

export default defineConfig({
	define: {
		__GRAPHREFLY_TS_PACKAGE_REVISION__: JSON.stringify(coreRevision),
	},
	resolve: { alias: coreAliases },
	test: {
		include: ["src/**/*.test.ts"],
	},
});
