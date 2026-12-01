import { assertLocalName } from "../node/naming.js";
import type { Node } from "../node/node.js";
import type { Graph } from "./graph.js";
import { graphRegistrations } from "./graph-lifecycle.js";

/** Internal module scopes preserve caller names and allocate collision-free defaults. */
export function moduleName(graph: Graph, name: string | undefined, prefix: string): string {
	assertLocalName(name);
	if (name !== undefined) return name;
	const registrar = graphRegistrations.get(graph);
	if (registrar === undefined) throw new Error("module name: graph lifecycle unavailable");
	return registrar.allocateModuleName(prefix);
}

/**
 * Refuse, before a module builds any node, the ids it will register when one is taken or retired,
 * and a dependency of another graph or one this graph released: a refused build registers nothing.
 */
export function assertModuleBuild(
	graph: Graph,
	ids: readonly string[],
	deps: readonly Node<unknown>[],
	label: string,
): void {
	for (const id of ids) assertLocalName(id);
	const registrar = graphRegistrations.get(graph);
	if (registrar === undefined) throw new Error("module build: graph lifecycle unavailable");
	registrar.assertModuleBuild(ids, deps, label);
}
