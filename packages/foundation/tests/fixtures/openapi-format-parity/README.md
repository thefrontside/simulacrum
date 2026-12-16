# OpenAPI format fixtures

These 22 files come from the [JSON Schema Test Suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite). We keep a local copy so the OpenAPI conformance tests can run offline. All files match [revision `89e83a7`](https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/89e83a74014617ffbe79a56d83d14d054cd11417/tests/draft2020-12).

## Updating the fixtures

1. Choose a revision from the upstream [Draft 2020-12 tests](https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/legacy/tests/draft2020-12). Copy each `optional/format/<name>.json` to `2020-12-<name>.json` and copy `format.json` to `2020-12-format-annotation.json`. Preserve the upstream file contents.
2. From the repository root, run `pnpm --filter @simulacrum/foundation-simulator exec vitest run tests/openapi-schema-conformance.test.ts`.
3. Review any changed expectations in [the conformance tests](../../openapi-schema-conformance.test.ts). Update the fixture revision and license links to point to the new revision.

The optional format tests compare supported formats with upstream expectations. The test file lists known differences by name. IDN email, IDN hostname, IRI, and IRI reference are treated as annotations. The annotation fixture runs with all format checks disabled.

The fixtures are available under the [upstream MIT license](https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/89e83a74014617ffbe79a56d83d14d054cd11417/LICENSE).
