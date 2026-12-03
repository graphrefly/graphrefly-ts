/**
 * The synchronous part of a module's closing flow (graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS,
 * graphrefly-ts:D195): the errors a close reports, the guard that drops a module's own late writes,
 * and the close of a module with no asynchronous work (a bridge, the execution-environment gate).
 * The asynchronous flow of the executor modules builds on it in `executors/module-closing.ts`.
 */
import type { Node } from "../node/node.js";
import type { StateNode } from "./graph.js";

/**
 * A module's close did not end cleanly. The release of the module's topology group is attempted
 * whatever the close's steps did; this error says what the caller should know.
 * @category graph
 * @example
 * ```ts
 * import { ModuleCloseError } from "@graphrefly/ts";
 * try { await runtime.dispose(); } catch (error) { if (error instanceof ModuleCloseError) console.log(error.module); }
 * ```
 */
export class ModuleCloseError extends Error {
	/** The module's name, as its topology group is named. */
	readonly module: string;
	/** The close's bounded steps that did not end within their bound, in the order they ran. */
	readonly timedOutSteps: readonly string[];

	constructor(module: string, message: string, timedOutSteps: readonly string[] = []) {
		super(message);
		this.name = "ModuleCloseError";
		this.module = module;
		this.timedOutSteps = Object.freeze([...timedOutSteps]);
	}
}

/**
 * The release of a module's topology group was refused (a holder still subscribes to a member,
 * the release ran mid-wave, or an outside node depends on a member). Nothing of the group ended.
 * The close's other steps are done; a later `dispose()` (or `release()` of a bridge) retries only
 * the release (graphrefly-ts:D195 (3)). When some step's bound also expired, `timedOutSteps`
 * names it: the refusal is reported first because it is the one the caller can act on.
 * @category graph
 * @example
 * ```ts
 * import { ReleaseRefusedError } from "@graphrefly/ts";
 * try { await runtime.dispose(); } catch (error) { if (error instanceof ReleaseRefusedError) { unsubscribe(); await runtime.dispose(); } }
 * ```
 */
export class ReleaseRefusedError extends ModuleCloseError {
	constructor(module: string, cause: unknown, timedOutSteps: readonly string[] = []) {
		super(
			module,
			`${module}: the release of its topology group was refused; release what holds it, then close it again`,
			timedOutSteps,
		);
		this.name = "ReleaseRefusedError";
		(this as { cause?: unknown }).cause = cause;
	}
}

/**
 * A bounded step of a module's close did not end within its bound (graphrefly-ts:D195 (2)). The
 * close wrote a `dispose-timed-out` issue naming the step, marked the work still running as
 * canceled, went on with its remaining steps and released its group; then it rejected with this.
 * @category graph
 * @example
 * ```ts
 * import { DisposeTimedOutError } from "@graphrefly/ts";
 * try { await runtime.dispose(); } catch (error) { if (error instanceof DisposeTimedOutError) console.log(error.timedOutSteps); }
 * ```
 */
export class DisposeTimedOutError extends ModuleCloseError {
	constructor(module: string, timedOutSteps: readonly string[]) {
		super(
			module,
			`${module}: closed and released, but these steps did not end within their bound: ${timedOutSteps.join(", ")}`,
			timedOutSteps,
		);
		this.name = "DisposeTimedOutError";
	}
}

/** The issue codes a close writes. */
export const MODULE_CLOSE_ISSUE = Object.freeze({
	/** A bounded step did not end within its bound; the message names the step. */
	timedOut: "dispose-timed-out",
	/** A step threw or rejected; the message names the step. */
	stepFailed: "dispose-step-failed",
});

/** True once a node has ended with COMPLETE or ERROR (R-terminals). */
export function nodeEnded(node: Node<unknown>): boolean {
	return node.status.output !== "open";
}

/**
 * A module's own write to one of its states, dropped once the module's close has reached its
 * release (see {@link endModuleWrites}), once its group is released, or once a holder has ended
 * that state: a module's late internal write ends nowhere rather than throwing
 * into work no one awaits. A holder's write to the state is not routed here and is still refused
 * by R-terminals.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function moduleWrite(group: { readonly released: boolean }) {
	return <T>(node: StateNode<T>, value: NoInfer<T>): void => {
		if (group.released || writesEnded.has(group) || nodeEnded(node as Node<unknown>)) return;
		node.set(value as Exclude<T, (...args: never[]) => unknown>);
	};
}

/** The groups whose module's close has reached its release. */
const writesEnded = new WeakSet<object>();

/**
 * Ends a module's own writes: from now on `moduleWrite(group)` drops every write, also while a
 * refused release keeps the group's states open. A close calls it when it reaches the release, so
 * work that outlives the close (a reply past its bound) writes nothing after `dispose()` settled.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function endModuleWrites(group: object): void {
	writesEnded.add(group);
}

/**
 * The steps every close shares: mark closing, stop each input on its own, release.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export class ModuleCloseState {
	readonly module: string;
	private readonly _controller = new AbortController();
	private readonly _inputs: Array<() => void> = [];
	private readonly _release: () => void;
	private _released = false;

	constructor(module: string, release: () => void) {
		this.module = module;
		this._release = release;
	}

	/** Aborted when closing begins; every piece of the module's work reads it. */
	get signal(): AbortSignal {
		return this._controller.signal;
	}

	get closing(): boolean {
		return this._controller.signal.aborted;
	}

	get released(): boolean {
		return this._released;
	}

	/** Registers an input's unsubscribe; once closing has begun the input is stopped at once. */
	input(unsubscribe: () => void, onFailure?: (error: unknown) => void): void {
		if (this.closing) this._stop(unsubscribe, onFailure);
		else this._inputs.push(unsubscribe);
	}

	/**
	 * Step 1 and 2: mark closing (abort the signal), then stop every input, each on its own so that
	 * one that throws leaves no later input subscribed. Returns false when closing had already begun.
	 */
	begin(onFailure?: (error: unknown) => void): boolean {
		if (this.closing) return false;
		this._controller.abort();
		const inputs = this._inputs.splice(0);
		for (const unsubscribe of inputs) this._stop(unsubscribe, onFailure);
		return true;
	}

	/** Step 5: release the group; returns the refusal, or undefined once released. */
	release(): unknown {
		if (this._released) return undefined;
		try {
			this._release();
			this._released = true;
			return undefined;
		} catch (refusal) {
			return refusal ?? new Error("release refused");
		}
	}

	private _stop(unsubscribe: () => void, onFailure?: (error: unknown) => void): void {
		try {
			unsubscribe();
		} catch (error) {
			onFailure?.(error);
		}
	}
}

/**
 * The close of a module with no asynchronous work, as a bridge's `release()` or the execution
 * gate's `dispose()`: mark closing, stop every input on its own, release the group, and throw
 * {@link ReleaseRefusedError} when the release is refused. The inputs stay stopped after a refusal
 * (graphrefly-ts:D195 (3)): a later call retries only the release, so a bridge never re-attaches
 * and never replays a cached value.
 * For module authors: exported from `@graphrefly/ts/module-authoring` (graphrefly-ts:D209).
 */
export function syncModuleClose(state: ModuleCloseState, onClosing?: () => void): void {
	if (state.begin()) onClosing?.();
	const refusal = state.release();
	if (refusal !== undefined) throw new ReleaseRefusedError(state.module, refusal);
}
