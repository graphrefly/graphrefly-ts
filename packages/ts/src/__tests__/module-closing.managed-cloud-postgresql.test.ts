/**
 * graphrefly-ts:EXECUTOR-LIFECYCLE-AFTER-RELEASE-TS: the shared closing suite against
 * managed-cloud-postgresql.
 */
import type { DataIssue } from "../data/index.js";
import {
	MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	type ManagedCloudPostgresqlManifest,
	type ManagedCloudPostgresqlReadiness,
	managedCloudPostgresqlRuntime,
} from "../executors/managed-cloud-postgresql.js";
import { graph } from "../graph/graph.js";
import type { Node } from "../node/node.js";
import type { ToolProviderAdapterRunRequested } from "../orchestration/index.js";
import { type BuildOptions, type Built, closingSuite, spyWrites } from "./helpers/closing-suite.js";
import {
	allowAuthorizationRecheckDriver,
	input,
	manifest,
	readiness,
	run,
	Store,
	Transport,
} from "./helpers/managed-cloud-fixtures.js";

const never = () => new Promise<never>(() => {});

class LoggedStore extends Store {
	constructor(
		private readonly log: string[],
		private readonly hangClose: boolean,
	) {
		super();
	}
	held?: () => void;
	holdClaim = false;
	override async admit(...args: Parameters<Store["admit"]>) {
		this.log.push("store.admit");
		return super.admit(...args);
	}
	override async claim() {
		this.log.push("store.claim");
		if (this.holdClaim)
			await new Promise<void>((resolve) => {
				this.held = resolve;
			});
		return super.claim();
	}
	override async rejectClaim(...args: Parameters<Store["rejectClaim"]>) {
		this.log.push("store.rejectClaim");
		return super.rejectClaim(...args);
	}
	override async close() {
		this.log.push("store.close");
		if (this.hangClose) return never();
	}
}

class LoggedTransport extends Transport {
	constructor(
		private readonly log: string[],
		private readonly hangClose: boolean,
	) {
		super();
	}
	override async send(...args: Parameters<Transport["send"]>) {
		this.log.push(`transport.send:${args[2].kind}`);
		return super.send(...args);
	}
	override async close() {
		this.log.push("transport.close");
		if (this.hangClose) return never();
	}
}

const settle = async () => {
	for (let k = 0; k < 5; k += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

const claim = {
	kind: "claim",
	messageId: "message:claim:1",
	protocolRevision: MANAGED_CLOUD_POSTGRESQL_PROTOCOL,
	workerId: "worker:1",
	sessionEpoch: "epoch:worker:1",
	environmentRevision: "environment-revision:1",
	deploymentRevision: "deployment:1",
	workerRevision: "worker-runtime:1",
	authAttestationRef: { kind: "attestation", id: "auth:1" },
};

async function build(opts: BuildOptions = {}): Promise<Built> {
	const g = graph();
	const calls: string[] = [];
	const store = new LoggedStore(calls, opts.hang === "store");
	const transport = new LoggedTransport(calls, opts.hang === "transport");
	const inputs = g.node([], null, { name: "inputs" });
	const manifests = g.node<ManagedCloudPostgresqlManifest>([], null, { name: "manifests" });
	const postures = g.node<ManagedCloudPostgresqlReadiness>([], null, { name: "postures" });
	const admitted = g.node<ToolProviderAdapterRunRequested>([], null, { name: "admitted" });
	const runtime = managedCloudPostgresqlRuntime(g, {
		expirySweeps: [],
		cancellationRedeliveries: [],
		inputs: (opts.firstInput ?? inputs) as never,
		manifests: [manifests],
		readiness: [postures],
		admittedRunRequests: [admitted],
		store,
		transport,
		authorizationRecheck: allowAuthorizationRecheckDriver(),
		now: () => 10,
	});
	const issues: DataIssue[] = [];
	spyWrites(runtime.issues, issues);
	inputs.set(input());
	manifests.set(manifest());
	postures.set(readiness());
	await settle();
	let admittedOnce = false;
	return {
		g,
		dispose: () => runtime.dispose(),
		memberId: "managedCloudPostgresql/issues",
		member: runtime.issues as Node<unknown>,
		issues,
		calls,
		closeCalls: () => calls.filter((call) => call.endsWith(".close")),
		lateInput() {
			// An admitted run reaches store.admit; a second one for the same run would be refused.
			if (admittedOnce) return;
			admittedOnce = true;
			admitted.set(run());
		},
		async inFlight() {
			admitted.set(run());
			await settle();
			admittedOnce = true;
			store.holdClaim = true;
			transport.onMessage?.(claim);
			await settle();
			return { reply: () => store.held?.() };
		},
		provokeIssue() {
			transport.onMessage?.({ kind: "not-a-message" });
		},
		issueState: runtime.issues as unknown as { complete(): void },
	};
}

closingSuite({
	module: "managed-cloud-postgresql",
	build,
	notApplicable: {
		"run stopped within its bound":
			"no local run: a run executes on a managed-cloud worker under a store lease, which the close does not end; only the store writes its outcome",
		"run answering once closing began":
			"no local run: a run executes on a managed-cloud worker under a store lease, which the close does not end; only the store writes its outcome",
		"run failing once closing began":
			"no local run: a run executes on a managed-cloud worker under a store lease, which the close does not end; only the store writes its outcome",
	},
});
