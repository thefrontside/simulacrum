import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { z } from "zod";
import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildRequestValidators,
  generateOpenApiTypes,
  createMockResponseGenerator,
  createOperationValidators,
  openApiSchemaToZod,
  parseOpenApiSpec,
  responseStatusCodes,
} from "../src/openapi/index.ts";
import type {
  Document,
  OpenApiHandlersFor,
  ParsedRequestData,
  SimulationHandlers,
} from "../src/index.ts";
import { createFoundationSimulationServer } from "../src/index.ts";
import type { OpenApiSchemaType, OpenApiResponseFor } from "../src/openapi/index.ts";
import { createMockFaker } from "../src/openapi/mock-sampler.ts";
import type { Operation } from "../src/openapi/parser.ts";
import { createOpenApiSchemaConverter } from "../src/openapi/schema/convert.ts";
import type { ResolveJsonPointer } from "../src/openapi/static-types.ts";

type RouteInventory = { routes: { path: string; detailUrl: string }[] };
const mockFaker = createMockFaker();

const typedOpenApiDocument = {
  openapi: "3.1.0",
  components: {
    schemas: {
      Pet: {
        type: "object",
        required: ["id", "tags"],
        properties: {
          id: { type: "integer" },
          tags: { type: "array", items: { type: "string" } },
        },
      },
      PetInput: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string" } },
      },
    },
    parameters: {
      PetId: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "integer" },
      },
    },
    requestBodies: {
      PetInput: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/PetInput" } } },
      },
    },
    responses: {
      Pet: {
        description: "A pet",
        content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } },
      },
    },
  },
  paths: {
    "/pets/{id}": {
      get: {
        operationId: "get-pet",
        parameters: [{ $ref: "#/components/parameters/PetId" }],
        requestBody: { $ref: "#/components/requestBodies/PetInput" },
        responses: { 200: { $ref: "#/components/responses/Pet" } },
      },
    },
  },
} as const;

const typedHandlers: OpenApiHandlersFor<typeof typedOpenApiDocument> = {
  "get-pet": (parsed) => ({
    status: 200,
    json: {
      id: parsed.params.id,
      tags: [parsed.body.name],
    },
  }),
};

const invalidTypedHandlers: OpenApiHandlersFor<typeof typedOpenApiDocument> = {
  // @ts-expect-error The response schema requires a numeric id.
  "get-pet": () => ({
    status: 200,
    json: {
      id: "not-a-number",
      tags: [],
    },
  }),
};

void typedHandlers;
void invalidTypedHandlers;

const compatibleHandlers: SimulationHandlers = typedHandlers;
void compatibleHandlers;

const inheritedOptionalDocument = {
  paths: {
    "/orgs/{org}/items": {
      parameters: [
        {
          name: "org",
          in: "path",
          required: true,
          schema: { type: "integer" },
        },
      ],
      post: {
        operationId: "create-item",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "X-Enabled", in: "header", required: true, schema: { type: "boolean" } },
          { name: "theme", in: "cookie", schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: { name: { type: "string" } },
              },
            },
          },
        },
        responses: { 200: { description: "ok" } },
      },
    },
  },
} as const;

const inheritedOptionalHandlers: OpenApiHandlersFor<typeof inheritedOptionalDocument> = {
  "create-item": (parsed) => {
    const org: number = parsed.params.org;
    expectTypeOf(parsed.query.limit).toEqualTypeOf<number | undefined>();
    expectTypeOf(parsed.headers["x-enabled"]).toEqualTypeOf<boolean>();
    expectTypeOf(parsed.cookies.theme).toEqualTypeOf<string | undefined>();
    const body: { name: string } | undefined = parsed.body;
    // @ts-expect-error Optional request bodies may be absent.
    const requiredName: string = parsed.body.name;
    void org;
    void body;
    void requiredName;
  },
};
void inheritedOptionalHandlers;

describe("OpenAPI request and schema support", () => {
  test("generates schema-constrained Faker mock responses while preserving examples", () => {
    const schema = {
      type: "object",
      required: ["name", "email", "age", "role", "tags", "code"],
      properties: {
        name: { type: "string", minLength: 3 },
        email: { type: "string", format: "email" },
        age: { type: "integer", minimum: 18, maximum: 99 },
        role: { type: "string", enum: ["admin", "member"] },
        tags: { type: "array", minItems: 2, maxItems: 2, items: { type: "string" } },
        code: { type: "string", pattern: "^/tags/[A-Z\\d]{3}-\\d{4}$" },
      },
    };
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        "200": {
          description: "Generated response",
          content: { "application/json": { schema } },
        },
      },
    };
    const document = { openapi: "3.1.0", info: { title: "test", version: "1" }, paths: {} } as any;
    const { mock } = createMockResponseGenerator(mockFaker, operation, document)(200);
    const generated = mock as any;

    expect(openApiSchemaToZod(schema).safeParse(generated).success).toBe(true);
    expect(generated).toMatchObject({
      name: expect.any(String),
      email: expect.stringMatching(/@/),
      role: expect.stringMatching(/^(admin|member)$/),
      tags: expect.arrayContaining([expect.any(String)]),
      code: expect.stringMatching(/^\/tags\/[A-Z\d]{3}-\d{4}$/),
    });
    expect(generated.age).toBeGreaterThanOrEqual(18);
    expect(generated.age).toBeLessThanOrEqual(99);
    expect(generated.tags).toHaveLength(2);

    const example = { ...generated, name: "Documented Example" };
    const exampleOperation = {
      ...operation,
      responses: {
        "200": {
          description: "Example response",
          content: {
            "application/json": {
              schema: {
                ...schema,
                example,
                properties: {
                  ...schema.properties,
                  name: { ...schema.properties.name, example: example.name },
                },
              },
              example,
            },
          },
        },
      },
    };
    const withoutPreference = createMockResponseGenerator(mockFaker, exampleOperation, document)()
      .mock;
    expect(withoutPreference).not.toHaveProperty("name", example.name);
    expect(openApiSchemaToZod(schema).safeParse(withoutPreference).success).toBe(true);
    const withExample = createMockResponseGenerator(mockFaker, exampleOperation, document, {
      responseForUnhandledRoutes: "examples",
    })(200);
    expect(withExample.mock).toBe(example);
  });

  test("uses documented responses when generation fails and rejects invalid examples", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "Mock fallback", version: "1" },
      paths: {},
    };
    const fixture = vi.fn((value: string) => value === "Fallback fixture");
    const formatValidators = { fixture };
    const operation: Operation = {
      operationId: "mockFallback",
      method: "get",
      path: "/fallback",
      parameters: [],
      responses: {
        200: {
          description: "Fallback",
          content: {
            "application/json": {
              example: "Invalid fixture",
              schema: { type: "string", format: "fixture", example: "Fallback fixture" },
            },
          },
        },
      },
    };
    const response = createMockResponseGenerator(mockFaker, operation, document, {
      formatValidators,
    })(200);
    expect(response.mock).toBe("Fallback fixture");
    expect(fixture.mock.calls[0]).not.toEqual(["Fallback fixture"]);
    expect(fixture).toHaveBeenLastCalledWith("Fallback fixture");
  });

  test("honors generated array minimums and reports impossible mock schemas", () => {
    const document = { openapi: "3.1.0", info: { title: "test", version: "1" }, paths: {} } as any;
    const operation = (schema: unknown): Operation => ({
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        "200": {
          description: "Generated",
          content: { "application/json": { schema } },
        },
      },
    });

    const generated = createMockResponseGenerator(
      mockFaker,
      operation({ type: "array", minItems: 13, items: { type: "string" } }),
      document,
    )();
    expect(generated.mock).toHaveLength(13);
    expect(
      openApiSchemaToZod({ type: "array", minItems: 13, items: { type: "string" } }).safeParse(
        generated.mock,
      ).success,
    ).toBe(true);

    const sample = (schema: unknown) =>
      createMockResponseGenerator(mockFaker, operation(schema), document)().mock;
    expect(sample({ type: "array", minItems: 3 })).toHaveLength(3);
    expect(sample({ type: "array", contains: { const: "tag" }, minContains: 2 })).toEqual([
      "tag",
      "tag",
    ]);
    expect(
      sample({ type: "array", prefixItems: [{ const: 1 }, { const: 2 }], maxItems: 1 }),
    ).toEqual([1]);
    expect(sample({ type: "integer", exclusiveMinimum: -2.5, exclusiveMaximum: -1.5 })).toEqual(-2);
    expect(sample({ type: "integer", maximum: -5 })).toBeLessThanOrEqual(-5);
    expect(
      sample({
        type: "object",
        required: ["count", "secret"],
        properties: { secret: { type: "string", writeOnly: true } },
        minProperties: 3,
        additionalProperties: { const: 7 },
      }),
    ).toEqual({ count: 7, property1: 7, property2: 7 });
    expect(
      sample({
        type: "object",
        required: ["count"],
        allOf: [
          { properties: { count: { type: "integer", minimum: 500 } } },
          { properties: { count: { maximum: 500 } } },
        ],
      }),
    ).toEqual({ count: 500 });

    expect(() => createMockResponseGenerator(mockFaker, operation(false), document)()).toThrow(
      /Unable to generate a valid mock/,
    );
    expect(() =>
      createMockResponseGenerator(
        mockFaker,
        operation({ type: "array", minItems: 13, maxItems: 12, items: { type: "string" } }),
        document,
      )(),
    ).toThrow(/Unable to generate a valid mock|Cannot generate an array/);
  });

  test("generates narrow numeric ranges, bounded contains and patterned required keys", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "Constrained mocks", version: "1" },
      paths: {},
      components: {
        schemas: {
          Secret: { $id: "https://example.com/private/secret", writeOnly: true },
        },
      },
    } as const;
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        200: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["tiny", "values", "empty", "x-count", "secret"],
                properties: {
                  tiny: {
                    type: "number",
                    exclusiveMinimum: 0,
                    exclusiveMaximum: 2 * Number.MIN_VALUE,
                  },
                  values: {
                    type: "array",
                    minItems: 2,
                    items: { enum: [1, 2] },
                    contains: { const: 1 },
                    minContains: 0,
                    maxContains: 0,
                  },
                  empty: { type: "array", contains: true, minContains: 0, maxContains: 0 },
                  secret: { $id: "https://example.com/private/value", allOf: [{ $ref: "secret" }] },
                },
                patternProperties: { "^x-count$": { const: 3 } },
                additionalProperties: false,
              },
            },
          },
        },
      },
    };
    expect(createMockResponseGenerator(createMockFaker(), operation, document)().mock).toEqual({
      tiny: Number.MIN_VALUE,
      values: [2, 2],
      empty: [],
      "x-count": 3,
    });
  });

  test("mocks schema-less text and generates dates and closed patterned objects", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "Mocks", version: "1" },
      paths: {},
    } as const;
    const sample = (mediaType: string, schema?: unknown) =>
      createMockResponseGenerator(
        mockFaker,
        {
          operationId: undefined,
          method: "get",
          path: "/",
          parameters: [],
          responses: { 200: { content: { [mediaType]: schema === undefined ? {} : { schema } } } },
        },
        document,
      )();
    expect(sample("text/plain")).toMatchObject({ contentType: "text/plain", mock: "" });
    expect(
      sample("application/json", {
        type: "string",
        format: "date",
        formatExclusiveMinimum: "2000-01-01",
        formatExclusiveMaximum: "2000-01-03",
      }).mock,
    ).toBe("2000-01-02");
    const patterned = sample("application/json", {
      type: "object",
      minProperties: 2,
      additionalProperties: false,
      patternProperties: { "^item[0-9]+$": { const: true } },
    }).mock as Record<string, unknown>;
    expect(Object.entries(patterned)).toEqual([
      [expect.stringMatching(/^item[0-9]+$/), true],
      [expect.stringMatching(/^item[0-9]+$/), true],
    ]);
  });

  test("binds path names to Faker inputs and saves a mock for each capture tuple", async () => {
    const document: Document = {
      openapi: "3.1.0",
      info: { title: "Stable generated mocks", version: "1" },
      paths: {
        "/people/{firstName}/{last-name}": {
          get: {
            parameters: [
              { in: "path", name: "firstName", required: true, schema: { type: "string" } },
              { in: "path", name: "last-name", required: true, schema: { type: "string" } },
            ],
            responses: {
              200: {
                description: "Generated item",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["token", "createdAt", "fullName", "email"],
                      properties: {
                        token: { type: "string", format: "uuid" },
                        createdAt: { type: "string", format: "date-time" },
                        fullName: { type: "string" },
                        email: { type: "string", format: "email" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const server = await createFoundationSimulationServer({
      openapi: [{ document, handlers: () => ({}) }],
    })().listen(0);
    const get = async (pathname: string) => {
      const response = await fetch(`http://localhost:${server.port}${pathname}`);
      expect(response.status).toBe(200);
      return response.json() as Promise<{ token: string }>;
    };
    try {
      const [joann, concurrent] = await Promise.all([
        get("/people/Joann/Osinski"),
        get("/people/Joann/Osinski"),
      ]);
      expect(concurrent).toEqual(joann);
      expect(joann).toMatchObject({
        fullName: expect.stringMatching(/Joann Osinski/),
        email: expect.stringMatching(/Joann/i),
      });
      const other = await get("/people/Taylor/Osinski");
      expect(other).toMatchObject({
        fullName: expect.stringMatching(/Taylor Osinski/),
        email: expect.stringMatching(/Taylor/i),
      });
      expect(other.token).not.toBe(joann.token);
      expect(await get("/people/Joann/Osinski/")).toEqual(joann);
      expect(await get("/people/Taylor/Osinski")).toEqual(other);
    } finally {
      await server.ensureClose();
    }
  });

  test("generates names and descriptions with pattern and length constraints", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "test", version: "1" },
      paths: {},
    } as const;
    const patterns = {
      stackKey: /^(?!.*--)[a-z](?:[a-z0-9-]*[a-z0-9])?$/,
      groupName: /^(?:app|ggit-|psql|.)[a-z]*$|^.*-owner$/,
      kafkaNamespace: /^[a-zA-Z0-9. \s-]+$/,
      serviceAccount: /^svc-.+@c3\.zone$/,
    };
    const properties = {
      ...Object.fromEntries(
        Object.entries(patterns).map(([name, pattern]) => [
          name,
          { type: "string", pattern: pattern.source },
        ]),
      ),
      description: { type: "string", minLength: 10, example: "short", default: "short" },
    };
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        200: {
          description: "Generated values",
          content: {
            "application/json": {
              schema: { type: "object", properties, required: Object.keys(properties) },
            },
          },
        },
      },
    };

    const { mock } = createMockResponseGenerator(mockFaker, operation, document)();
    expect(mock).toMatchObject({
      stackKey: expect.stringMatching(patterns.stackKey),
      groupName: expect.stringMatching(patterns.groupName),
      kafkaNamespace: expect.stringMatching(patterns.kafkaNamespace),
      serviceAccount: expect.stringMatching(patterns.serviceAccount),
      description: expect.stringMatching(/^.{10,}$/),
    });
  });

  test("skips invalid media-type and referenced schema examples", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "test", version: "1" },
      paths: {},
      components: {
        schemas: {
          Group: {
            type: "string",
            pattern: "^group-",
            examples: ["broken", "group-documented"],
          },
        },
      },
    } as const;
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        200: {
          description: "Generated values",
          content: {
            "application/json": {
              example: "also broken",
              schema: { $ref: "#/components/schemas/Group" },
            },
          },
        },
      },
    };

    expect(
      createMockResponseGenerator(mockFaker, operation, document, {
        responseForUnhandledRoutes: "examples",
      })(200).mock,
    ).toBe("group-documented");
  });

  test("finds valid union choices and generates nullable UUIDs that also match a pattern", () => {
    const overlappingValues = Array.from({ length: 100 }, (_, index) => `shared-${index}`);
    const document = {
      openapi: "3.1.0",
      info: { title: "Mock choices", version: "1" },
      paths: {},
    } as const;
    const schema = {
      type: "object",
      required: ["status", "apply_run_id", "legacy_run_id", "kind"],
      properties: {
        status: { oneOf: [{ enum: [...overlappingValues, "ready"] }, { enum: overlappingValues }] },
        apply_run_id: { type: ["string", "null"], format: "uuid", pattern: "^[0-9a-f-]+$" },
        legacy_run_id: { type: "string", nullable: true, format: "uuid", pattern: "^pending$" },
        kind: { type: "string", anyOf: [{ type: "integer" }, { const: "planned" }] },
      },
    };
    const operation: Operation = {
      operationId: "apply",
      method: "get",
      path: "/apply",
      parameters: [],
      responses: {
        200: { description: "Generated values", content: { "application/json": { schema } } },
      },
    };

    const { mock } = createMockResponseGenerator(mockFaker, operation, document)();
    expect(mock).toMatchObject({
      status: "ready",
      apply_run_id: expect.stringMatching(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/),
      legacy_run_id: null,
      kind: "planned",
    });
    expect(openApiSchemaToZod(schema).safeParse(mock).success).toBe(true);
  });

  test("caches mock validation on first use and reports invalid responses", async () => {
    const validateGroup = vi.fn((value: string) => value === "group-example");
    const document: Document = {
      openapi: "3.1.0",
      info: { title: "Mock examples", version: "1" },
      paths: {
        "/groups/{id}": {
          get: {
            operationId: "listGroups",
            parameters: [{ in: "path", name: "id", required: true, schema: { type: "string" } }],
            responses: {
              200: {
                description: "Group",
                content: {
                  "application/json": {
                    examples: { bad: { value: "bad" } },
                    schema: {
                      type: "string",
                      format: "group",
                      examples: ["bad-schema-example", "group-example"],
                    },
                  },
                },
              },
            },
          },
        },
        "/broken": {
          get: {
            operationId: "getBrokenGroup",
            responses: {
              200: {
                description: "Broken group",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["group"],
                      properties: { group: { type: "string", pattern: "^short$", minLength: 10 } },
                      example: { group: "bad" },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const server = await createFoundationSimulationServer({
      openapi: [
        {
          document,
          handlers: () => ({}),
          additionalOptions: {
            responseForUnhandledRoutes: "examples",
            formatValidators: { group: validateGroup },
          },
        },
      ],
    })().listen(0);
    const get = (path: string) => fetch(`http://localhost:${server.port}${path}`);

    try {
      expect(validateGroup).not.toHaveBeenCalled();
      expect(await (await get("/groups/one")).json()).toBe("group-example");
      expect(await (await get("/groups/two")).json()).toBe("group-example");
      expect(validateGroup.mock.calls).toEqual([
        ["bad"],
        ["bad-schema-example"],
        ["group-example"],
      ]);

      const broken = await get("/broken");
      expect(broken.status).toBe(500);
      const error = await broken.json();
      expect(error).toMatchObject({
        error: expect.stringMatching(/GET \/broken \(getBrokenGroup\) response 200:.*group:/),
      });
      expect(await (await get("/broken")).json()).toEqual(error);
    } finally {
      await server.ensureClose();
    }
  });

  test("generates mocks from references and composed schemas", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "test", version: "1" },
      paths: {},
      components: {
        schemas: {
          Identity: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "integer", minimum: 10 } },
          },
        },
      },
    } as any;
    const schema = {
      allOf: [
        { $ref: "#/components/schemas/Identity" },
        {
          type: "object",
          required: ["email", "kind"],
          properties: {
            email: { type: "string", format: "email" },
            kind: { oneOf: [{ const: "person" }, { const: "organization" }] },
          },
        },
      ],
    };
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        "200": {
          description: "Composed response",
          content: { "application/json": { schema } },
        },
      },
    };

    const { mock } = createMockResponseGenerator(mockFaker, operation, document)(200);
    expect(
      openApiSchemaToZod(schema, {
        resolveRef: (ref) => {
          if (ref === "#/components/schemas/Identity") return document.components.schemas.Identity;
        },
      }).safeParse(mock).success,
    ).toBe(true);
    expect(mock).toMatchObject({
      id: expect.any(Number),
      email: expect.stringMatching(/@/),
      kind: expect.stringMatching(/^(person|organization)$/),
    });
    expect((mock as any).id).toBeGreaterThanOrEqual(10);
  });

  test("resolves schema siblings relative to their referring document", () => {
    const document = {
      openapi: "3.1.0",
      $id: "https://example.test/api/openapi.json",
      info: { title: "test", version: "1" },
      paths: {},
      components: {
        schemas: {
          Base: {
            $id: "https://example.test/shared/base.json",
            type: "object",
          },
          Item: {
            $id: "https://example.test/api/types/item.json",
            const: "from-referring-document",
          },
        },
      },
    } as any;
    const schema = {
      $ref: "https://example.test/shared/base.json",
      type: "object",
      required: ["item", "nested"],
      properties: {
        item: { $ref: "./types/item.json" },
        nested: {
          $id: "./schemas/nested.json",
          type: "object",
          required: ["item"],
          properties: { item: { $ref: "../types/item.json" } },
        },
      },
    };
    const operation: Operation = {
      operationId: undefined,
      method: "get",
      path: "/",
      baseUri: "https://example.test/api/openapi.json",
      parameters: [],
      responses: {
        "200": {
          description: "Sibling reference",
          content: { "application/json": { schema } },
        },
      },
    };

    const { mock } = createMockResponseGenerator(mockFaker, operation, document)(200);
    expect(mock).toEqual({
      item: "from-referring-document",
      nested: { item: "from-referring-document" },
    });
  });

  test("only warns about missing responses for OpenAPI 3.0 operations", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const paths = { "/items": { get: { operationId: "list" } } };
      parseOpenApiSpec({ openapi: "3.1.0", paths });
      expect(warning).not.toHaveBeenCalled();
      parseOpenApiSpec({ openapi: "3.0.3", paths });
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("GET /items is missing responses"),
      );
    } finally {
      warning.mockRestore();
    }
  });

  test("parses OAS 3.1 documents and coerces parameter values", () => {
    const document = {
      openapi: "3.1.0",
      info: { title: "3.1 API", version: "1.0.0" },
      jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
      paths: {
        "/items/{id}": {
          get: {
            operationId: "getItem",
            parameters: [
              { name: "id", in: "path", required: true, schema: { type: "integer" } },
              { name: "active", in: "query", schema: { type: "boolean" } },
              { name: "X-Mode", in: "header", required: true, schema: { type: "string" } },
              { name: "session", in: "cookie", schema: { type: "string" } },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };

    const parsed = parseOpenApiSpec(document);
    const operation = parsed.routes.get("get:/items/:id")?.operation;
    expect(operation?.operationId).toBe("getItem");

    const validators = buildRequestValidators(operation as Operation);
    const result = validators?.safeParse({
      params: { id: "42" },
      query: { active: "false" },
      headers: { "x-mode": "simulation" },
      cookies: { session: "abc" },
      body: undefined,
      contentType: undefined,
    });

    expect(result?.success).toBe(true);
    if (result?.success) {
      expect(result.data.params.id).toBe(42);
      expect(result.data.query.active).toBe(false);
      expect(result.data.headers["x-mode"]).toBe("simulation");
      expect(result.data.cookies.session).toBe("abc");
    }
  });

  test("preserves coerced values through composition and checks constraints on the parsed value", () => {
    const parse = (schema: unknown, input: unknown) =>
      openApiSchemaToZod(schema, {
        coerce: true,
        resolveRef: () => ({ type: "integer" }),
      }).safeParse(input);
    for (const schema of [
      { anyOf: [{ type: "integer" }, { type: "boolean" }] },
      { oneOf: [{ type: "integer" }, { type: "boolean" }] },
      { allOf: [{ type: "integer" }, { minimum: 2 }] },
      { $ref: "#/components/schemas/Number", minimum: 2 },
      { type: "integer", const: 2 },
    ])
      expect(parse(schema, "2")).toEqual({ success: true, data: 2 });
    expect(parse({ anyOf: [{ type: "integer" }, { type: "boolean" }] }, "1")).toEqual({
      success: true,
      data: 1,
    });
    expect(parse({ oneOf: [{ type: "integer" }, { type: "boolean" }] }, "1").success).toBe(false);
    expect(parse({ $ref: "#/components/schemas/Number", minimum: 2 }, "1").success).toBe(false);
    expect(parse({ type: "integer", default: "bad" }, undefined).success).toBe(false);
    expect(parse({ anyOf: [{ type: "integer" }], minimum: 2 }, "1").success).toBe(false);
    expect(parse({ oneOf: [{ type: "integer" }, { type: "boolean" }] }, "oops")).toMatchObject({
      success: false,
      error: {
        issues: [{ code: "invalid_union", errors: [[expect.anything()], [expect.anything()]] }],
      },
    });
  });

  test("requires a common decoded value for composed constraints", () => {
    const integer = { type: "integer" };
    const string = { type: "string" };
    for (const allOf of [
      [integer, string],
      [string, integer],
    ]) {
      expect(openApiSchemaToZod({ allOf }, { coerce: true }).safeParse("1").success).toBe(false);
    }
    const literal = openApiSchemaToZod(
      {
        allOf: [{ properties: { count: integer } }, { const: { count: 3 } }],
      },
      { coerce: true },
    );
    expect(literal.safeParse({ count: "3" })).toEqual({ success: true, data: { count: 3 } });
    const validator = openApiSchemaToZod(
      {
        allOf: [{ properties: { flag: integer } }],
        if: { properties: { flag: { type: "string", pattern: "^01$" } } },
        ["th" + "en"]: { properties: { count: integer } },
        dependentSchemas: { count: { properties: { quantity: integer } } },
        unevaluatedProperties: integer,
      },
      { coerce: true },
    );
    expect(validator.safeParse({ flag: "01", count: "3", quantity: "9", other: "7" })).toEqual({
      success: true,
      data: { flag: 1, count: 3, quantity: 9, other: 7 },
    });
    const closed = openApiSchemaToZod(
      {
        allOf: [{ properties: { flag: integer } }],
        if: { properties: { flag: { type: "string", pattern: "^01$" } } },
        ["th" + "en"]: { properties: { name: string } },
        unevaluatedProperties: false,
      },
      { coerce: true },
    );
    expect(closed.safeParse({ flag: "01", name: "ok" })).toEqual({
      success: true,
      data: { flag: 1, name: "ok" },
    });
  });

  test("decodes patterned and additional form properties while checking each pattern", () => {
    const validator = openApiSchemaToZod(
      {
        type: "object",
        patternProperties: { "^x": { type: "integer" }, "^x-count$": { minimum: 2 } },
        additionalProperties: { type: "boolean" },
      },
      { coerce: true },
    );
    expect(validator.safeParse({ "x-count": "3", enabled: "true" })).toEqual({
      success: true,
      data: { "x-count": 3, enabled: true },
    });
    expect(validator.safeParse({ "x-count": "1" })).toMatchObject({
      success: false,
      error: { issues: [{ path: ["x-count"] }] },
    });
  });

  test("rejects rounded int64 wire values and distinguishes overflow from null", () => {
    const validator = openApiSchemaToZod({ type: "integer", format: "int64" }, { coerce: true });
    expect(validator.safeParse("9007199254740992")).toEqual({ success: true, data: 2 ** 53 });
    expect(validator.safeParse("-9223372036854775808")).toEqual({
      success: true,
      data: -(2 ** 63),
    });
    for (const value of ["9007199254740993", "9223372036854775807"]) {
      expect(validator.safeParse(value).success).toBe(false);
    }
    expect(
      openApiSchemaToZod({ enum: [{ a: null }] }).safeParse(JSON.parse('{"a":1e400}')).success,
    ).toBe(false);
    const unique = openApiSchemaToZod({ type: "array", uniqueItems: true });
    expect(unique.safeParse(JSON.parse("[1e400,null]")).success).toBe(true);
    expect(unique.safeParse([null, null]).success).toBe(false);
  });

  test("retries schema compilation when conversion throws", () => {
    const convert = createOpenApiSchemaConverter({});
    const schema = { type: "string", pattern: "[" };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(() => convert(schema)).toThrow(SyntaxError);
    }
  });

  test("keeps wire errors and conditional choices through composition", () => {
    const int64 = { type: "integer", format: "int64" };
    const withEnum = openApiSchemaToZod({ ...int64, enum: [2 ** 53] }, { coerce: true });
    expect(withEnum.safeParse("9007199254740992")).toMatchObject({ success: true, data: 2 ** 53 });
    expect(withEnum.safeParse("9007199254740993").success).toBe(false);
    const conditional = openApiSchemaToZod(
      {
        allOf: [
          { properties: { n: { type: "integer" } } },
          {
            if: { properties: { n: { type: "string", pattern: "^01$" } } },
            ["th" + "en"]: { required: ["x"] },
            else: { required: ["y"] },
          },
        ],
      },
      { coerce: true },
    );
    expect(conditional.safeParse({ n: "01", x: "yes" })).toMatchObject({
      success: true,
      data: { n: 1, x: "yes" },
    });
    expect(conditional.safeParse({ n: "01", y: "no" }).success).toBe(false);
    expect(conditional.safeParse({ n: "02", y: "yes" }).success).toBe(true);
  });

  test("keeps int64 wire failures local to their anyOf alternative", () => {
    const validator = openApiSchemaToZod(
      {
        allOf: [
          {
            anyOf: [
              {
                type: "object",
                required: ["n"],
                properties: { n: { type: "integer", format: "int64" } },
              },
              { type: "object", properties: { x: { minimum: 2 } } },
            ],
          },
          { type: "object", properties: { x: { type: "integer" } } },
        ],
      },
      { coerce: true },
    );

    expect(validator.safeParse({ n: "9007199254740993", x: "3" })).toEqual({
      success: true,
      data: { n: "9007199254740993", x: 3 },
    });
  });

  test("tracks submitted values in deeply nested unchanged properties without recursion", () => {
    const validator = openApiSchemaToZod(
      {
        allOf: [
          { properties: { count: { type: "integer" } } },
          { properties: { name: { type: "string" } } },
        ],
      },
      { coerce: true },
    );
    let ignored: Record<string, unknown> = {};
    for (let depth = 0; depth < 20_000; depth++) ignored = { ignored };

    expect(validator.safeParse({ count: "3", name: "item", ignored }).success).toBe(true);
  });

  test("checks submitted key presence and cardinality before inserting defaults", () => {
    const properties = { count: { type: "integer", default: 1 } };
    const object = { type: "object", properties };
    expect(openApiSchemaToZod({ ...object, required: ["count"] }).safeParse({}).success).toBe(
      false,
    );
    expect(openApiSchemaToZod({ ...object, minProperties: 1 }).safeParse({}).success).toBe(false);
    expect(openApiSchemaToZod({ ...object, maxProperties: 1 }).safeParse({ name: "item" })).toEqual(
      {
        success: true,
        data: { name: "item", count: 1 },
      },
    );
  });

  test("checks object conditions before defaults and applies patterns to declared keys", () => {
    const validator = openApiSchemaToZod(
      {
        type: "object",
        properties: { name: { type: "string" }, active: { type: "boolean", default: true } },
        patternProperties: { "^name$": { minLength: 3 } },
        if: { required: ["active"] },
        ["th" + "en"]: { required: ["name"] },
        dependentRequired: { active: ["name"] },
      },
      { mode: "request" },
    );
    expect(validator.safeParse({})).toEqual({ success: true, data: { active: true } });
    expect(validator.safeParse({ active: true }).success).toBe(false);
    expect(validator.safeParse({ name: "x" })).toMatchObject({
      success: false,
      error: { issues: [{ path: ["name"] }] },
    });
    expect(validator.safeParse({ name: "Ada" }).success).toBe(true);
  });

  test("compares structured literals and enforces bounds alongside nullable types", () => {
    const value = { a: [1, 2], b: true };
    for (const schema of [{ const: value }, { enum: [value] }]) {
      const validator = openApiSchemaToZod(schema);
      expect(validator.safeParse({ b: true, a: [1, 2] }).success).toBe(true);
      expect(validator.safeParse({ b: true, a: [2, 1] }).success).toBe(false);
    }
    expect(
      openApiSchemaToZod({ type: "string", nullable: true, enum: ["yes"] }).safeParse(null).success,
    ).toBe(false);
    const bounded = openApiSchemaToZod({
      type: "number",
      minimum: 3,
      exclusiveMinimum: 1,
      maximum: 5,
      exclusiveMaximum: 7,
    });
    expect([2, 3, 5, 6].map((n) => bounded.safeParse(n).success)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    const int64 = openApiSchemaToZod({ type: "integer", format: "int64" });
    expect(int64.safeParse(2 ** 54).success).toBe(true);
    expect(int64.safeParse(2 ** 63).success).toBe(false);
  });

  test("resolves chained objects, overrides inherited parameters and decodes wire styles", () => {
    const numbers = { type: "array", items: { type: "integer" } };
    const document = {
      components: {
        parameters: {
          Alias: { $ref: "#/components/parameters/Ids" },
          Ids: {
            name: "ids",
            in: "query",
            explode: false,
            schema: { $ref: "#/components/schemas/Numbers" },
          },
        },
        schemas: { Numbers: numbers },
        responses: { Alias: { $ref: "#/components/responses/Ok" }, Ok: { description: "ok" } },
      },
      paths: {
        "/example/{x}/{y}": {
          parameters: [
            { name: "ids", in: "query", schema: { type: "object", additionalProperties: true } },
          ],
          get: {
            parameters: [
              { $ref: "#/components/parameters/Alias" },
              { name: "x", in: "path", style: "label", explode: true, schema: numbers },
              { name: "y", in: "path", style: "matrix", explode: true, schema: numbers },
              {
                name: "X-Data",
                in: "header",
                explode: true,
                schema: { type: "object", properties: { count: { type: "integer" } } },
              },
            ],
            responses: { 200: { $ref: "#/components/responses/Alias" } },
          },
        },
      },
    };
    const { routes } = parseOpenApiSpec(document);
    const operation = routes.get("get:/example/:x/:y")!.operation;
    expect(operation.parameters).toHaveLength(4);
    expect(operation.responses[200]).toEqual({ description: "ok" });
    const validators = buildRequestValidators(operation)!;
    const input = {
      query: { ids: "1,2" },
      params: { x: ".1.2", y: ";y=3;y=4" },
      headers: { "x-data": "count=2,token=a=b" },
      cookies: {},
      body: undefined,
      contentType: undefined,
    };
    expect(validators.safeParse(input)).toMatchObject({
      success: true,
      data: {
        query: { ids: [1, 2] },
        params: { x: [1, 2], y: [3, 4] },
        headers: { "x-data": { count: 2, token: "a=b" } },
      },
    });
    expect(validators.safeParse({ ...input, query: { extra: "1" } }).success).toBe(false);
  });

  test("decodes exploded matrix objects and preserves nullable array values", () => {
    const validators = buildRequestValidators({
      method: "get",
      operationId: "decodeParameters",
      path: "/{filter}/{ids}",
      parameters: [
        {
          name: "filter",
          in: "path",
          style: "matrix",
          explode: true,
          schema: {
            type: "object",
            properties: { color: { type: "string" }, size: { type: "string" } },
            required: ["color", "size"],
          },
        },
        {
          name: "ids",
          in: "path",
          schema: { type: ["array", "null"], items: { type: "integer" } },
        },
      ],
      responses: {},
    });
    expect(
      validators.safeParse({
        params: { filter: ";color=red;size=large", ids: null },
        query: {},
        headers: {},
        cookies: {},
        body: undefined,
        contentType: undefined,
      }),
    ).toMatchObject({
      success: true,
      data: { params: { filter: { color: "red", size: "large" }, ids: null } },
    });
  });

  test("collects extra query parameters into the free-form object", () => {
    const validators = buildRequestValidators({
      method: "get",
      operationId: "filter",
      path: "/",
      responses: {},
      parameters: [
        { name: "limit", in: "query", schema: { type: "integer" } },
        {
          name: "filters",
          in: "query",
          required: true,
          schema: { type: "object", additionalProperties: { type: "integer" } },
        },
        {
          name: "closed",
          in: "query",
          schema: {
            type: "object",
            properties: { category: { type: "string" } },
            additionalProperties: false,
          },
        },
      ],
    })!;
    const input = {
      query: { limit: "10", count: "3", category: "tools" },
      params: {},
      headers: {},
      cookies: {},
      body: undefined,
      contentType: undefined,
    };
    expect(validators.safeParse(input)).toMatchObject({
      success: true,
      data: { query: { limit: 10, filters: { count: 3 }, closed: { category: "tools" } } },
    });
  });

  test("collects extras for an exploded cookie object without consuming declared cookies", () => {
    const validators = buildRequestValidators({
      operationId: undefined,
      method: "get",
      path: "/",
      responses: {},
      parameters: [
        { in: "cookie", name: "session", required: true, schema: { type: "string" } },
        {
          in: "cookie",
          name: "filters",
          required: true,
          schema: {
            type: "object",
            additionalProperties: { type: "integer" },
          },
        },
      ],
    });
    expect(
      validators.safeParse({
        params: {},
        query: {},
        headers: {},
        cookies: { session: "test", count: "3" },
        body: undefined,
        contentType: undefined,
      }),
    ).toMatchObject({
      success: true,
      data: { cookies: { session: "test", filters: { count: 3 } } },
    });
  });

  test("selects the most specific media range and only coerces non-JSON bodies", () => {
    const validators = buildRequestValidators({
      method: "post",
      operationId: "media",
      path: "/",
      parameters: [],
      responses: {},
      requestBody: {
        required: true,
        content: {
          "*/*": { schema: { type: "integer" } },
          "application/*": { schema: { type: "boolean" } },
          "application/json": { schema: { type: "string" } },
        },
      },
    })!;
    const parse = (contentType: string, body: unknown) =>
      validators.safeParse({ params: {}, query: {}, headers: {}, cookies: {}, body, contentType });
    expect(parse("text/plain", "12")).toMatchObject({ success: true, data: { body: 12 } });
    expect(parse("application/problem+json; charset=utf-8", "true").success).toBe(false);
    expect(parse("application/problem+json", true).success).toBe(true);
    expect(parse("application/json", "true")).toMatchObject({
      success: true,
      data: { body: "true" },
    });
  });

  test("rejects malformed JSON in content-based parameters", () => {
    const validators = buildRequestValidators({
      method: "get",
      operationId: "read",
      path: "/",
      parameters: [
        {
          name: "term",
          in: "query",
          required: true,
          content: { "application/json": { schema: { type: "string" } } },
        },
      ],
      responses: {},
    });
    const request = (term: string) =>
      validators.safeParse({
        params: {},
        query: { term },
        headers: {},
        cookies: {},
        body: undefined,
        contentType: undefined,
      });
    expect(request("hello")).toMatchObject({
      success: false,
      error: { issues: [{ path: ["query", "term"], message: "Invalid JSON parameter" }] },
    });
    expect(request('"hello"')).toMatchObject({ success: true, data: { query: { term: "hello" } } });
    expect(request("7").success).toBe(false);
  });

  test("validates form responses and matches parameter-specific media declarations", () => {
    const validators = createOperationValidators({
      operationId: undefined,
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        200: {
          content: {
            "text/plain": { schema: { const: "plain" } },
            "text/plain; charset=utf-8": { schema: { const: "utf8" } },
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["active"],
                properties: { active: { type: "boolean" } },
              },
            },
          },
        },
        201: {
          content: {
            "application/x-www-form-urlencoded": {
              schema: { type: "object", additionalProperties: false },
            },
          },
        },
        202: {
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["tags"],
                properties: {
                  tags: {
                    type: "array",
                    minItems: 2,
                    maxItems: 2,
                    items: { enum: ["a", "b"] },
                  },
                },
              },
              encoding: { tags: { style: "spaceDelimited", explode: false } },
            },
          },
        },
        203: {
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["tags"],
                properties: {
                  tags: {
                    type: "array",
                    minItems: 2,
                    maxItems: 2,
                    items: { enum: ["a", "b"] },
                  },
                },
              },
              encoding: { tags: { style: "pipeDelimited", explode: false } },
            },
          },
        },
      },
    });
    expect(
      validators.validateResponse("active=true", 200, "application/x-www-form-urlencoded"),
    ).toEqual({ success: true });
    expect(
      validators.validateResponse("active=bad", 200, "application/x-www-form-urlencoded").success,
    ).toBe(false);
    expect(validators.validateResponse("", 201, "application/x-www-form-urlencoded").success).toBe(
      true,
    );
    expect(
      validators.validateResponse("tags=a+b", 202, "application/x-www-form-urlencoded").success,
    ).toBe(true);
    expect(
      validators.validateResponse("tags=a b", 202, "application/x-www-form-urlencoded").success,
    ).toBe(true);
    expect(
      validators.validateResponse("tags=a%20b", 202, "application/x-www-form-urlencoded").success,
    ).toBe(true);
    expect(
      validators.validateResponse("tags=a%7Cb", 203, "application/x-www-form-urlencoded").success,
    ).toBe(true);
    expect(
      validators.validateResponse("tags=a|b", 203, "application/x-www-form-urlencoded").success,
    ).toBe(true);
    expect(validators.validateResponse("utf8", 200, 'text/plain; charset="UTF-8"')).toEqual({
      success: true,
    });
    expect(validators.validateResponse("plain", 200, "text/plain; charset=latin1")).toEqual({
      success: true,
    });
  });

  test("preserves bytes and repeated fields in multipart bodies", () => {
    const validators = buildRequestValidators({
      method: "post",
      operationId: "upload",
      path: "/",
      parameters: [],
      responses: {},
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              properties: {
                files: { type: "array", items: { type: "string", format: "binary" } },
                counts: { type: "array", items: { type: "integer" } },
                nullableFiles: {
                  type: ["array", "null"],
                  items: { type: "string", format: "binary" },
                },
                composed: {
                  allOf: [{ type: "array", items: { type: "string" } }, { minItems: 1 }],
                },
                metadata: {
                  type: "object",
                  required: ["active"],
                  properties: { active: { type: "boolean" } },
                },
                metadataDefault: {
                  type: "object",
                  required: ["count"],
                  properties: { count: { type: "integer" } },
                },
                label: { type: "string" },
              },
            },
          },
        },
      },
    })!;
    const fileBytes = Buffer.concat([
      Buffer.from([0, 255]),
      Buffer.from("abcd--partxyz\r\n--part-not-a-delimiter\r\n"),
    ]);
    const body = Buffer.concat([
      Buffer.from(
        '--part\r\nContent-Disposition: form-data; name="files"; filename="file.bin"\r\nContent-Type: application/octet-stream\r\n\r\n',
      ),
      fileBytes,
      Buffer.from(
        '\r\n--part\r\nContent-Disposition: form-data; name="counts"\r\n\r\n1\r\n--part\r\nContent-Disposition: form-data; name="counts"\r\n\r\n2\r\n--part\r\nContent-Disposition: form-data; name="nullableFiles"; filename="nullable.bin"\r\n\r\nnullable\r\n--part\r\nContent-Disposition: form-data; name="composed"\r\n\r\nvalue\r\n--part\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n{"active":true}\r\n--part\r\nContent-Disposition: form-data; name="metadataDefault"\r\n\r\n{"count":1}\r\n--part\r\nContent-Disposition: form-data; name="label"\r\nX-Content-Type: application/json\r\n\r\nhello\r\n--part--\r\n',
      ),
    ]);
    expect(
      validators.safeParse({
        params: {},
        query: {},
        cookies: {},
        headers: {},
        body,
        contentType: "multipart/form-data; boundary=part",
      }),
    ).toMatchObject({
      success: true,
      data: {
        body: {
          counts: [1, 2],
          nullableFiles: [
            {
              filename: "nullable.bin",
              contentType: undefined,
              data: Buffer.from("nullable"),
            },
          ],
          composed: ["value"],
          metadata: { active: true },
          metadataDefault: { count: 1 },
          label: "hello",
          files: [
            {
              filename: "file.bin",
              contentType: "application/octet-stream",
              data: fileBytes,
            },
          ],
        },
      },
    });
    const malformedJsonPart = Buffer.from(
      '--part\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n{"active":\r\n--part--\r\n',
    );
    expect(
      validators.safeParse({
        params: {},
        query: {},
        cookies: {},
        headers: {},
        body: malformedJsonPart,
        contentType: "multipart/form-data; boundary=part",
      }).success,
    ).toBe(false);
  });

  test("infers tuple positions and response status classes", () => {
    type Tuple = OpenApiSchemaType<{
      type: "array";
      prefixItems: [{ type: "integer" }, { type: "string" }];
      minItems: 1;
      items: false;
    }>;
    expectTypeOf<Tuple>().toEqualTypeOf<[number] | [number, string]>();
    type Range = OpenApiResponseFor<
      { paths: { "/": { get: { operationId: "get"; responses: { "2XX": {} } } } } },
      "get"
    >;
    expectTypeOf<201>().toMatchTypeOf<Range["status"]>();
    expectTypeOf<404>().not.toMatchTypeOf<Range["status"]>();
    type PaddedResponse = OpenApiResponseFor<
      {
        paths: {
          "/": {
            get: {
              operationId: "padded";
              responses: {
                200: {
                  content: {
                    "\u00a0 application/json \ufeff": {
                      schema: {
                        type: "object";
                        required: ["id"];
                        properties: { id: { type: "integer" } };
                      };
                    };
                    "text/plain": { schema: { type: "string" } };
                  };
                };
              };
            };
          };
        };
      },
      "padded"
    >;
    expectTypeOf<Extract<PaddedResponse, { status: 200 }>["json"]>().toEqualTypeOf<{
      id: number;
    }>();
    const validators = createOperationValidators({
      operationId: "padded",
      method: "get",
      path: "/",
      parameters: [],
      responses: {
        200: {
          content: {
            "\u00a0 application/json \ufeff": {
              schema: {
                type: "object",
                required: ["id"],
                properties: { id: { type: "integer" } },
              },
            },
            "text/plain": { schema: { type: "string" } },
          },
        },
      },
    });
    expect(validators.validateResponse({ id: 7 }, 200).success).toBe(true);
    expect(validators.validateResponse("not JSON", 200).success).toBe(false);
  });

  test("infers directional schema properties and schema-less media types", () => {
    const document = {
      components: {
        schemas: {
          ReadOnlyId: { type: "integer", readOnly: true },
          AliasId: { $ref: "#/components/schemas/ChainedId" },
          ChainedId: { type: "integer", readOnly: true },
          Secret: { type: "string" },
        },
      },
      paths: {
        "/items": {
          post: {
            operationId: "save",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: ["object", "null"],
                    additionalProperties: true,
                    required: ["id", "password", "referencedId", "localId", "allOfId"],
                    properties: {
                      id: { type: "integer", readOnly: true },
                      password: { type: "string", writeOnly: true },
                      mode: { type: ["string", "number"], const: "fixed" },
                      state: { type: ["string", "number"], enum: ["ready", 1] },
                      referencedId: { $ref: "#/components/schemas/ReadOnlyId" },
                      localId: { $ref: "#/components/schemas/Secret", readOnly: true },
                      allOfId: { allOf: [{ $ref: "#/components/schemas/ReadOnlyId" }] },
                      chainedId: { $ref: "#/components/schemas/AliasId" },
                      records: {
                        type: ["array", "null"],
                        items: {
                          type: "object",
                          required: ["id", "name"],
                          properties: {
                            id: { type: "integer", readOnly: true },
                            name: { type: "string" },
                          },
                        },
                      },
                      variant: {
                        anyOf: [
                          {
                            type: "object",
                            required: ["id"],
                            properties: { id: { type: "integer", readOnly: true } },
                          },
                          { type: "string" },
                        ],
                      },
                      limited: {
                        enum: ["ok"],
                        anyOf: [{ type: "string" }, { type: "number" }],
                      },
                      fixed: {
                        const: "fixed",
                        oneOf: [{ type: "string" }, { type: "number" }],
                      },
                    },
                  },
                },
              },
            },
            responses: {
              200: {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      additionalProperties: true,
                      required: ["id", "password", "localSecret"],
                      properties: {
                        id: { type: "integer", readOnly: true },
                        password: { type: "string", writeOnly: true },
                        localSecret: { $ref: "#/components/schemas/Secret", writeOnly: true },
                      },
                    },
                  },
                },
              },
              201: { content: { "text/plain": {} } },
            },
          },
        },
      },
    } as const;
    type Handler = NonNullable<OpenApiHandlersFor<typeof document>["save"]>;
    type Request = Parameters<Handler>[0];
    type Response = Awaited<ReturnType<Handler>>;
    expectTypeOf<null>().toMatchTypeOf<Request["body"]>();
    expectTypeOf<NonNullable<Request["body"]>["password"]>().toEqualTypeOf<string>();
    expectTypeOf<NonNullable<Request["body"]>["id"]>().toEqualTypeOf<unknown>();
    expectTypeOf<NonNullable<Request["body"]>["mode"]>().toEqualTypeOf<"fixed" | undefined>();
    expectTypeOf<NonNullable<Request["body"]>["state"]>().toEqualTypeOf<"ready" | 1 | undefined>();
    expectTypeOf<NonNullable<Request["body"]>["referencedId"]>().toEqualTypeOf<
      unknown | undefined
    >();
    expectTypeOf<{}>().toMatchTypeOf<Pick<NonNullable<Request["body"]>, "referencedId">>();
    expectTypeOf<{}>().toMatchTypeOf<
      Pick<NonNullable<Request["body"]>, "localId" | "allOfId" | "chainedId">
    >();
    expectTypeOf<NonNullable<Request["body"]>["chainedId"]>().toEqualTypeOf<unknown>();
    expectTypeOf<{
      status: 200;
      json: { id: number; password?: string; localSecret?: string };
    }>().toMatchTypeOf<Response>();
    expectTypeOf<NonNullable<Request["body"]>["records"]>().toMatchTypeOf<
      { id?: unknown; name: string }[] | null | undefined
    >();
    expectTypeOf<NonNullable<Request["body"]>["variant"]>().toMatchTypeOf<
      { id?: unknown } | string | undefined
    >();
    expectTypeOf<NonNullable<Request["body"]>["limited"]>().toEqualTypeOf<"ok" | undefined>();
    expectTypeOf<NonNullable<Request["body"]>["fixed"]>().toEqualTypeOf<"fixed" | undefined>();
    expectTypeOf<{
      status: 200;
      json: { id: number; password?: string };
    }>().toMatchTypeOf<Response>();
    expectTypeOf<{ status: 200; json: { password: string } }>().not.toMatchTypeOf<Response>();
    expectTypeOf<{ status: 201; json: string }>().toMatchTypeOf<Response>();
  });

  test("infers rest tuple bounds, nullable enums and response precedence", () => {
    type Tuple = OpenApiSchemaType<{
      type: "array";
      prefixItems: [{ type: "string" }];
      items: { type: "integer" };
      minItems: 2;
      maxItems: 3;
    }>;
    expectTypeOf<Tuple>().toEqualTypeOf<[string, number] | [string, number, number]>();
    type NullableEnum = OpenApiSchemaType<
      { type: "string"; nullable: true; enum: ["ok"] },
      { openapi: "3.0.3" }
    >;
    expectTypeOf<NullableEnum>().toEqualTypeOf<"ok">();
    const document = {
      paths: {
        "/items": {
          parameters: [
            { in: "header", name: "X-Mode", required: true, schema: { type: "integer" } },
          ],
          get: {
            operationId: "get",
            parameters: [
              { in: "header", name: "x-mode", required: true, schema: { type: "string" } },
            ],
            responses: {
              200: { content: { "application/json": { schema: { type: "string" } } } },
              "2XX": { content: { "application/json": { schema: { type: "integer" } } } },
              "x-metadata": { format: "test" },
              default: { content: { "application/json": { schema: { type: "boolean" } } } },
            },
          },
        },
      },
    } as const;
    type Handler = NonNullable<OpenApiHandlersFor<typeof document>["get"]>;
    type Response = Awaited<ReturnType<Handler>>;
    expectTypeOf<{ status: 200; json: string }>().toMatchTypeOf<Response>();
    expectTypeOf<{ status: 200; json: number }>().not.toMatchTypeOf<Response>();
    expectTypeOf<{ status: 201; json: number }>().toMatchTypeOf<Response>();
    expectTypeOf<{ status: 201; json: boolean }>().not.toMatchTypeOf<Response>();
    expectTypeOf<{ status: 404; json: boolean }>().toMatchTypeOf<Response>();
    expectTypeOf<{ status: 404; json: string }>().not.toMatchTypeOf<Response>();
    expectTypeOf<Parameters<Handler>[0]["headers"]["x-mode"]>().toEqualTypeOf<string>();
  });

  test("infers inherited Path Items and compatible additional properties", () => {
    type Inherited = {
      components: {
        pathItems: {
          Item: {
            parameters: [{ in: "path"; name: "id"; required: true; schema: { type: "integer" } }];
            get: { operationId: "item" };
          };
        };
      };
      paths: { "/items/{id}": { $ref: "#/components/pathItems/Item" } };
    };
    type Handler = NonNullable<OpenApiHandlersFor<Inherited>["item"]>;
    expectTypeOf<Parameters<Handler>[0]["params"]["id"]>().toEqualTypeOf<number>();
    expectTypeOf<
      ResolveJsonPointer<{ "~1": number; "/": string }, "#/~01">
    >().toEqualTypeOf<number>();
    expectTypeOf<
      ResolveJsonPointer<
        { components: { pathItems: { Item: { get: { operationId: "encoded" } } } } },
        "#/components/pathItems/%49tem"
      >
    >().toEqualTypeOf<{ get: { operationId: "encoded" } }>();
    type Additional = OpenApiSchemaType<{
      type: "object";
      properties: { name: { type: "string" } };
      required: ["name"];
      additionalProperties: { type: "integer" };
    }>;
    expectTypeOf<{ name: string; count: number }>().toMatchTypeOf<Additional>();
    expectTypeOf<Additional["name"]>().toEqualTypeOf<string>();
  });

  test("exposes a status that reaches each non-shadowed response range", () => {
    expect(
      responseStatusCodes({
        operationId: undefined,
        method: "get",
        path: "/",
        parameters: [],
        responses: { 200: {}, 201: {}, "2XX": {}, "4XX": {} },
      }),
    ).toEqual([200, 201, 202, 400]);
  });

  test("validates form-encoded request bodies", () => {
    const operation: Operation = {
      operationId: "submit",
      method: "post",
      path: "/submit",
      parameters: [],
      requestBody: {
        required: true,
        content: {
          "application/x-www-form-urlencoded": {
            schema: {
              type: "object",
              required: ["name"],
              properties: {
                name: { type: "string" },
                count: { type: "integer" },
                tags: { type: ["array", "null"], items: { type: "integer" } },
                flags: {
                  allOf: [{ type: "array", items: { type: "string" } }, { minItems: 1 }],
                },
                single: {
                  type: "array",
                  minItems: 1,
                  maxItems: 1,
                  items: { const: "a,b" },
                },
                mixed: {
                  anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }],
                },
              },
              additionalProperties: { type: "array", items: { type: "integer" } },
            },
            encoding: {
              tags: { explode: false, style: "form" },
              flags: { explode: false, style: "form" },
              single: { explode: false, style: "form" },
            },
          },
        },
      },
      responses: {},
    };

    const result = buildRequestValidators(operation)?.safeParse({
      params: {},
      query: {},
      headers: {},
      cookies: {},
      body: {
        name: "test",
        count: "3",
        tags: "4,5",
        flags: "a,b",
        single: "a,b",
        mixed: "x,y",
        toString: "8",
      },
      rawBody: "name=test&count=3&tags=4,5&flags=a,b&single=a%2Cb&mixed=x,y&toString=8",
      contentType: "application/x-www-form-urlencoded; charset=utf-8",
    });

    expect(result?.success).toBe(true);
    if (result?.success)
      expect(result.data.body).toEqual({
        name: "test",
        count: 3,
        tags: [4, 5],
        flags: ["a", "b"],
        single: ["a,b"],
        mixed: "x,y",
        toString: [8],
      });
    const latin1 = buildRequestValidators(operation)?.safeParse({
      params: {},
      query: {},
      headers: {},
      cookies: {},
      body: { name: "caf�" },
      rawBody: "name=caf%E9",
      rawBodyCharset: "iso-8859-1",
      contentType: "application/x-www-form-urlencoded; charset=iso-8859-1",
    });
    expect(latin1).toMatchObject({ success: true, data: { body: { name: "café" } } });
  });

  test("rejects a request body with a declared but unsupported content type", () => {
    const operation: Operation = {
      operationId: "submit",
      method: "post",
      path: "/submit",
      parameters: [],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { type: "object" } } },
      },
      responses: {},
    };

    const result = buildRequestValidators(operation)?.safeParse({
      params: {},
      query: {},
      headers: {},
      cookies: {},
      body: { value: 1 },
      contentType: "text/plain",
    });

    expect(result?.success).toBe(false);
  });

  test("supports OAS 3.1 type unions and exact oneOf semantics", () => {
    const nullable = openApiSchemaToZod({ type: ["string", "null"] });
    expect(nullable.safeParse(null).success).toBe(true);
    expect(nullable.safeParse("value").success).toBe(true);

    const oneOf = openApiSchemaToZod({
      oneOf: [
        { type: "object", required: ["id"], properties: { id: { type: "string" } } },
        { type: "object", required: ["name"], properties: { name: { type: "string" } } },
      ],
    });

    expect(oneOf.safeParse({ id: "1" }).success).toBe(true);
    expect(oneOf.safeParse({ name: "one" }).success).toBe(true);
    expect(oneOf.safeParse({ id: "1", name: "one" }).success).toBe(false);
  });

  test("supports logical, dependency, property-name, and contains keywords", () => {
    const thenKeyword = ["th", "en"].join("");
    const logicalSchema: Record<string, any> = {
      type: "object",
      properties: {
        kind: { type: "string" },
        value: { type: "number" },
        label: { type: "string" },
      },
      dependentRequired: { value: ["label"] },
      dependentSchemas: { kind: { required: ["value"] } },
      propertyNames: { pattern: "^[a-z]+$" },
      if: { properties: { kind: { const: "number" } }, required: ["kind"] },
      else: { properties: { value: { type: "number", maximum: 0 } } },
      not: { required: ["blocked"] },
    };
    logicalSchema[thenKeyword] = { properties: { value: { type: "number", minimum: 1 } } };
    const logical = openApiSchemaToZod(logicalSchema);

    expect(logical.safeParse({ kind: "number", value: 2, label: "ok" }).success).toBe(true);
    expect(logical.safeParse({ kind: "number", value: 0, label: "ok" }).success).toBe(false);
    expect(logical.safeParse({ value: 1 }).success).toBe(false);
    expect(logical.safeParse({ "Invalid-Key": true }).success).toBe(false);
    expect(logical.safeParse({ blocked: true }).success).toBe(false);

    const contains = openApiSchemaToZod({
      type: "array",
      contains: { type: "number" },
      minContains: 2,
      maxContains: 2,
    });
    expect(contains.safeParse([1, "a", 2]).success).toBe(true);
    expect(contains.safeParse([1]).success).toBe(false);
    expect(contains.safeParse([1, 2, 3]).success).toBe(false);

    const uniqueObjects = openApiSchemaToZod({ type: "array", uniqueItems: true });
    expect(
      uniqueObjects.safeParse([
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ]).success,
    ).toBe(false);
  });

  test("validates OpenAPI tuple arrays and rest-item schemas", () => {
    const tuple = openApiSchemaToZod({
      type: "array",
      prefixItems: [{ type: "string" }, { type: "integer" }],
      items: { type: "boolean" },
      minItems: 1,
      maxItems: 3,
    });
    expect(tuple.safeParse([]).success).toBe(false);
    expect(tuple.safeParse(["name"]).success).toBe(true);
    expect(tuple.safeParse(["name", 1, true]).success).toBe(true);
    expect(tuple.safeParse(["name", 1, "not boolean"]).success).toBe(false);

    const closedTuple = openApiSchemaToZod({
      type: "array",
      prefixItems: [{ type: "string" }],
      items: false,
    });
    expect(closedTuple.safeParse([]).success).toBe(true);
    expect(closedTuple.safeParse(["name"]).success).toBe(true);
    expect(closedTuple.safeParse(["name", "extra"]).success).toBe(false);
  });

  test("tracks evaluated properties and items through schema composition", () => {
    const composedObject = openApiSchemaToZod({
      allOf: [
        {
          properties: { name: { type: "string" } },
          required: ["name"],
        },
        {
          properties: { count: { type: "integer" } },
          required: ["count"],
        },
      ],
      unevaluatedProperties: false,
    });
    expect(composedObject.safeParse({ name: "item", count: 2 }).success).toBe(true);
    expect(composedObject.safeParse({ name: "item", count: 2, extra: true }).success).toBe(false);

    const composedUnion = openApiSchemaToZod({
      anyOf: [
        { properties: { name: { type: "string" } }, required: ["name"] },
        { properties: { count: { type: "integer" } }, required: ["count"] },
      ],
      unevaluatedProperties: false,
    });
    expect(composedUnion.safeParse({ name: "item", count: 2 }).success).toBe(true);
    expect(composedUnion.safeParse({ name: "item", extra: true }).success).toBe(false);

    const composedOneOf = openApiSchemaToZod({
      oneOf: [
        {
          properties: { kind: { const: "name" }, name: { type: "string" } },
          required: ["kind", "name"],
        },
        {
          properties: { kind: { const: "count" }, count: { type: "integer" } },
          required: ["kind", "count"],
        },
      ],
      unevaluatedProperties: false,
    });
    expect(composedOneOf.safeParse({ kind: "name", name: "item" }).success).toBe(true);
    expect(composedOneOf.safeParse({ kind: "name", name: "item", extra: true }).success).toBe(
      false,
    );

    const referenced = openApiSchemaToZod(
      {
        allOf: [{ $ref: "#/components/schemas/Base" }],
        unevaluatedProperties: false,
      },
      {
        resolveRef: () => ({
          properties: { id: { type: "integer" } },
          required: ["id"],
        }),
      },
    );
    expect(referenced.safeParse({ id: 3 }).success).toBe(true);
    expect(referenced.safeParse({ id: 3, extra: true }).success).toBe(false);

    const composedArray = openApiSchemaToZod({
      allOf: [{ prefixItems: [{ type: "string" }] }],
      unevaluatedItems: false,
    });
    expect(composedArray.safeParse(["first"]).success).toBe(true);
    expect(composedArray.safeParse(["first", "unvalidated tail"]).success).toBe(false);
  });

  test("applies sibling constraints alongside enum and composition keywords", () => {
    const allOfWithRequired = openApiSchemaToZod({
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" } },
      allOf: [{ properties: { active: { type: "boolean" } } }],
    });
    expect(allOfWithRequired.safeParse({ active: true }).success).toBe(false);
    expect(allOfWithRequired.safeParse({ name: "item", active: true }).success).toBe(true);

    const boundedEnum = openApiSchemaToZod({ type: "string", enum: ["a", "abc"], minLength: 3 });
    expect(boundedEnum.safeParse("a").success).toBe(false);
    expect(boundedEnum.safeParse("abc").success).toBe(true);
  });

  test("does not require read-only request or write-only response fields", () => {
    const request = openApiSchemaToZod(
      {
        type: "object",
        required: ["id", "name"],
        properties: {
          id: { type: "integer", readOnly: true },
          name: { type: "string" },
        },
      },
      { mode: "request" },
    );
    expect(request.safeParse({ name: "item" }).success).toBe(true);
    expect(request.safeParse({}).success).toBe(false);

    const response = openApiSchemaToZod(
      {
        type: "object",
        required: ["id", "password"],
        properties: {
          id: { type: "integer", readOnly: true },
          password: { type: "string", writeOnly: true },
        },
      },
      { mode: "response" },
    );
    expect(response.safeParse({ id: 1 }).success).toBe(true);
    expect(response.safeParse({}).success).toBe(false);
  });

  test("applies the per-spec read-only policy to nested request fields", async () => {
    const document: Document = {
      openapi: "3.1.0",
      info: { title: "Read-only properties", version: "1" },
      components: { schemas: { Id: { type: "integer", readOnly: true } } },
      paths: {
        "/items": {
          post: {
            operationId: "create",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "array",
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: ["id", "name"],
                      properties: {
                        id: { allOf: [{ $ref: "#/components/schemas/Id" }] },
                        name: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
            responses: { 200: { description: "OK" } },
          },
        },
      },
    };
    const handlers = () => ({
      create: (parsed: ParsedRequestData) => ({ status: 200, json: parsed.body }),
    });
    const server = await createFoundationSimulationServer({
      openapi: [
        { document, handlers, apiRoot: "/default" },
        {
          document,
          handlers,
          apiRoot: "/ignore",
          additionalOptions: { readOnlyInRequests: "ignore" },
        },
        {
          document,
          handlers,
          apiRoot: "/reject",
          additionalOptions: { readOnlyInRequests: "reject" },
        },
      ],
    })().listen(0);
    const post = (mode: string, body: unknown) =>
      fetch(`http://localhost:${server.port}/${mode}/items`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    try {
      const body = [{ name: "item", id: "unvalidated" }];
      for (const mode of ["default", "ignore"]) {
        const response = await post(mode, body);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(body);
      }

      const rejected = await post("reject", [{ name: "item", id: 42 }]);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({
        err: [
          {
            path: ["body", 0, "id"],
            message: "Read-only property 'id' is not allowed in requests",
          },
        ],
      });
      expect((await post("reject", [{ name: "item" }])).status).toBe(200);
      expect((await post("ignore", [{ name: "item", unknown: true }])).status).toBe(400);
    } finally {
      await server.ensureClose();
    }
  });

  test("coerces numeric and boolean enum values for request parameters", () => {
    const numericEnum = openApiSchemaToZod({ type: "integer", enum: [1, 2] }, { coerce: true });
    expect(numericEnum.safeParse("1").success).toBe(true);
    expect(numericEnum.safeParse("3").success).toBe(false);

    const booleanEnum = openApiSchemaToZod(
      { type: "boolean", enum: [true, false] },
      { coerce: true },
    );
    expect(booleanEnum.safeParse("true").success).toBe(true);
    expect(booleanEnum.safeParse("0").success).toBe(true);
    expect(booleanEnum.safeParse("maybe").success).toBe(false);
  });

  test("validates common OpenAPI string formats", () => {
    const accepts = (format: string, value: string) =>
      openApiSchemaToZod({ type: "string", format }).safeParse(value).success;

    expect(accepts("time", "12:30:00Z")).toBe(true);
    expect(accepts("time", "12:30:00")).toBe(false);
    expect(accepts("iso-time", "12:30:00")).toBe(true);
    expect(accepts("date-time", "2026-10-07T12:30:00+02:00")).toBe(true);
    expect(accepts("hostname", "api.example.com")).toBe(true);
    expect(accepts("hostname", "-invalid.example")).toBe(false);
    expect(accepts("json-pointer", "/pets/0/name")).toBe(true);
    expect(accepts("json-pointer", "/pets/~2name")).toBe(false);
    expect(accepts("relative-json-pointer", "2/foo")).toBe(true);
    expect(accepts("byte", "aGVsbG8=")).toBe(true);
    expect(accepts("byte", "not base64!")).toBe(false);
    expect(accepts("uri-template", "https://example.com/users/{id}")).toBe(true);
    expect(accepts("uri-template", "https://example.com/users/{id")).toBe(false);

    const int32 = openApiSchemaToZod({ type: "integer", format: "int32" });
    expect(int32.safeParse(2147483647).success).toBe(true);
    expect(int32.safeParse(2147483648).success).toBe(false);
  });

  test("allows per-spec format overrides and disabling built-in checks", () => {
    const permissiveDate = openApiSchemaToZod(
      { type: "string", format: "date" },
      { formatValidators: { date: () => true } },
    );
    expect(permissiveDate.safeParse("server-specific-date").success).toBe(true);

    const customFormat = openApiSchemaToZod(
      { type: "string", format: "vendor-code" },
      { formatValidators: { "vendor-code": (value) => /^ACME-\d+$/.test(value) } },
    );
    expect(customFormat.safeParse("ACME-42").success).toBe(true);
    expect(customFormat.safeParse("other").success).toBe(false);

    const disabledDate = openApiSchemaToZod(
      { type: "string", format: "date" },
      { formatValidators: { date: false } },
    );
    expect(disabledDate.safeParse("server-specific-date").success).toBe(true);

    const overriddenDateWithBounds = openApiSchemaToZod(
      { type: "string", format: "date", formatMinimum: "2025-01-01" },
      { formatValidators: { date: () => true } },
    );
    expect(overriddenDateWithBounds.safeParse("2024-12-31").success).toBe(false);
    expect(overriddenDateWithBounds.safeParse("not-a-date").success).toBe(true);
  });

  test("validates URI references and patterned additional properties", () => {
    const uriReference = openApiSchemaToZod({ type: "string", format: "uri-reference" });
    expect(uriReference.safeParse("../pets/1").success).toBe(true);
    expect(uriReference.safeParse("http://example.com/pets/1").success).toBe(true);

    const patterned = openApiSchemaToZod({
      type: "object",
      patternProperties: { "^x-": { type: "string" } },
      additionalProperties: false,
    });
    expect(patterned.safeParse({ "x-extra": "ok" }).success).toBe(true);
    expect(patterned.safeParse({ "x-extra": 1 }).success).toBe(false);
    expect(patterned.safeParse({ other: "no" }).success).toBe(false);
  });

  test("applies constraints without an explicit type and rejects unresolved refs", () => {
    const inferredString = openApiSchemaToZod({ minLength: 3 });
    expect(inferredString.safeParse("long enough").success).toBe(true);
    expect(inferredString.safeParse("no").success).toBe(false);

    const unresolved = openApiSchemaToZod(
      { $ref: "#/components/schemas/Missing" },
      { resolveRef: () => undefined },
    );
    expect(unresolved.safeParse({ anything: true }).success).toBe(false);
  });

  test("warns about unsupported schema keywords and rejects them in strict mode", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const schema = { type: "array", customAssertion: true };
      expect(openApiSchemaToZod(schema).safeParse(["accepted in lenient mode"]).success).toBe(true);
      expect(warning).toHaveBeenCalledWith(
        "[OpenAPI] Runtime validation does not enforce schema keyword(s): customAssertion",
      );
      expect(
        openApiSchemaToZod(schema, { strictSchemas: true }).safeParse(["anything"]).success,
      ).toBe(false);

      const operation: Operation = {
        operationId: "strict",
        method: "post",
        path: "/strict",
        parameters: [],
        requestBody: {
          required: true,
          content: { "application/json": { schema } },
        },
        responses: {},
      };
      const strictResult = buildRequestValidators(operation, { strictSchemas: true })?.safeParse({
        params: {},
        query: {},
        headers: {},
        cookies: {},
        body: ["allowed by base type"],
        contentType: "application/json",
      });
      expect(strictResult?.success).toBe(false);

      const contentAnnotation = openApiSchemaToZod(
        {
          type: "string",
          contentEncoding: "base64",
          contentMediaType: "application/json",
          contentSchema: { type: "object", required: ["ok"] },
        },
        { strictSchemas: true },
      );
      expect(contentAnnotation.safeParse("not base64").success).toBe(true);
    } finally {
      warning.mockRestore();
    }
  });

  test("indexes routes without resolving unrelated external references", () => {
    const parsed = parseOpenApiSpec({
      openapi: "3.1.0",
      info: { title: "Lazy API", version: "1.0.0" },
      paths: {
        "/health": {
          get: {
            operationId: "health",
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: { $ref: "./missing-response-schema.json" },
                  },
                },
              },
            },
          },
        },
      },
    } as any);

    expect(parsed.routes.has("get:/health")).toBe(true);
  });

  test("resolves component references only for the selected route", () => {
    const parsed = parseOpenApiSpec({
      openapi: "3.1.0",
      info: { title: "References API", version: "1.0.0" },
      components: {
        parameters: {
          ItemId: {
            name: "id",
            in: "path",
            required: true,
            schema: { $ref: "#/components/schemas/ItemId" },
          },
        },
        schemas: { ItemId: { type: "integer" } },
      },
      paths: {
        "/items/{id}": {
          get: {
            operationId: "getItem",
            parameters: [{ $ref: "#/components/parameters/ItemId" }],
            responses: { "200": { description: "ok" } },
          },
        },
      },
    } as any);

    const operation = parsed.routes.get("get:/items/:id")?.operation;
    const result = buildRequestValidators(operation as Operation)?.safeParse({
      params: { id: "42" },
      query: {},
      headers: {},
      cookies: {},
      body: undefined,
      contentType: undefined,
    });

    expect(result?.success).toBe(true);
    if (result?.success) expect(result.data.params.id).toBe(42);
  });

  test("reports broken request contracts on the affected operations", () => {
    expect(() =>
      parseOpenApiSpec({
        openapi: "3.2.0",
        paths: {
          "/body": { post: { requestBody: { $ref: "#/components/requestBodies/Missing" } } },
          "/parameter": { get: { parameters: [{ $ref: "#/components/parameters/Loop" }] } },
          "/media": {
            post: {
              requestBody: {
                content: {
                  "application/json": { $ref: "#/components/mediaTypes/Missing" },
                },
              },
            },
          },
          "/health": { get: {} },
        },
        components: { parameters: { Loop: { $ref: "#/components/parameters/Loop" } } },
      }),
    ).toThrow(
      /\[OpenAPI\] Unresolved request references:[\s\S]*POST \/body: body: #\/components\/requestBodies\/Missing[\s\S]*GET \/parameter: parameters: #\/components\/parameters\/Loop[\s\S]*POST \/media: body: #\/components\/mediaTypes\/Missing/,
    );
  });

  test("ignores unresolved media references on overridden path parameters", () => {
    expect(() =>
      parseOpenApiSpec({
        openapi: "3.2.0",
        paths: {
          "/items": {
            parameters: [
              {
                name: "q",
                in: "query",
                content: {
                  "application/json": { $ref: "#/components/mediaTypes/Missing" },
                },
              },
            ],
            get: {
              parameters: [{ name: "q", in: "query", schema: { type: "string" } }],
            },
          },
        },
      }),
    ).not.toThrow();
  });

  test("compiles validators on first use and reuses them for subsequent requests", async ({
    onTestFinished,
  }) => {
    const readFormat = vi.fn((_source: string) => "int32");
    const integer = (source: string) => ({
      type: "integer" as const,
      get format() {
        return readFormat(source);
      },
    });
    const document: Document = {
      openapi: "3.1.0",
      info: { title: "Lazy validators", version: "1" },
      paths: {
        "/items/{id}": {
          post: {
            operationId: "update",
            parameters: [{ in: "path", name: "id", required: true, schema: integer("parameter") }],
            requestBody: { required: true, content: { "*/*": { schema: integer("request") } } },
            responses: {
              200: {
                description: "Saved",
                content: { "application/json": { schema: integer("response") } },
              },
            },
          },
        },
      },
    };
    const listening = await createFoundationSimulationServer({
      openapi: [
        { document, handlers: () => ({ update: ({ body }) => ({ status: 200, json: body }) }) },
      ],
    })().listen(0);
    onTestFinished(() => listening.ensureClose());
    expect(readFormat).not.toHaveBeenCalled();

    const url = `http://127.0.0.1:${listening.port}/items/1`;
    expect((await fetch(url)).status).toBe(404);
    expect(readFormat).not.toHaveBeenCalled();

    const post = (contentType: string, body: string) =>
      fetch(url, { method: "POST", headers: { "Content-Type": contentType }, body });
    const first = await post("text/plain", "3");
    expect(first.status).toBe(200);
    expect(await first.json()).toBe(3);
    for (const source of ["parameter", "request", "response"]) {
      expect(readFormat).toHaveBeenCalledWith(source);
    }

    readFormat.mockClear();
    expect((await post("application/json", '"3"')).status).toBe(400);
    expect(readFormat.mock.calls.length).toBeGreaterThan(0);
    expect(new Set(readFormat.mock.calls.flat())).toEqual(new Set(["request"]));

    readFormat.mockClear();
    expect((await post("application/json", "3")).status).toBe(200);
    expect((await post("text/plain", "3")).status).toBe(200);
    expect(readFormat).not.toHaveBeenCalled();
  });

  test("always validates OpenAPI requests and handler responses", async ({ onTestFinished }) => {
    const server = await createFoundationSimulationServer({
      openapi: [
        {
          // @ts-expect-error Older JavaScript configurations cannot disable validation.
          additionalOptions: { validate: false },
          document: {
            openapi: "3.1.0",
            info: { title: "Validation", version: "1" },
            paths: {
              "/items/{id}": {
                get: {
                  operationId: "getItem",
                  parameters: [
                    { in: "path", name: "id", required: true, schema: { type: "integer" } },
                  ],
                  responses: {
                    200: {
                      description: "Item id",
                      content: { "application/json": { schema: { type: "integer" } } },
                    },
                  },
                },
              },
            },
          },
          handlers: () => ({
            getItem: ({ params }) => ({
              status: 200,
              json: params.id === 0 ? "invalid" : params.id,
            }),
          }),
        },
      ],
    })().listen(0);
    onTestFinished(() => server.ensureClose());
    const url = `http://localhost:${server.port}/items`;
    expect(await (await fetch(`${url}/42`)).json()).toBe(42);
    expect((await fetch(`${url}/invalid`)).status).toBe(400);
    expect((await fetch(`${url}/0`)).status).toBe(502);
  });

  test("routes an OAS 3.1 request through all parsed locations", async ({ onTestFinished }) => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          apiRoot: "/api",
          document: {
            openapi: "3.1.0",
            info: { title: "3.1 API", version: "1.0.0" },
            paths: {
              "/items/{id}": {
                get: {
                  operationId: "getItem",
                  parameters: [
                    { name: "id", in: "path", required: true, schema: { type: "integer" } },
                    { name: "active", in: "query", required: true, schema: { type: "boolean" } },
                    { name: "X-Mode", in: "header", required: true, schema: { type: "string" } },
                    { name: "session", in: "cookie", required: true, schema: { type: "string" } },
                  ],
                  responses: {
                    "200": {
                      description: "ok",
                      content: {
                        "application/json": {
                          schema: {
                            type: "object",
                            required: ["id", "active", "mode", "session"],
                            properties: {
                              id: { type: "integer" },
                              active: { type: "boolean" },
                              mode: { type: "string" },
                              session: { type: "string" },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({
            getItem: (parsed) => ({
              status: 200,
              json: {
                id: parsed.params.id,
                active: parsed.query.active,
                mode: parsed.headers["x-mode"],
                session: parsed.cookies.session,
              },
            }),
          }),
        },
      ],
    })();

    const listening = await server.listen(0);
    onTestFinished(() => listening.ensureClose());
    const response = await fetch(`http://localhost:${listening.port}/api/items/42?active=false`, {
      headers: { "X-Mode": "simulation", Cookie: "session=abc" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: 42,
      active: false,
      mode: "simulation",
      session: "abc",
    });

    const info = (await (
      await fetch(`http://localhost:${listening.port}/_simulation/info`)
    ).json()) as RouteInventory;
    const itemRoute = info.routes.find((route) => route.path === "/api/items/:id");
    if (!itemRoute) throw new Error("Expected the items operation in the route inventory");
    expect(itemRoute).toMatchObject({ calls: 1 });
    expect(itemRoute.detailUrl).toBe("/_simulation/GET/api/items/%3Aid");
    const details = await (
      await fetch(`http://localhost:${listening.port}${itemRoute.detailUrl}`)
    ).json();
    expect(details).toHaveProperty("contract.source", "openapi");
    expect(details).toHaveProperty("contract.request.parameters.0.name", "id");
  });

  test("gives OpenAPI root routes precedence over the dashboard fallback", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Root API", version: "1" },
            paths: {
              "/": {
                get: {
                  operationId: "root",
                  responses: {
                    "200": {
                      description: "ok",
                      content: { "application/json": { example: { route: "api" } } },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({ root: () => ({ status: 200, json: { route: "api" } }) }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      const response = await fetch(`http://localhost:${listening.port}/`);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ route: "api" });
    } finally {
      await listening.ensureClose();
    }
  });

  test("uses explicit HEAD and plain OPTIONS operations while preserving CORS preflight", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Methods API", version: "1" },
            paths: {
              "/methods": {
                get: { operationId: "getMethod", responses: { "200": { description: "ok" } } },
                head: { operationId: "headMethod", responses: { "202": { description: "head" } } },
                options: {
                  operationId: "optionsMethod",
                  responses: { "202": { description: "options" } },
                },
              },
            },
          } as any,
          handlers: () => ({
            getMethod: () => ({ status: 200, json: { method: "get" } }),
            headMethod: () => ({ status: 202, json: { method: "head" } }),
            optionsMethod: () => ({ status: 202, json: { method: "options" } }),
          }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      const head = await fetch(`http://localhost:${listening.port}/methods`, { method: "HEAD" });
      expect(head.status).toBe(202);

      const options = await fetch(`http://localhost:${listening.port}/methods`, {
        method: "OPTIONS",
      });
      expect(options.status).toBe(202);

      const preflight = await fetch(`http://localhost:${listening.port}/methods`, {
        method: "OPTIONS",
        headers: {
          Origin: "http://example.test",
          "Access-Control-Request-Method": "GET",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");
    } finally {
      await listening.ensureClose();
    }
  });

  test("keeps legacy path matching and mock selection with Zod validation", async () => {
    const fixture = (example: unknown) => ({
      description: "example",
      content: { "application/json": { example } },
    });
    const parameter = (name: string) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    const server = await createFoundationSimulationServer({
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Compatibility", version: "1" },
            components: { examples: { named: { value: { referenced: true } } } },
            paths: {
              "/teams/{team}/members/{id}": {
                get: {
                  parameters: [parameter("team"), parameter("id")],
                  responses: { 200: fixture("generic") },
                },
              },
              "/teams/administrators/{kind}/{id}": {
                get: {
                  parameters: [parameter("kind"), parameter("id")],
                  responses: { 200: fixture("specific") },
                },
              },
              "/files/archive": { get: { responses: { 200: fixture("archive") } } },
              "/files/{name}": {
                head: {
                  parameters: [parameter("name")],
                  responses: { 202: fixture("head") },
                },
              },
              "/_simulation/info": {
                get: {
                  responses: {
                    404: fixture("missing"),
                    default: {
                      description: "example",
                      content: {
                        "application/json": {
                          examples: { named: { $ref: "#/components/examples/named" } },
                        },
                      },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({}),
        },
      ],
    })().listen(0);
    const request = (pathname: string, method = "GET") =>
      fetch(`http://localhost:${server.port}${pathname}`, { method });
    try {
      expect(await (await request("/teams/administrators/members/1///")).json()).toBe("specific");
      expect((await request("/Files/archive")).status).toBe(404);
      expect((await request("/files/archive", "HEAD")).status).toBe(202);
      expect((await request("/teams/sales/members/1", "HEAD")).status).toBe(404);
      expect((await request("/files/archive", "OPTIONS")).status).toBe(204);
      const mock = await request("/_simulation/info");
      expect(mock.status).toBe(200);
      expect(await mock.json()).toEqual({ referenced: true });
      const invalid = await request("/_simulation/info?extra=1");
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toMatchObject({ err: [{ path: ["query", "extra"] }] });
    } finally {
      await server.ensureClose();
    }
  });

  test("restores response methods on handler fallthrough and rejects malformed JSON", async () => {
    const onEnd = vi.fn();
    const operation = (operationId: string, contentType: string, type: string) => ({
      operationId,
      responses: { 200: { description: "ok", content: { [contentType]: { schema: { type } } } } },
    });
    const document = (paths: Record<string, unknown>) =>
      ({
        openapi: "3.1.0",
        info: { title: "Compatibility", version: "1" },
        paths,
      }) as any;
    const server = await createFoundationSimulationServer({
      openapi: [
        {
          document: document({
            "/skip": { get: operation("skip", "text/plain", "string") },
            "/broken": { get: operation("broken", "application/json", "string") },
          }),
          handlers: () => ({
            skip: (_parsed, _req, _res, next) => next(),
            broken: (_parsed, _req, res) => res.type("json").end("unquoted", "utf8", onEnd),
          }),
        },
        {
          document: document({
            "/skip": {
              get: {
                operationId: "second",
                responses: {
                  201: {
                    description: "Created",
                    content: { "application/json": { schema: { const: { second: true } } } },
                  },
                },
              },
            },
          }),
          handlers: () => ({}),
        },
        {
          document: document({
            "/skip/": { get: operation("third", "application/json", "integer") },
          }),
          handlers: () => ({}),
        },
      ],
    })().listen(0);
    try {
      const detail = await fetch(`http://localhost:${server.port}/_simulation/GET/skip`);
      expect(await detail.json()).toMatchObject({
        operationId: "skip",
        defaultStatus: 200,
        responseStatuses: [200],
        contract: { documentUrl: "/_simulation/specs/openapi-1" },
        fallbacks: [
          {
            operationId: "second",
            behavior: "oas-generated",
            defaultStatus: 201,
            responseStatuses: [201],
            contract: {
              source: "openapi",
              documentUrl: "/_simulation/specs/openapi-2",
              responses: { 201: { description: "Created" } },
            },
          },
          {
            operationId: "third",
            defaultStatus: 200,
            contract: { documentUrl: "/_simulation/specs/openapi-3" },
          },
        ],
      });
      const inventory = (await (
        await fetch(`http://localhost:${server.port}/_simulation/info`)
      ).json()) as RouteInventory;
      expect(inventory.routes.filter((route) => route.path === "/skip")).toMatchObject([
        { operationId: "skip", detailUrl: "/_simulation/GET/skip", fallbackCount: 2 },
      ]);
      expect(inventory.routes.find((route) => route.path === "/broken")).not.toHaveProperty(
        "fallbackCount",
      );
      const fallback = await fetch(`http://localhost:${server.port}/skip//`);
      expect(fallback.status).toBe(201);
      expect(await fallback.json()).toEqual({ second: true });
      const invalid = await fetch(`http://localhost:${server.port}/broken`);
      expect(invalid.status).toBe(502);
      expect(await invalid.json()).toMatchObject({
        err: [{ message: "Invalid JSON response body" }],
      });
      expect(onEnd).toHaveBeenCalledTimes(1);
    } finally {
      await server.ensureClose();
    }
  });

  test("maps quoted OpenAPI path parameter names and escapes literal Express syntax", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Parameter API", version: "1" },
            paths: {
              "/ids/{user-id}suffix+active": {
                get: {
                  operationId: "getUser",
                  parameters: [
                    { name: "user-id", in: "path", required: true, schema: { type: "string" } },
                  ],
                  responses: { "200": { description: "ok" } },
                },
              },
            },
          } as any,
          handlers: () => ({
            getUser: (parsed) => ({ status: 200, json: { id: parsed.params["user-id"] } }),
          }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      const response = await fetch(`http://localhost:${listening.port}/ids/alicesuffix+active`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ id: "alice" });
    } finally {
      await listening.ensureClose();
    }
  });

  test("advertises machine-readable simulation info from API responses", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Discovery API", version: "1.0.0" },
            paths: {
              "/simulation/info": {
                get: {
                  responses: {
                    200: {
                      description: "Simulated operation",
                      content: { "application/json": { example: { source: "api" } } },
                    },
                  },
                },
              },
              "/handled": {
                get: {
                  operationId: "handled",
                  responses: { "200": { description: "Handled" } },
                },
              },
              "/generated": {
                get: {
                  operationId: "generated",
                  responses: { "200": { description: "Generated" } },
                },
              },
              "/created": {
                get: {
                  operationId: "created",
                  responses: {
                    "201": {
                      description: "Created",
                      content: { "application/json": { example: { state: "created" } } },
                    },
                    "202": {
                      description: "Accepted",
                      content: { "application/json": { example: { state: "queued" } } },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({
            handled: () => ({ status: 200, json: { source: "handler" } }),
          }),
        },
      ],
    })();

    const listening = await server.listen(0);
    const baseUrl = `http://localhost:${listening.port}`;
    const expectedLink = '</_simulation/info>; rel="describedby"; type="application/json"';

    try {
      const apiResponse = await fetch(`${baseUrl}/handled`, {
        headers: { Origin: "http://localhost:4000" },
      });
      expect(apiResponse.headers.get("link")).toBe(expectedLink);
      expect(apiResponse.headers.get("access-control-expose-headers")).toContain("Link");
      expect(await apiResponse.json()).toEqual({ source: "handler" });
      const simulationApiResponse = await fetch(`${baseUrl}/simulation/info`);
      expect(await simulationApiResponse.json()).toEqual({ source: "api" });
      expect((await fetch(`${baseUrl}/simulation`)).status).toBe(404);

      const infoResponse = await fetch(`${baseUrl}/_simulation/info`);
      expect(infoResponse.headers.get("link")).toBe(expectedLink);
      const info = await infoResponse.json();
      expect(info).toMatchObject({
        version: 1,
        dashboard: "/_simulation",
        routes: expect.arrayContaining([
          expect.objectContaining({
            method: "GET",
            path: "/handled",
            detailUrl: "/_simulation/GET/handled",
            operationId: "handled",
            behavior: "handler-backed",
            validation: true,
          }),
          expect.objectContaining({
            method: "GET",
            path: "/generated",
            operationId: "generated",
            behavior: "oas-generated",
          }),
          expect.objectContaining({
            method: "GET",
            path: "/created",
            defaultStatus: 201,
            responseStatuses: [201, 202],
          }),
        ]),
      });

      const defaultGenerated = await fetch(`${baseUrl}/created`);
      expect(defaultGenerated.status).toBe(201);
      expect(await defaultGenerated.json()).toEqual({ state: "created" });

      await fetch(`${baseUrl}/_simulation`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ "get:/created": "202" }),
      });
      const selectedGenerated = await fetch(`${baseUrl}/created`);
      expect(selectedGenerated.status).toBe(202);
      expect(await selectedGenerated.json()).toEqual({ state: "queued" });
      await fetch(`${baseUrl}/_simulation`, {
        method: "POST",
        body: new URLSearchParams({ "get:/created": "418", "get:/unknown": "200" }),
      });
      expect((await fetch(`${baseUrl}/created`)).status).toBe(202);

      const operationResponse = await fetch(`${baseUrl}/_simulation/GET/handled`);
      const operationDetails = (await operationResponse.json()) as {
        contract: { documentUrl: string };
      };
      expect(operationDetails).toMatchObject({
        method: "GET",
        path: "/handled",
        contract: {
          source: "openapi",
          operationId: "handled",
          validation: true,
          request: { parameters: [] },
          documentUrl: "/_simulation/specs/openapi-1",
        },
      });

      const specResponse = await fetch(`${baseUrl}${operationDetails.contract.documentUrl}`);
      expect(await specResponse.json()).toMatchObject({ openapi: "3.1.0" });

      const dashboardResponse = await fetch(baseUrl);
      expect(await dashboardResponse.text()).toContain("/_simulation/info");
      const simulationDashboardResponse = await fetch(`${baseUrl}/_simulation`);
      expect(simulationDashboardResponse.status).toBe(200);
      expect(await simulationDashboardResponse.text()).toContain("/_simulation/info");
    } finally {
      await listening.ensureClose();
    }
  });

  test("serves the first registered route and exposes its declared Zod contract", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      extendRouter(router) {
        router.get(
          "/plain",
          (_req, _res, next) => next(),
          (_req, res) => res.json({ message: "hello" }),
        );
      },
      routeContracts: {
        "GET:/plain": {
          request: { query: z.object({ search: z.string().optional() }) },
          responses: {
            "200": {
              description: "A greeting",
              schema: z.object({ message: z.string() }),
              example: { message: "hello" },
            },
          },
        },
      },
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Shadowed API", version: "1" },
            paths: {
              "/plain": {
                get: {
                  operationId: "shadowed",
                  responses: { 202: { description: "Accepted" } },
                },
              },
            },
          },
          handlers: () => ({ shadowed: () => ({ status: 202, json: {} }) }),
        },
      ],
    })();

    const listening = await server.listen(0);
    const baseUrl = `http://localhost:${listening.port}`;
    try {
      const response = await fetch(`${baseUrl}/plain`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ message: "hello" });

      const info = (await (await fetch(`${baseUrl}/_simulation/info`)).json()) as RouteInventory;
      const routes = info.routes.filter((entry) => entry.path === "/plain");
      expect(routes).toHaveLength(1);
      const route = routes[0]!;
      expect(route).toMatchObject({
        method: "GET",
        detailUrl: "/_simulation/GET/plain",
        behavior: "handler-backed",
        responseStatuses: [200],
        fallbackCount: 1,
      });
      expect(route).not.toHaveProperty("operationId");

      const detail = (await (await fetch(`${baseUrl}${route.detailUrl}`)).json()) as {
        contract: unknown;
        fallbacks: unknown;
      };
      expect(detail.fallbacks).toMatchObject([
        {
          operationId: "shadowed",
          responseStatuses: [202],
          contract: { source: "openapi", documentUrl: "/_simulation/specs/openapi-1" },
        },
      ]);
      expect(detail.contract).toMatchObject({
        source: "zod",
        request: {
          query: {
            type: "object",
            properties: { search: { type: "string" } },
          },
        },
        responses: {
          "200": {
            description: "A greeting",
            contentType: "application/json",
            schema: {
              type: "object",
              properties: { message: { type: "string" } },
            },
            example: { message: "hello" },
          },
        },
      });
    } finally {
      await listening.ensureClose();
    }
  });

  test("accepts scalar JSON request bodies", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Scalar API", version: "1.0.0" },
            paths: {
              "/echo": {
                post: {
                  operationId: "echo",
                  requestBody: {
                    required: true,
                    content: { "application/json": { schema: { type: "string" } } },
                  },
                  responses: {
                    "200": {
                      description: "ok",
                      content: { "application/json": { schema: { type: "string" } } },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({
            echo: (parsed) => ({ status: 200, json: parsed.body }),
          }),
        },
      ],
    })();

    const listening = await server.listen(0);
    try {
      const response = await fetch(`http://localhost:${listening.port}/echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify("scalar"),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toBe("scalar");
    } finally {
      await listening.ensureClose();
    }
  });

  test("preserves JSON string request bodies without parsing them twice", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "String API", version: "1.0.0" },
            paths: {
              "/echo": {
                post: {
                  operationId: "echoString",
                  requestBody: {
                    required: true,
                    content: { "application/json": { schema: { type: "string" } } },
                  },
                  responses: { "200": { description: "ok" } },
                },
              },
            },
          } as any,
          handlers: () => ({ echoString: (parsed) => ({ status: 200, json: parsed.body }) }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      for (const value of ["42", "true", "null"]) {
        const response = await fetch(`http://localhost:${listening.port}/echo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toBe(value);
      }
    } finally {
      await listening.ensureClose();
    }
  });

  test("registers static routes before parameter routes and tolerates malformed cookies", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Routing API", version: "1.0.0" },
            paths: {
              "/items/{id}": {
                get: { operationId: "getItem", responses: { "200": { description: "ok" } } },
              },
              "/items/search": {
                get: { operationId: "searchItems", responses: { "200": { description: "ok" } } },
              },
            },
          } as any,
          handlers: () => ({
            getItem: () => ({ status: 200, json: { route: "parameter" } }),
            searchItems: () => ({ status: 200, json: { route: "static" } }),
          }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      const response = await fetch(`http://localhost:${listening.port}/items/search`, {
        headers: { Cookie: "unrelated=%ZZ" },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ route: "static" });
    } finally {
      await listening.ensureClose();
    }
  });

  test("validates direct end and plain-text send responses", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Response API", version: "1.0.0" },
            paths: {
              "/end": {
                get: {
                  operationId: "endResponse",
                  responses: {
                    "200": {
                      description: "ok",
                      content: {
                        "application/json": {
                          schema: {
                            type: "object",
                            required: ["ok"],
                            properties: { ok: { type: "boolean" } },
                          },
                        },
                      },
                    },
                  },
                },
              },
              "/text": {
                get: {
                  operationId: "textResponse",
                  responses: {
                    "200": {
                      description: "ok",
                      content: { "text/plain": { schema: { type: "string" } } },
                    },
                  },
                },
              },
              "/text-mock": {
                get: {
                  responses: {
                    "200": {
                      description: "text mock",
                      content: {
                        "text/plain": { schema: { type: "string" }, example: "plain mock" },
                      },
                    },
                  },
                },
              },
              "/json-send": {
                get: {
                  operationId: "jsonSend",
                  responses: {
                    "200": {
                      description: "json send",
                      content: {
                        "application/json": {
                          schema: {
                            type: "object",
                            required: ["ok"],
                            properties: { ok: { type: "boolean" } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          } as any,
          additionalOptions: { responseForUnhandledRoutes: "examples" },
          handlers: () => ({
            endResponse: (_parsed, _request, response) => {
              response
                .type("application/json")
                .end(Buffer.from(JSON.stringify({ ok: true })).toString("hex"), "hex");
            },
            textResponse: (_parsed, _request, response) => {
              response.send("plain text");
            },
            jsonSend: (_parsed, _request, response) => {
              response.type("json").send(JSON.stringify({ ok: true }));
            },
          }),
        },
      ],
    })();

    const listening = await server.listen(0);
    try {
      const jsonResponse = await fetch(`http://localhost:${listening.port}/end`);
      expect(jsonResponse.status).toBe(200);
      expect(await jsonResponse.json()).toEqual({ ok: true });

      const textResponse = await fetch(`http://localhost:${listening.port}/text`);
      expect(textResponse.status, await textResponse.clone().text()).toBe(200);
      expect(textResponse.headers.get("content-type")).toContain("text/plain");
      expect(await textResponse.text()).toBe("plain text");

      const textMock = await fetch(`http://localhost:${listening.port}/text-mock`);
      expect(textMock.status).toBe(200);
      expect(textMock.headers.get("content-type")).toContain("text/plain");
      expect(await textMock.text()).toBe("plain mock");

      const jsonSend = await fetch(`http://localhost:${listening.port}/json-send`);
      expect(jsonSend.status).toBe(200);
      expect(await jsonSend.json()).toEqual({ ok: true });
    } finally {
      await listening.ensureClose();
    }
  });

  test("validates false schemas and does not apply response defaults", async () => {
    const server = createFoundationSimulationServer({
      port: 0,
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Invalid Response API", version: "1.0.0" },
            paths: {
              "/false": {
                get: {
                  operationId: "falseSchema",
                  responses: {
                    "200": {
                      description: "never",
                      content: { "application/json": { schema: false } },
                    },
                  },
                },
              },
              "/default": {
                get: {
                  operationId: "missingCount",
                  responses: {
                    "200": {
                      description: "count required",
                      content: {
                        "application/json": {
                          schema: {
                            type: "object",
                            required: ["count"],
                            properties: { count: { type: "integer", default: 1 } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          } as any,
          handlers: () => ({
            falseSchema: () => ({ status: 200, json: { value: true } }),
            missingCount: () => ({ status: 200, json: {} }),
          }),
        },
      ],
    })();
    const listening = await server.listen(0);
    try {
      const falseResponse = await fetch(`http://localhost:${listening.port}/false`);
      expect(falseResponse.status).toBe(502);

      const defaultResponse = await fetch(`http://localhost:${listening.port}/default`);
      expect(defaultResponse.status).toBe(502);
    } finally {
      await listening.ensureClose();
    }
  });

  test("generates literal TypeScript from the configured runtime document", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "simulacrum-openapi-"));
    const outputPath = path.join(directory, "generated.ts");
    const server = createFoundationSimulationServer({
      openapi: [{ document: typedOpenApiDocument as any, handlers: () => ({}) }],
    })();

    try {
      await server.generateTypes({ outputPath });
      const generated = await readFile(outputPath, "utf8");
      expect(generated).toContain("export const openapiDocument = {");
      expect(generated).toMatch(/OpenAPI fingerprint: [a-f0-9]{64}/);
      expect(generated).toContain("as const;");
      expect(generated).toContain("#/components/schemas/Pet");
      await writeFile(
        outputPath,
        generated.replace("export const openapiDocument", "export const openapiDocumenT"),
      );
      await server.generateTypes({ outputPath, skipIfUnchanged: true });
      expect(await readFile(outputPath, "utf8")).toBe(generated);
      await writeFile(outputPath, generated.split("\n").slice(0, 2).join("\n") + "\n");
      await server.generateTypes({ outputPath, skipIfUnchanged: true });
      expect(await readFile(outputPath, "utf8")).toBe(generated);
      await generateOpenApiTypes({ ["__proto__"]: { type: "string" } }, { outputPath });
      const { openapiDocument } = await import(outputPath);
      expect(Object.hasOwn(openapiDocument, "__proto__")).toBe(true);
      expect(openapiDocument.__proto__).toEqual({ type: "string" });
      await writeFile(outputPath, generated);

      await appendFile(outputPath, "\n// preserve this marker when the document is unchanged\n");
      await server.generateTypes({
        outputPath,
        skipIfUnchanged: true,
      });
      expect(await readFile(outputPath, "utf8")).toContain("preserve this marker");
      await server.generateTypes({ outputPath, exportName: "renamed", skipIfUnchanged: true });
      expect(await readFile(outputPath, "utf8")).toContain("export const renamed =");
      await expect(
        generateOpenApiTypes(typedOpenApiDocument, { outputPath, exportName: "class" }),
      ).rejects.toThrow("Invalid generated OpenAPI export name");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([true, false])(
    "rejects aliased output paths when their parent exists: %s",
    async (parentExists) => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "simulacrum-duplicate-types-"));
      const outputPath = path.join(directory, "real", "nested", "generated.ts");
      const alias = path.join(directory, "alias", "nested", "generated.ts");
      const simulator = createFoundationSimulationServer({
        openapi: [outputPath, alias].map((destination) => ({
          document: typedOpenApiDocument as any,
          handlers: () => ({}),
          additionalOptions: { generateTypes: { outputPath: destination } },
        })),
      })();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        if (parentExists) await mkdir(path.join(directory, "real"));
        await symlink(path.join(directory, "real"), path.join(directory, "alias"), "dir");
        await expect(simulator.generateTypes({ outputPath: [outputPath, alias] })).rejects.toThrow(
          /Duplicate/,
        );
        const listening = await simulator.listen(0);
        expect(listening.server.listening).toBe(true);
        await listening.ensureClose();
        expect(error).toHaveBeenCalledWith(
          "Unable to generate OpenAPI types",
          expect.objectContaining({
            message: expect.stringContaining("Duplicate OpenAPI type output path"),
          }),
        );
        await expect(readFile(outputPath)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        error.mockRestore();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test.each(["missing", "stale"])("refreshes %s types after the listener starts", async (state) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "simulacrum-openapi-startup-"));
    const outputPath = path.join(directory, "generated.ts");
    const readPaths = vi.fn(() => ({
      "/fragment": { get: { responses: { 200: { description: "OK" } } } },
    }));
    const fragment = {
      get paths() {
        return readPaths();
      },
    };
    const simulator = createFoundationSimulationServer({
      openapi: [
        {
          document: [typedOpenApiDocument as any, fragment],
          handlers: () => ({}),
          additionalOptions: { generateTypes: { outputPath } },
        },
      ],
    })();

    const mergeReads = readPaths.mock.calls.length;
    expect(mergeReads).toBeGreaterThan(0);
    try {
      if (state === "stale") await generateOpenApiTypes(typedOpenApiDocument, { outputPath });
      const listening = await simulator.listen(0);
      try {
        if (state === "missing") expect(existsSync(outputPath)).toBe(false);
        else expect(readFileSync(outputPath, "utf8")).not.toContain('"/fragment"');
        const spec = await fetch(`http://127.0.0.1:${listening.port}/_simulation/specs/openapi-1`);
        expect(await spec.json()).toMatchObject({
          paths: { ...typedOpenApiDocument.paths, ...readPaths.mock.results[0]?.value },
        });
      } finally {
        await listening.ensureClose();
      }
      const generated = await readFile(outputPath, "utf8");
      expect(readPaths).toHaveBeenCalledTimes(mergeReads);
      expect(generated).toContain("as const;");
      expect(generated).toContain('"/fragment"');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
