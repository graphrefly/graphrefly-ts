/**
 * Graph-bound observe storage adapters.
 *
 * Passive storage lives under ../storage. This subpath owns bridges that need
 * Graph.observe() (R-graph-surface@1) and therefore sit above both graph and passive storage
 * (D125).
 */

import type { Graph } from "../graph/graph.js";
import type { ObserveEvent } from "../graph/inspect.js";
import { cloneStrictJsonValue } from "../json/codec.js";
import type { AppendLogStorageTier } from "../storage/append-log.js";
import {
	type ObserveEventFrame,
	type ObserveEventLogPage,
	observeEventFrame,
} from "../storage/observe-event-log.js";
import {
	startStorageDisposeBound,
	storageDisposeBoundMs,
	storageDisposeExpiredMessage,
} from "./storage-dispose.js";

/** Adapter-owned sink for observed graph events (D57/D74/D125). */
export interface ObserveSink<T = ObserveEvent> {
	/** Persist or forward one mapped observe event. Thenables are serialized in observe order. */
	write(event: T): void | PromiseLike<void>;
	/** Optional adapter flush barrier. Runs after all earlier writes. */
	flush?(): void | PromiseLike<void>;
	/** Optional adapter rollback hook. Runs after all earlier writes. */
	rollback?(): void | PromiseLike<void>;
	/** Optional adapter cleanup hook. Runs once after queued work drains. */
	dispose?(): void | PromiseLike<void>;
}

/** Error routing context for attachObserveSink lifecycle hooks. */
export interface ObserveSinkErrorContext<T = ObserveEvent> {
	phase: "map" | "write" | "flush" | "rollback" | "dispose";
	event?: ObserveEvent;
	value?: T;
}

/** Queue-drain completion callback for observe-sink control calls (D75). */
export type ObserveSinkDone = () => void;

/** Options for attaching a sink to the read-only observe egress (D74/D125). */
export interface AttachObserveSinkOptions<T = ObserveEvent> {
	/** The ids to observe; every id `graph.describe()` gives at attach time when omitted. */
	ids?: readonly string[];
	/** Optional projection/filter. Return `undefined` to drop an observed event. */
	map?: (event: ObserveEvent) => T | undefined;
	/** Optional error hook for mapper, write, and lifecycle failures. */
	onError?: (error: unknown, ctx: ObserveSinkErrorContext<T>) => void;
	/** How long dispose waits for the queued writes and the sink's dispose; 5 s by default (D205). */
	disposeBoundMs?: number;
}

/** Done-only callback control handle for an attached observe sink (D75). */
export interface ObserveSinkHandle {
	flush(done?: ObserveSinkDone): void;
	rollback(done?: ObserveSinkDone): void;
	/**
	 * Stops observing, then waits for every write queued before it and for the sink's own dispose,
	 * and calls done (graphrefly-ts:D205). It waits at most disposeBoundMs (5 s by default): when
	 * that bound expires it stops waiting, calls onError with phase dispose (an error naming how
	 * many unfinished writes it abandoned), and calls every done still waiting. A second dispose
	 * joins the first, and a flush or rollback called once dispose was requested runs nothing and is
	 * done when the dispose ends.
	 */
	dispose(done?: ObserveSinkDone): void;
}

type QueueItem<T> =
	| { kind: "write"; event: ObserveEvent; value: T }
	| { kind: "flush"; done?: ObserveSinkDone }
	| { kind: "rollback"; done?: ObserveSinkDone }
	| { kind: "dispose" };

/** Options for persisting Graph.observe() events into an append log. */
export interface AttachObserveEventLogOptions<T = ObserveEvent> {
	/** Required non-empty ids to observe. Whole-graph persistence is never implicit (D641). */
	ids: readonly string[];
	stream?: string;
	/** Required bounded projection/filter into durable strict DATA (D641). */
	map: (event: ObserveEvent) => T | undefined;
	onError?: (error: unknown, ctx: ObserveSinkErrorContext<ObserveEventFrame<T>>) => void;
	/** How long dispose waits for the queued writes and the log; 5 s by default (D205). */
	disposeBoundMs?: number;
}

/** Done-callback lifecycle handle for an attached observe-event log. */
export interface ObserveEventLogHandle extends ObserveSinkHandle {
	flush(done?: ObserveSinkDone): void;
	rollback(done?: ObserveSinkDone): void;
	/**
	 * Stops observing, then waits for every write queued before it and for the sink's own dispose,
	 * and calls done (graphrefly-ts:D205). It waits at most disposeBoundMs (5 s by default): when
	 * that bound expires it stops waiting, calls onError with phase dispose (an error naming how
	 * many unfinished writes it abandoned), and calls every done still waiting. A second dispose
	 * joins the first, and a flush or rollback called once dispose was requested runs nothing and is
	 * done when the dispose ends.
	 */
	dispose(done?: ObserveSinkDone): void;
}

export type { ObserveEventFrame, ObserveEventLogPage };

/**
 * Attach adapter-owned storage to `Graph.observe()` read-only egress (D57/D74/D125). Writes are
 * serialized in observe order; lifecycle barriers drain the queue without mutating graph topology.
 * @param graph - Graph that owns the created nodes or projector.
 * @param sink - sink value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns A `ObserveSinkHandle` value.
 * @category adapters
 * @example
 * ```ts
 * import { attachObserveSink } from "@graphrefly/ts/adapters/observe-storage";
 * ```
 */
export function attachObserveSink<T = ObserveEvent>(
	graph: Graph,
	sink: ObserveSink<T>,
	opts: AttachObserveSinkOptions<T> = {},
): ObserveSinkHandle {
	const { map, onError } = opts;
	const disposeBoundMs = storageDisposeBoundMs(opts.disposeBoundMs, "attachObserveSink");
	const ids = opts.ids ?? graph.describe().map((node) => node.id);
	const queue: QueueItem<T>[] = [];
	// Every caller waiting on the dispose: dispose() callers, and controls called once it was
	// requested (graphrefly-ts:D205 (3)).
	const disposeDone: ObserveSinkDone[] = [];
	let draining = false;
	let current: QueueItem<T> | undefined;
	let disposeRequested = false;
	let disposed = false;
	let clearDisposeBound: (() => void) | undefined;

	function report(error: unknown, ctx: ObserveSinkErrorContext<T>): void {
		if (!onError) return;
		try {
			onError(error, ctx);
		} catch {
			// Error routing is best-effort; never let adapter logging wedge the queue.
		}
	}

	function callDone(done?: ObserveSinkDone): void {
		try {
			done?.();
		} catch {
			// Completion callbacks are advisory only; never wedge the queue on observer code.
		}
	}

	function run(item: QueueItem<T>): void | PromiseLike<void> {
		switch (item.kind) {
			case "write":
				return sink.write(item.value);
			case "flush":
				return sink.flush?.();
			case "rollback":
				return sink.rollback?.();
			case "dispose":
				return sink.dispose?.();
		}
	}

	function finish(item: QueueItem<T>): void {
		// Work that settles after an expired dispose bound changes nothing (graphrefly-ts:D205 (2)).
		if (disposed) return;
		current = undefined;
		if (item.kind === "dispose") {
			disposed = true;
			clearDisposeBound?.();
			for (const done of disposeDone.splice(0)) callDone(done);
		} else if (item.kind !== "write") {
			callDone(item.done);
		}
		draining = false;
		drain();
	}

	/**
	 * The dispose bound expired (graphrefly-ts:D205 (2)): stop waiting, report the expiry with the
	 * number of writes abandoned, and call every done still waiting.
	 */
	function expireDispose(): void {
		if (disposed) return;
		const pending = current === undefined ? queue.splice(0) : [current, ...queue.splice(0)];
		const abandonedWrites = pending.filter((item) => item.kind === "write").length;
		disposed = true;
		draining = false;
		current = undefined;
		report(
			Object.assign(
				new Error(
					storageDisposeExpiredMessage("attachObserveSink", disposeBoundMs, abandonedWrites),
				),
				{ name: "DisposeTimedOutError", abandonedWrites },
			),
			{ phase: "dispose" },
		);
		for (const item of pending)
			if (item.kind === "flush" || item.kind === "rollback") callDone(item.done);
		for (const done of disposeDone.splice(0)) callDone(done);
	}

	function fail(item: QueueItem<T>, error: unknown): void {
		if (disposed) return;
		if (item.kind === "write")
			report(error, { phase: "write", event: item.event, value: item.value });
		else report(error, { phase: item.kind });
		finish(item);
	}

	function chainThenable(item: QueueItem<T>, value: unknown): boolean {
		if ((typeof value !== "object" && typeof value !== "function") || value === null) return false;

		let then: unknown;
		try {
			then = (value as { then?: unknown }).then;
		} catch (error) {
			fail(item, error);
			return true;
		}
		if (typeof then !== "function") return false;

		let settled = false;
		const settle = (next: () => void) => {
			if (settled) return;
			settled = true;
			next();
		};
		try {
			(then as (onFulfilled: () => void, onRejected: (error: unknown) => void) => unknown).call(
				value,
				() => settle(() => finish(item)),
				(error) => settle(() => fail(item, error)),
			);
		} catch (error) {
			settle(() => fail(item, error));
		}
		return true;
	}

	function drain(): void {
		if (draining || disposed) return;
		const item = queue.shift();
		if (!item) return;
		draining = true;
		current = item;
		let result: void | PromiseLike<void>;
		try {
			result = run(item);
		} catch (error) {
			fail(item, error);
			return;
		}
		if (chainThenable(item, result)) return;
		finish(item);
	}

	function enqueueBarrier(kind: "flush" | "rollback", done?: ObserveSinkDone): void {
		if (disposed) {
			callDone(done);
			return;
		}
		// A control called once dispose was requested runs nothing and is done when the dispose ends
		// (graphrefly-ts:D205 (3)).
		if (disposeRequested) {
			if (done) disposeDone.push(done);
			return;
		}
		queue.push({ kind, done });
		drain();
	}

	const stop = graph.observe(ids, (event) => {
		if (disposeRequested) return;
		let value: T | undefined;
		try {
			value = map ? map(event) : (event as unknown as T);
		} catch (error) {
			report(error, { phase: "map", event });
			return;
		}
		if (value === undefined) return;
		queue.push({ kind: "write", event, value });
		drain();
	});

	return {
		flush(done?: ObserveSinkDone): void {
			enqueueBarrier("flush", done);
		},
		rollback(done?: ObserveSinkDone): void {
			enqueueBarrier("rollback", done);
		},
		dispose(done?: ObserveSinkDone): void {
			if (disposed) {
				callDone(done);
				return;
			}
			if (done) disposeDone.push(done);
			if (disposeRequested) {
				return;
			}
			disposeRequested = true;
			stop();
			clearDisposeBound = startStorageDisposeBound(graph, disposeBoundMs, expireDispose);
			queue.push({ kind: "dispose" });
			drain();
		},
	};
}

/**
 * Persist Graph.observe() events to an append log. This is a graph-bound
 * adapter over passive storage frames, not graph restore or projection.
 * @param graph - Graph that owns the created nodes or projector.
 * @param log - log value used by the helper.
 * @param opts - Options that configure the helper.
 * @returns A `ObserveEventLogHandle` value.
 * @category adapters
 * @example
 * ```ts
 * import { attachObserveEventLog } from "@graphrefly/ts/adapters/observe-storage";
 * ```
 */
export function attachObserveEventLog<T = ObserveEvent>(
	graph: Graph,
	log: AppendLogStorageTier<ObserveEventFrame<T>>,
	opts: AttachObserveEventLogOptions<T>,
): ObserveEventLogHandle {
	if (!Array.isArray(opts.ids) || opts.ids.length === 0) {
		throw new TypeError("attachObserveEventLog: ids must be a non-empty list of node ids");
	}
	if (typeof opts.map !== "function") {
		throw new TypeError("attachObserveEventLog: map must be an explicit DATA projection/filter");
	}
	let nextSeq = 0;
	return attachObserveSink<ObserveEventFrame<T>>(
		graph,
		{ write: (frame) => log.append(frame).then(() => undefined) },
		{
			ids: opts.ids,
			map: (event) => {
				const value = opts.map(event);
				if (value === undefined) return undefined;
				const canonical = cloneStrictJsonValue(
					value,
					"attachObserveEventLog.mappedValue",
				) as unknown as T;
				const frame = cloneStrictJsonValue(
					observeEventFrame(event, nextSeq, canonical, opts),
					"attachObserveEventLog.frame",
				) as unknown as ObserveEventFrame<T>;
				nextSeq += 1;
				return frame;
			},
			onError: opts.onError,
			...(opts.disposeBoundMs === undefined ? {} : { disposeBoundMs: opts.disposeBoundMs }),
		},
	);
}
