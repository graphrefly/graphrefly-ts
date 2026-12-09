/**
 * The public surface for module authors (graphrefly-ts:D209, under graphrefly:D833): what a module
 * built on `@graphrefly/ts` in another package, such as `@graphrefly/ts-executors`, uses of core that
 * no other entry exports. A binding package reaches core only through public entry points; this one
 * holds the module closing flow (graphrefly-ts:D195), whose one copy stays in core, the graph's
 * timers a module bounds its work on (graphrefly-ts:D223), the module write guard and naming every
 * module uses, the canonical tuple keys of record identities, and the
 * topology projection of a render snapshot. Application code has no use for it.
 *
 * @module
 */

export {
	DEFAULT_CLOSE_STEP_BOUND_MS,
	driverErrorType,
	IN_FLIGHT_STEP,
	type ModuleCloseStep,
	type ModuleClosing,
	type ModuleClosingOptions,
	moduleClosing,
	sweepOnInputs,
} from "../executors/module-closing.js";
export { topologyFromRender } from "../graph/describe.js";
export { timersOfGraph } from "../graph/graph.js";
export {
	ModuleCloseState,
	moduleWrite,
	syncModuleClose,
} from "../graph/module-closing.js";
export { moduleName } from "../graph/module-naming.js";
export { canonicalTupleKey, compoundTupleKey, parseCanonicalTupleKey } from "../identity.js";
