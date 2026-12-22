import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { createOpenApiRefResolver } from "../src/openapi/references.ts";
import { openApiSchemaToZod } from "../src/openapi/schema/convert.ts";
import { schemaKeywordDisposition } from "../src/openapi/schema/keywords.ts";

const thenKeyword = ["th", "en"].join("");
const formatFixtureDirectory = new URL("./fixtures/openapi-format-parity/", import.meta.url);
const formatFixtureFiles = readdirSync(fileURLToPath(formatFixtureDirectory));
const formatsAssertedBySimulator = new Set([
  "date",
  "date-time",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "json-pointer",
  "regex",
  "relative-json-pointer",
  "time",
  "uri",
  "uri-reference",
  "uri-template",
  "uuid",
]);
const knownSpecificationFormatGaps: Record<string, string[]> = {
  "2020-12-duration.json": [
    "years and days cannot appear without months",
    "hours and seconds cannot appear without minutes",
  ],
  "2020-12-ecmascript-regex.json": ["when used as a pattern"],
  "2020-12-email.json": [
    "a quoted string with a space in the local part is valid",
    "a quoted string with a double dot in the local part is valid",
    "a quoted string with a @ in the local part is valid",
    "an IPv4-address-literal after the @ is valid",
    "an IPv6-address-literal after the @ is valid",
    "an empty quoted string in the local part is valid",
    "a quoted string containing only a space in the local part is valid",
    "a quoted string with no special characters in the local part is valid",
    "a quoted pair in the local part is valid",
    "an escaped double quote in the local part is valid",
    "an escaped backslash in the local part is valid",
    "a single-label domain is valid",
    "a lowercase IPv6 tag in an address literal is valid",
  ],
  "2020-12-hostname.json": [
    "trailing dot",
    "invalid Punycode",
    "contains illegal char U+302E Hangul single dot tone mark",
    "Begins with a Spacing Combining Mark",
    "Begins with a Nonspacing Mark",
    "Begins with an Enclosing Mark",
    "Exceptions that are DISALLOWED, right-to-left chars",
    "Exceptions that are DISALLOWED, left-to-right chars",
    "MIDDLE DOT with no preceding 'l'",
    "MIDDLE DOT with nothing preceding",
    "MIDDLE DOT with no following 'l'",
    "MIDDLE DOT with nothing following",
    "Greek KERAIA not followed by Greek",
    "Greek KERAIA not followed by anything",
    "Hebrew GERESH not preceded by Hebrew",
    "Hebrew GERESH not preceded by anything",
    "Hebrew GERSHAYIM not preceded by Hebrew",
    "Hebrew GERSHAYIM not preceded by anything",
    "KATAKANA MIDDLE DOT with no Hiragana, Katakana, or Han",
    "KATAKANA MIDDLE DOT with no other characters",
    "Arabic-Indic digits mixed with Extended Arabic-Indic digits",
    "ZERO WIDTH JOINER not preceded by Virama",
    "ZERO WIDTH JOINER not preceded by anything",
    'contains "--" in the 3rd and 4th position',
  ],
  "2020-12-uri-reference.json": [
    "square brackets outside an authority",
    "more than one at-sign in the authority",
    "a colon in the first segment of a relative-path reference",
  ],
  "2020-12-uri-template.json": [
    "a dotted variable name is valid",
    "a delete character in a literal is invalid",
    "an apostrophe in a literal is valid",
  ],
  "2020-12-uri.json": ["square brackets are not allowed in a path segment"],
  "2020-12-uuid.json": ["URN prefixed UUID is invalid"],
};

interface FormatFixtureTest {
  description: string;
  data: unknown;
  valid: boolean;
}

interface FormatFixtureGroup {
  description: string;
  schema: Record<string, unknown>;
  tests: FormatFixtureTest[];
}

function readFormatFixture(filename: string): FormatFixtureGroup[] {
  return JSON.parse(
    readFileSync(new URL(filename, formatFixtureDirectory), "utf8"),
  ) as FormatFixtureGroup[];
}

const parityCases: Array<{
  name: string;
  schema: Record<string, unknown>;
  values: unknown[];
  valid: boolean[];
}> = [
  {
    name: "scalar constraints and type inference",
    schema: { minimum: 2, exclusiveMaximum: 8 },
    values: [1, 2, 7, 8, "4", null],
    valid: [false, true, true, false, true, true],
  },
  {
    name: "composition and logical keywords",
    schema: {
      type: "object",
      properties: { kind: { type: "string" }, value: { type: "integer" } },
      required: ["kind"],
      if: { properties: { kind: { const: "number" } } },
      [thenKeyword]: { required: ["value"], properties: { value: { minimum: 1 } } },
      else: { properties: { value: { maximum: 0 } } },
      not: { required: ["blocked"] },
    },
    values: [
      { kind: "number", value: 2 },
      { kind: "number" },
      { kind: "other", value: 0 },
      { kind: "other", value: 1 },
      { kind: "number", value: 2, blocked: true },
    ],
    valid: [true, false, true, false, false],
  },
  {
    name: "dependent and property-name constraints",
    schema: {
      type: "object",
      properties: { credit_card: { type: "number" }, billing_address: { type: "string" } },
      dependentRequired: { credit_card: ["billing_address"] },
      propertyNames: { pattern: "^[a-z_]+$" },
    },
    values: [
      {},
      { credit_card: 123, billing_address: "street" },
      { credit_card: 123 },
      { "Bad-Key": true },
    ],
    valid: [true, true, false, false],
  },
  {
    name: "evaluated properties through applicators",
    schema: {
      allOf: [
        { properties: { name: { type: "string" } }, required: ["name"] },
        { properties: { count: { type: "integer" } }, required: ["count"] },
      ],
      unevaluatedProperties: false,
    },
    values: [
      { name: "thing", count: 1 },
      { name: "thing", count: 1, extra: true },
      { name: "thing" },
    ],
    valid: [true, false, false],
  },
  {
    name: "evaluated array items through applicators",
    schema: {
      allOf: [{ prefixItems: [{ type: "string" }] }],
      unevaluatedItems: false,
    },
    values: [[], ["first"], ["first", "tail"]],
    valid: [true, true, false],
  },
  {
    name: "contains counts and structural uniqueness",
    schema: {
      type: "array",
      contains: { type: "integer" },
      minContains: 1,
      maxContains: 2,
      uniqueItems: true,
    },
    values: [
      [],
      ["a", 1],
      [1, 2],
      [1, 2, 3],
      [
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ],
    ],
    valid: [false, true, true, false, false],
  },
  {
    name: "date-time format",
    schema: { type: "string", format: "date-time" },
    values: [
      "2025-02-28T23:59:59Z",
      "2025-02-30T23:59:59Z",
      "2025-02-28T23:59:59",
      "2025-02-28T23:59:59+02:00",
    ],
    valid: [true, false, false, true],
  },
  {
    name: "date and time formats",
    schema: {
      anyOf: [
        { type: "string", format: "date" },
        { type: "string", format: "time" },
      ],
    },
    values: ["2024-02-29", "2025-02-29", "23:59:59Z", "12:00:00", "not a date or time"],
    valid: [true, false, true, false, false],
  },
  {
    name: "URI formats",
    schema: { type: "string", format: "uri-reference" },
    values: ["https://example.com/a", "../pets/1", "#fragment", "bad%escape"],
    valid: [true, true, true, false],
  },
  {
    name: "host, address, and email formats",
    schema: {
      anyOf: [
        { type: "string", format: "hostname" },
        { type: "string", format: "ipv4" },
        { type: "string", format: "ipv6" },
        { type: "string", format: "email" },
      ],
    },
    values: [
      "api.example.com",
      "-invalid.example",
      "192.168.1.1",
      "256.1.1.1",
      "2001:db8::1",
      "not-an-ipv6",
      "dev+tag@example.com",
      "not-an-email",
    ],
    valid: [true, false, true, true, true, true, true, true],
  },
  {
    name: "pointer and byte formats",
    schema: {
      anyOf: [
        { type: "string", format: "json-pointer" },
        { type: "string", format: "relative-json-pointer" },
        { type: "string", format: "byte" },
      ],
    },
    values: ["/users/0/name", "/bad/~2escape", "2/foo", "2.5/foo", "aGVsbG8=", "not base64!"],
    valid: [true, false, true, false, true, false],
  },
  {
    name: "duration and URI-template formats",
    schema: {
      anyOf: [
        { type: "string", format: "duration" },
        { type: "string", format: "uri-template" },
      ],
    },
    values: [
      "P3Y6M4DT12H30M5S",
      "P",
      "https://example.com/users/{id}",
      "https://example.com/users/{id",
    ],
    valid: [true, true, true, false],
  },
  {
    name: "integer string formats",
    schema: { type: "string", format: "int32" },
    values: ["0", "-2147483648", "2147483647", "2147483648", "1.2"],
    valid: [true, true, true, true, true],
  },
  {
    name: "numeric integer formats",
    schema: { type: "number", format: "int32" },
    values: [1, 1.2, 2147483647, 2147483648],
    valid: [true, false, true, false],
  },
  {
    name: "format comparison keywords",
    schema: {
      type: "string",
      format: "date",
      formatMinimum: "2025-01-01",
      formatExclusiveMaximum: "2026-01-01",
    },
    values: ["2024-12-31", "2025-01-01", "2025-06-01", "2026-01-01"],
    valid: [false, true, true, false],
  },
  {
    name: "content keywords are non-asserting by default",
    schema: {
      type: "string",
      contentEncoding: "base64",
      contentMediaType: "application/json",
      contentSchema: { type: "object", required: ["ok"] },
    },
    values: ["not base64", "{}", '{"ok":true}'],
    valid: [true, true, true],
  },
];

describe("JSON Schema 2020-12 conformance", () => {
  test("records keyword support policy", () => {
    expect(schemaKeywordDisposition("$dynamicRef")).toBe("implemented");
    expect(schemaKeywordDisposition("unevaluatedItems")).toBe("implemented");
    expect(schemaKeywordDisposition("contentSchema")).toBe("annotation");
    expect(schemaKeywordDisposition("customAssertion")).toBe("unsupported");
  });

  for (const parityCase of parityCases) {
    test(parityCase.name, () => {
      const zodValidator = openApiSchemaToZod(parityCase.schema);

      for (const [index, value] of parityCase.values.entries()) {
        expect(
          zodValidator.safeParse(value).success,
          `${parityCase.name}: ${JSON.stringify(value)}`,
        ).toBe(parityCase.valid[index]);
      }
    });
  }

  for (const filename of formatFixtureFiles.filter(
    (name) => name.startsWith("2020-12-") && name !== "2020-12-format-annotation.json",
  )) {
    test(`JSON Schema Test Suite format vectors: ${filename}`, () => {
      const mismatches: string[] = [];
      for (const group of readFormatFixture(filename)) {
        const zodValidator = openApiSchemaToZod(group.schema);
        for (const fixture of group.tests) {
          const actual = zodValidator.safeParse(fixture.data).success;
          const expected =
            typeof group.schema.format === "string" &&
            formatsAssertedBySimulator.has(group.schema.format)
              ? fixture.valid
              : true;
          if (actual !== expected) {
            mismatches.push(fixture.description);
          }
        }
      }
      expect(mismatches, `${filename} known JSON Schema format gaps`).toEqual(
        knownSpecificationFormatGaps[filename] ?? [],
      );
    });
  }

  test("JSON Schema format annotations remain non-asserting when checks are disabled", () => {
    const allFormatsDisabled = Object.fromEntries(
      [
        "date",
        "date-time",
        "duration",
        "email",
        "hostname",
        "idn-email",
        "idn-hostname",
        "ipv4",
        "ipv6",
        "iri",
        "iri-reference",
        "json-pointer",
        "regex",
        "relative-json-pointer",
        "time",
        "uri",
        "uri-reference",
        "uri-template",
        "uuid",
      ].map((format) => [format, false as const]),
    );
    for (const group of readFormatFixture("2020-12-format-annotation.json")) {
      const zodValidator = openApiSchemaToZod(group.schema, {
        formatValidators: allFormatsDisabled,
      });
      for (const fixture of group.tests) {
        expect(
          zodValidator.safeParse(fixture.data).success,
          `${group.description}: ${fixture.description}`,
        ).toBe(fixture.valid);
      }
    }
  });

  test("compares date-time bounds beyond millisecond precision", () => {
    const schema = openApiSchemaToZod({
      type: "string",
      format: "date-time",
      formatExclusiveMinimum: "2025-01-01T00:00:00.1234Z",
    });
    expect(schema.safeParse("2025-01-01T01:00:00.12340+01:00").success).toBe(false);
    expect(schema.safeParse("2025-01-01T00:00:00.12341Z").success).toBe(true);
  });

  test("tracks conditional and nested unevaluated coverage without rechecking allOf", () => {
    let checks = 0;
    const validator = openApiSchemaToZod(
      {
        if: { properties: { kind: { const: "item" } } },
        allOf: [{ properties: { name: { type: "string", format: "custom" } } }],
        unevaluatedProperties: false,
      },
      {
        formatValidators: {
          custom: () => {
            checks++;
            return true;
          },
        },
      },
    );
    expect(validator.safeParse({ kind: "item", name: "ok" }).success).toBe(true);
    expect(checks).toBe(1);
    expect(validator.safeParse({ kind: "item", constructor: "extra" }).success).toBe(false);
    expect(
      openApiSchemaToZod({
        allOf: [{ unevaluatedProperties: true }],
        unevaluatedProperties: false,
      }).safeParse({ key: 1 }).success,
    ).toBe(true);
    expect(
      openApiSchemaToZod({
        allOf: [{ unevaluatedItems: { type: "string" } }],
        unevaluatedItems: false,
      }).safeParse(["item"]).success,
    ).toBe(true);
  });

  test("compares leap seconds and hour-only offsets against format bounds", () => {
    const dateTime = openApiSchemaToZod({
      type: "string",
      format: "date-time",
      formatExclusiveMinimum: "2016-12-31T23:59:59.999999999Z",
      formatExclusiveMaximum: "2017-01-01T00:00:00Z",
    });
    expect(dateTime.safeParse("2017-01-01T00:59:60.5+01:00").success).toBe(true);
    expect(dateTime.safeParse("2017-01-01T00:00:00Z").success).toBe(false);
    const leap = openApiSchemaToZod({ type: "string", format: "date-time" });
    expect(leap.safeParse("2016-12-30T23:59:60Z").success).toBe(false);
    const iso = openApiSchemaToZod({
      type: "string",
      format: "iso-date-time",
      formatMinimum: "2025-01-01T00:00:00Z",
    });
    expect(iso.safeParse("2025-01-01T01:00:00+01").success).toBe(true);
    expect(iso.safeParse("2025-01-01T00:59:59+01").success).toBe(false);
  });

  test("reuses successful branch coverage throughout nested schemas", () => {
    let checks = 0;
    let schema: unknown = { properties: { x: { type: "string", format: "counted" } } };
    for (let depth = 0; depth < 12; depth++) {
      schema = { anyOf: [schema], unevaluatedProperties: false };
    }
    const validator = openApiSchemaToZod(schema, {
      formatValidators: {
        counted: () => {
          checks++;
          return true;
        },
      },
    });
    expect(validator.safeParse({ x: "ok" }).success).toBe(true);
    expect(checks).toBe(1);
    expect(validator.safeParse({ x: "ok", extra: true }).success).toBe(false);
    expect(checks).toBe(2);
  });

  test("prevents annotations from failed branches and nested properties from leaking", () => {
    const validator = openApiSchemaToZod({
      anyOf: [
        { properties: { inner: { properties: { a: true } } } },
        { properties: { a: true }, unevaluatedProperties: false },
      ],
      unevaluatedProperties: false,
    });
    expect(validator.safeParse({ inner: { a: true } }).success).toBe(true);
    expect(validator.safeParse({ inner: { a: true }, a: true }).success).toBe(false);
  });

  test("indexes schema resources without registering data stored in examples and defaults", () => {
    const base = "https://example.com/root";
    const entry = {
      $id: "actual",
      $anchor: "record",
      type: "integer",
      examples: [{ $id: "actual", $anchor: "record", type: "string" }],
      default: { $id: base, $anchor: "data" },
    };
    const document = {
      openapi: "3.2.0",
      $self: base,
      components: {
        schemas: { example: entry },
        examples: { ignored: { dataValue: { $id: "actual", type: "boolean" } } },
      },
      "x-example": { schema: { $id: "actual", type: "null" } },
    };
    const resolve = createOpenApiRefResolver(document);
    expect(resolve("actual#record")).toBe(entry);
    expect(resolve("#/components/schemas/example")).toBe(entry);
    expect(resolve("#data")).toBeUndefined();
    expect(resolve("#/constructor")).toBeUndefined();
  });

  test("uses the indexed resource base for absolute and pointer references", () => {
    const document = {
      openapi: "3.2.0",
      $self: "https://example.test/api",
      components: {
        schemas: {
          Root: {
            $id: "nested/root",
            $defs: {
              Field: { $id: "child/field", $ref: "peer" },
              Peer: { $id: "child/peer", type: "integer", readOnly: true },
            },
          },
        },
      },
    };
    const resolveRef = createOpenApiRefResolver(document);
    for (const ref of ["nested/child/field", "#/components/schemas/Root/$defs/Field"]) {
      expect(openApiSchemaToZod({ $ref: ref }, { resolveRef }).safeParse(4).success).toBe(true);
      const validator = openApiSchemaToZod(
        {
          type: "object",
          properties: { field: { $ref: ref } },
          required: ["field"],
        },
        { resolveRef, mode: "request", readOnlyInRequests: "reject" },
      );
      expect(validator.safeParse({}).success).toBe(true);
      expect(validator.safeParse({ field: 4 }).success).toBe(false);
    }
  });

  test("keeps the resource scope for nested references, patterns and additional properties", () => {
    const schema = {
      $id: "https://example.com/root",
      $defs: {
        nested: {
          $id: "nested",
          $defs: { local: { $anchor: "base", properties: { id: { type: "integer" } } } },
          $dynamicRef: "#base",
        },
        record: {
          $id: "record",
          $defs: { number: { $anchor: "number", type: "integer" } },
          type: "object",
          patternProperties: { "^x": { $ref: "#number" } },
          additionalProperties: { $ref: "#number" },
        },
      },
      allOf: [{ $ref: "nested" }],
      unevaluatedProperties: false,
    };
    const resolveRef = createOpenApiRefResolver(schema);
    const validator = openApiSchemaToZod(schema, { resolveRef });
    expect(validator.safeParse({ id: 2 }).success).toBe(true);
    expect(validator.safeParse({ id: 2, extra: 1 }).success).toBe(false);
    const record = openApiSchemaToZod({ $id: schema.$id, $ref: "record" }, { resolveRef });
    expect(record.safeParse({ x: 1, other: 2 }).success).toBe(true);
    expect(record.safeParse({ x: "bad", other: "bad" })).toMatchObject({
      success: false,
      error: { issues: [{ path: ["x"] }, { path: ["other"] }] },
    });
  });

  test("recursive local references", () => {
    const schema = {
      $defs: {
        node: {
          type: "object",
          required: ["value"],
          properties: {
            value: { type: "integer" },
            children: { type: "array", items: { $ref: "#/$defs/node" } },
          },
        },
      },
      $ref: "#/$defs/node",
    };
    const zodValidator = openApiSchemaToZod(schema, {
      resolveRef: createOpenApiRefResolver(schema),
    });

    for (const [value, valid] of [
      [{ value: 1, children: [{ value: 2 }] }, true],
      [{ children: [{ value: "not an integer" }] }, false],
    ] as const) {
      expect(zodValidator.safeParse(value).success).toBe(valid);
    }
  });

  test("dynamic references resolve against an outer dynamic anchor", () => {
    const schema = {
      $id: "https://example.com/root",
      $defs: {
        tree: {
          $id: "https://example.com/tree",
          $dynamicAnchor: "node",
          type: "object",
          required: ["value"],
          properties: {
            value: { type: "integer" },
            children: {
              type: "array",
              items: { $dynamicRef: "#node" },
            },
          },
        },
        strictTree: {
          $id: "https://example.com/strict-tree",
          $dynamicAnchor: "node",
          $ref: "https://example.com/tree",
          unevaluatedProperties: false,
        },
      },
      $ref: "https://example.com/strict-tree",
    };
    const zodValidator = openApiSchemaToZod(schema, {
      resolveRef: createOpenApiRefResolver(schema),
    });

    for (const [value, valid] of [
      [{ value: 1, children: [{ value: 2 }] }, true],
      [{ value: 1, extra: true }, false],
      [{ value: 1, children: [{ value: 2, extra: true }] }, false],
      [{ value: 1, children: [{ value: "not an integer" }] }, false],
    ] as const) {
      expect(zodValidator.safeParse(value).success).toBe(valid);
    }
  });

  test("pointer-form dynamic references remain bound to their pointer target", () => {
    const schema = {
      $id: "https://example.com/root",
      $dynamicAnchor: "node",
      type: "object",
      properties: {
        x: { $dynamicRef: "https://example.com/target#/$defs/leaf" },
      },
      $defs: {
        target: {
          $id: "https://example.com/target",
          $defs: {
            leaf: { $dynamicAnchor: "node", type: "integer" },
          },
        },
      },
    };
    const zodValidator = openApiSchemaToZod(schema, {
      resolveRef: createOpenApiRefResolver(schema),
    });

    expect(zodValidator.safeParse({ x: 1 }).success).toBe(true);
    expect(zodValidator.safeParse({ x: { x: 1 } }).success).toBe(false);
  });
});
