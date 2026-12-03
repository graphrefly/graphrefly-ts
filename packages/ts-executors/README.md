# @graphrefly/ts-executors

Concrete executor and solution bindings built on [`@graphrefly/ts`](../ts/README.md): the PostgreSQL
tool provider, local-container, managed-cloud and customer-hosted PostgreSQL runtimes, governed run
operations, local and managed untrusted JavaScript compute, and the shared control panel, production
evaluation and ClickHouse trusted-query authorities.

They moved out of `@graphrefly/ts` (graphrefly-ts:D209, under graphrefly:D833), so the graph core no
longer contains or releases them. Their behaviour is unchanged; only the import specifiers changed:
`@graphrefly/ts/executors/<binding>` is now `@graphrefly/ts-executors/<binding>`, and
`@graphrefly/ts/solutions/<name>` and `@graphrefly/ts/testing/<name>` keep their path under
`@graphrefly/ts-executors/`. The old subpaths are removed, with no alias.

`@graphrefly/ts` is a peer dependency: the bindings use core only through its public entry points
(including `@graphrefly/ts/module-authoring`), so they share the application's graph core and its
batch and wave state. The package has no root entry; import each binding from its own subpath.

Not published yet: the package is marked `private` so a release run does not publish it before its
first release is decided. That release needs a `@graphrefly/ts` release that has
`@graphrefly/ts/module-authoring` (core 0.10.0 on npm does not), a peer range naming it, and the
first publish done by hand as the release workflow requires for a new package.

## Subpaths

- `@graphrefly/ts-executors/customer-hosted-postgresql`
- `@graphrefly/ts-executors/execution-environment`
- `@graphrefly/ts-executors/local-container-postgresql`
- `@graphrefly/ts-executors/local-container-postgresql-docker-engine-api-v0`
- `@graphrefly/ts-executors/local-container-postgresql-docker-engine-api-v0/node`
- `@graphrefly/ts-executors/local-container-postgresql-podman-libpod-api-v0-rootless`
- `@graphrefly/ts-executors/local-container-postgresql-podman-libpod-api-v0-rootless/node`
- `@graphrefly/ts-executors/local-untrusted-js-compute`
- `@graphrefly/ts-executors/local-untrusted-js-compute/node`
- `@graphrefly/ts-executors/local-untrusted-js-compute/runner/Containerfile`
- `@graphrefly/ts-executors/local-untrusted-js-compute/runner/local-untrusted-js-runner.mjs`
- `@graphrefly/ts-executors/managed-cloud-postgresql`
- `@graphrefly/ts-executors/managed-untrusted-js-compute`
- `@graphrefly/ts-executors/postgresql-run-operations`
- `@graphrefly/ts-executors/postgresql-tool-provider`
- `@graphrefly/ts-executors/solutions/clickhouse-trusted-query-evaluation`
- `@graphrefly/ts-executors/solutions/production-evaluation-authority`
- `@graphrefly/ts-executors/solutions/shared-control-panel-authority`
- `@graphrefly/ts-executors/testing/production-evaluation-memory-persistence`
- `@graphrefly/ts-executors/testing/shared-control-panel-memory-persistence`

The local untrusted JavaScript runner bundles `@graphrefly/ts`; its driver reports the revision of
that bundled core as its GraphReFly package revision, as before the split.
