# OpenAPI format parity fixtures

These are upstream test vectors copied into the repository so the tests run offline:

- `2020-12-*.json` comes from the JSON Schema Test Suite's Draft 2020-12 `optional/format` directory: <https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/main/tests/draft2020-12/optional/format>
- `2020-12-format-annotation.json` comes from its Draft 2020-12 `format.json`: <https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/main/tests/draft2020-12/format.json>

The upstream MIT license is included in [LICENSE](./LICENSE). The optional format vectors use the JSON Schema Test Suite's expected results as the baseline for formats we assert. The test suite checks IDN email, IDN hostname, IRI, and IRI reference as annotations and tracks known differences for supported formats in [openapi-schema-conformance.test.ts](../../openapi-schema-conformance.test.ts).

The format annotation vectors run with format checks disabled to verify that they do not affect validation.
