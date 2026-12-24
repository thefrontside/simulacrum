import { expect, expectTypeOf, test, vi } from "vitest";
import { METHODS } from "node:http";
import {
  createFoundationSimulationServer,
  type Document,
  type OpenApiDocument,
  type OpenApiHandlersFor,
} from "../src/index.ts";
import { buildRequestValidators, parseOpenApiSpec } from "../src/openapi/index.ts";
import type { OpenApiResponseFor } from "../src/openapi/static-types.ts";

const info = { title: "Version tests", version: "1" };
const integer = { type: "integer" } as const;
const body = (schema: object) => ({ content: { "application/json": { schema } } });
const versions = ["3.0.3", "3.1.0", "3.2.1"] as const;

test("routes three OpenAPI versions with independent validation and mock defaults", async ({
  onTestFinished,
}) => {
  const server = await createFoundationSimulationServer({
    openapi: versions.map((openapi) => {
      const legacy = openapi === "3.0.3";
      const schema = legacy
        ? { type: "integer", minimum: 1, exclusiveMinimum: true, nullable: true }
        : { type: ["integer", "null"], exclusiveMinimum: 1 };
      const document = {
        openapi,
        info,
        paths: {
          "/items/{id}": {
            get: {
              operationId: "getItem",
              parameters: [{ in: "path", name: "id", required: true, schema: integer }],
              responses: {
                200: { description: "OK", content: { "application/json": { schema: integer } } },
              },
            },
          },
          "/validate": {
            post: {
              operationId: "validate",
              requestBody: { required: true, ...body(schema) },
              responses: { 200: { description: "OK", ...body(schema) } },
            },
          },
          "/example": {
            get: {
              responses: {
                200: {
                  description: "OK",
                  content: { "application/json": { schema: integer, example: 27 } },
                },
              },
            },
          },
        },
      } as const;
      const handlers: OpenApiHandlersFor<typeof document> = {
        getItem: ({ params }) => {
          expectTypeOf(params.id).toEqualTypeOf<number>();
          return { status: 200, json: params.id };
        },
        validate: ({ body }) => ({ status: 200, json: body }),
      };
      return {
        document: document as Document,
        apiRoot: "/v" + openapi,
        handlers: () => handlers,
        additionalOptions: { responseForUnhandledRoutes: "examples" as const },
      };
    }),
  })().listen(0);
  onTestFinished(() => server.ensureClose());
  for (const version of versions) {
    const url = `http://127.0.0.1:${server.port}/v${version}`;
    expect(await (await fetch(url + "/items/42")).json()).toBe(42);
    expect((await fetch(url + "/items/bad")).status).toBe(400);
    expect(await (await fetch(url + "/example")).json()).toBe(27);
    for (const [value, status] of [
      [null, 200],
      [1, 400],
      [2, 200],
    ]) {
      const response = await fetch(url + "/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
      expect(response.status).toBe(status);
    }
  }
});

const jsonContent = { "application/json": { $ref: "#/components/mediaTypes/Search" } } as const;
const document32 = {
  openapi: "3.2.1",
  $self: "https://example.test/api/openapi.json",
  info,
  tags: [
    { name: "search", summary: "Find records", parent: "records", kind: "nav" },
    { name: "records" },
  ],
  components: {
    schemas: {
      Search: { type: "object", required: ["limit"], properties: { limit: integer } },
    },
    examples: {
      bad: { serializedValue: '{"limit":"bad"}' },
      good: { serializedValue: '{ "limit": 4 }' },
    },
    mediaTypes: {
      Search: {
        schema: { $ref: "https://example.test/api/openapi.json#/components/schemas/Search" },
        examples: {
          broken: { serializedValue: "{" },
          bad: { $ref: "#/components/examples/bad" },
          good: { $ref: "#/components/examples/good" },
        },
      },
    },
  },
  paths: {
    "/search": {
      query: {
        operationId: "find",
        summary: "Search",
        tags: ["search"],
        requestBody: {
          required: true,
          content: {
            ...jsonContent,
            "text/plain": { schema: { type: "string" } },
          },
        },
        responses: {
          200: {
            content: {
              ...jsonContent,
              "text/plain": { schema: { type: "string" } },
            },
          },
        },
      },
      additionalOperations: {
        REPORT: {
          operationId: "report",
          parameters: [
            { name: "filters", in: "querystring", required: true, content: jsonContent },
          ],
          responses: { 200: { content: jsonContent } },
        },
      },
      get: { responses: { 200: { content: jsonContent } } },
    },
    "/data": {
      get: {
        responses: {
          200: {
            content: {
              "application/json": {
                schema: integer,
                examples: { invalid: { dataValue: "wrong" }, valid: { dataValue: 8 } },
              },
            },
          },
        },
      },
    },
    "/form": {
      get: {
        operationId: "form",
        parameters: [
          {
            name: "filters",
            in: "querystring",
            required: true,
            content: {
              "application/x-www-form-urlencoded": {
                schema: {
                  type: "object",
                  required: ["ids", "term"],
                  properties: {
                    ids: { type: "array", items: integer },
                    term: { type: "string" },
                  },
                },
              },
            },
          },
        ],
        responses: { 200: { content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
} as const satisfies OpenApiDocument;

test("infers handler types for QUERY and additional operations with reusable media types", () => {
  type Handlers = Required<OpenApiHandlersFor<typeof document32>>;
  expectTypeOf<Parameters<Handlers["find"]>[0]["body"]>().toEqualTypeOf<
    { readonly limit: number } | string
  >();
  type FindResponse = Extract<OpenApiResponseFor<typeof document32, "find">, { status: 200 }>;
  expectTypeOf<FindResponse["json"]>().toEqualTypeOf<{ readonly limit: number }>();
  expectTypeOf<Parameters<Handlers["report"]>[0]["query"]>().toEqualTypeOf<{
    filters: { readonly limit: number };
  }>();
  type ReportResponse = Extract<Awaited<ReturnType<Handlers["report"]>>, { status: number }>;
  expectTypeOf<ReportResponse>().toEqualTypeOf<{
    status: 200;
    json: { readonly limit: number };
  }>();
  expectTypeOf<keyof Handlers>().toEqualTypeOf<"find" | "report" | "form">();
});

test("dispatches 3.2 methods and exposes the operation, tags and original document", async ({
  onTestFinished,
}) => {
  const handlers: OpenApiHandlersFor<typeof document32> = {
    find: ({ body }) =>
      typeof body === "string" ? { status: 200, json: { limit: 0 } } : { status: 200, json: body },
    report: ({ query }, _req, _res, _next, route) => {
      expectTypeOf(route.method).not.toEqualTypeOf<string>();
      expectTypeOf<"query" | "get" | "REPORT" | "propfind">().toExtend<typeof route.method>();
      expectTypeOf<"geet" | "use" | "route">().not.toExtend<typeof route.method>();
      expect(route.method).toBe("REPORT");
      return { status: 200, json: query.filters };
    },
    form: ({ query }) => ({ status: 200, json: query.filters }),
  };
  const server = await createFoundationSimulationServer({
    openapi: [
      {
        document: document32,
        handlers: () => handlers,
        additionalOptions: { responseForUnhandledRoutes: "examples" },
      },
    ],
  })().listen(0);
  onTestFinished(() => server.ensureClose());
  const base = `http://127.0.0.1:${server.port}`;
  const request = (path: string, init?: RequestInit) => fetch(base + path, init);
  const getJson = async (path: string) => (await request(path)).json();
  if (METHODS.includes("QUERY")) {
    const query = (limit: unknown) =>
      request("/search", {
        method: "QUERY",
        body: JSON.stringify({ limit }),
        headers: { "content-type": "application/json" },
      });
    expect(await (await query(12)).json()).toEqual({ limit: 12 });
    expect((await query("12")).status).toBe(400);
    expect(await getJson("/_simulation/QUERY/search")).toMatchObject({
      contract: { operation: { tags: ["search"], summary: "Search" } },
    });
  }
  const report = (raw: string) => request("/search?" + raw, { method: "REPORT" });
  expect(await (await report(encodeURIComponent('{"limit":11}'))).json()).toEqual({ limit: 11 });
  for (const raw of ["", "%ZZ", "bad", encodeURIComponent('{"limit":"11"}')]) {
    expect((await report(raw)).status).toBe(400);
  }
  expect(await getJson("/form?term=a+%2B+b&ids=2&ids=4")).toEqual({ term: "a + b", ids: [2, 4] });
  expect(await getJson("/form?term=one&ids=3")).toEqual({ term: "one", ids: [3] });
  expect((await request("/form?term=one&ids=bad")).status).toBe(400);
  expect(await (await request("/search")).text()).toBe('{ "limit": 4 }');
  expect(await getJson("/data")).toBe(8);
  expect(await getJson("/_simulation/info")).toMatchObject({
    routes: expect.arrayContaining([
      expect.objectContaining({ method: "REPORT", detailUrl: "/_simulation/REPORT/search" }),
    ]),
  });
  expect(await getJson("/_simulation/REPORT/search")).toMatchObject({
    contract: { operation: { method: "REPORT", operationId: "report" } },
  });
  expect(await getJson("/_simulation/specs/openapi-1")).toEqual(document32);
});

test("keeps version-specific keywords local to each document", () => {
  const paths = {
    "/version": { query: {}, additionalOperations: { REPORT: {} } },
  };
  for (const openapi of ["3.0.3", "3.1.0"]) {
    expect(parseOpenApiSpec({ openapi, paths }).routes.size).toBe(0);
  }
  for (const openapi of versions) {
    const schema = { type: "integer", nullable: true, minimum: 1, exclusiveMinimum: true };
    const { routes } = parseOpenApiSpec({
      openapi,
      paths: { "/limit": { post: { requestBody: body(schema), responses: {} } } },
    });
    const validators = buildRequestValidators(routes.get("post:/limit")!.operation);
    const accepts = (value: unknown) =>
      validators.safeParse({
        params: {},
        query: {},
        headers: {},
        cookies: {},
        body: value,
        contentType: "application/json",
      }).success;
    expect(accepts(null)).toBe(openapi === "3.0.3");
    expect(accepts(1)).toBe(openapi !== "3.0.3");
  }
  expect(() =>
    createFoundationSimulationServer({
      openapi: [
        {
          document: [{ openapi: "3.0.3" }, { openapi: "3.2.1" }],
          handlers: () => ({}),
        },
      ],
    })(),
  ).toThrow(/separate openapi entries/);
});

test("warns for unsupported case-sensitive methods and rejects misplaced fixed methods", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const spec = parseOpenApiSpec({
      openapi: "3.2.0",
      paths: {
        "/items": { additionalOperations: { report: {}, Get: {}, CustomVerb: {}, REPORT: {} } },
      },
    });
    expect(spec.version).toBe("3.2");
    expect([...spec.routes.keys()]).toEqual(["REPORT:/items"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("report /items"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Get /items"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("CustomVerb /items"));
  } finally {
    warn.mockRestore();
  }
  expect(() =>
    parseOpenApiSpec({
      openapi: "3.2.0",
      paths: { "/items": { additionalOperations: { GET: {} } } },
    }),
  ).toThrow(/must declare GET using the fixed operation field/);
});

test("rejects conflicting query parameters during listen", async ({ onTestFinished }) => {
  const simulator = createFoundationSimulationServer({
    openapi: [
      {
        document: {
          openapi: "3.2.0",
          info,
          paths: {
            "/items": {
              parameters: [{ in: "query", name: "id", schema: integer }],
              get: { parameters: [{ name: "all", in: "querystring", content: jsonContent }] },
            },
          },
          components: document32.components,
        },
        handlers: () => ({}),
      },
    ],
  })();
  const listening = simulator.listen(0);
  onTestFinished(async () => {
    const server = await listening.catch(() => undefined);
    await server?.ensureClose();
  });
  await expect(listening).rejects.toThrow(/GET \/items.*querystring.*query/);
});

test("rejects duplicate querystring declarations while allowing operation overrides", () => {
  const parameter = { in: "querystring", name: "all", content: body(integer).content };
  const document = (path: Record<string, unknown>) => ({
    openapi: "3.2.0",
    paths: { "/items": path },
  });
  for (const path of [
    { parameters: [parameter, parameter], get: {} },
    { get: { parameters: [parameter, parameter] } },
  ]) {
    expect(() => parseOpenApiSpec(document(path))).toThrow(/duplicate querystring parameter 'all'/);
  }
  const spec = parseOpenApiSpec(
    document({
      parameters: [parameter],
      get: { parameters: [{ ...parameter, required: true }] },
    }),
  );
  expect(spec.routes.get("get:/items")?.operation.parameters).toEqual([
    { ...parameter, required: true },
  ]);
});

test("accepts OpenAPI 3.2 header examples in each header position", () => {
  const document = {
    openapi: "3.2.1",
    info,
    components: {
      headers: { "X-Token": { examples: { sample: { serializedValue: "token" } } } },
      responses: {
        Ok: { headers: { "X-Count": { examples: { sample: { dataValue: 3 } } } } },
      },
      requestBodies: {
        Upload: {
          content: {
            "multipart/form-data": {
              encoding: {
                file: { headers: { "X-Part": { examples: { sample: { dataValue: true } } } } },
              },
            },
          },
        },
      },
    },
  } satisfies OpenApiDocument;
  expect(document.components.headers["X-Token"].examples.sample.serializedValue).toBe("token");
});

test("keeps referenced path fields and uses the first declaration of a trailing-slash alias", async ({
  onTestFinished,
}) => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warning.mockRestore());
  const server = await createFoundationSimulationServer({
    openapi: [
      {
        document: {
          openapi: "3.2.1",
          info,
          components: {
            pathItems: { Items: { get: { operationId: "list", responses: { 200: {} } } } },
          },
          paths: {
            "/items": {
              $ref: "#/components/pathItems/Items",
              post: { operationId: "add", responses: { 201: {} } },
            },
            "/items/": { get: { operationId: "slash", responses: { 202: {} } } },
          },
        },
        handlers: () => ({
          list: () => ({ status: 200, json: { operation: "list" } }),
          add: () => ({ status: 201, json: { operation: "add" } }),
          slash: () => ({ status: 202, json: { operation: "slash" } }),
        }),
      },
    ],
  })().listen(0);
  onTestFinished(() => server.ensureClose());
  const base = `http://127.0.0.1:${server.port}`;
  for (const path of ["/items", "/items/"]) {
    expect(await (await fetch(base + path)).json()).toEqual({ operation: "list" });
    expect((await fetch(base + path, { method: "POST" })).status).toBe(201);
  }
  const inventory = await (await fetch(base + "/_simulation/info")).json();
  expect(inventory).toMatchObject({
    routes: [
      { path: "/items", operationId: "list" },
      { path: "/items", operationId: "add" },
    ],
  });
  expect(warning).toHaveBeenCalledWith(expect.stringContaining("Skipping duplicate GET /items/"));
});

test("sends form mocks and uses concrete media types for response ranges", async ({
  onTestFinished,
}) => {
  const schema = { const: { count: 7, words: ["a b", "+"] } } as const;
  const server = await createFoundationSimulationServer({
    openapi: [
      {
        document: {
          openapi: "3.2.1",
          info,
          paths: {
            "/form": {
              get: {
                responses: {
                  200: {
                    content: {
                      "application/x-www-form-urlencoded": {
                        schema,
                        examples: {
                          form: {
                            dataValue: schema.const,
                            serializedValue: "count=999&words=wrong",
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            "/range": { get: { responses: { 200: { content: { "application/*": { schema } } } } } },
            "/comma": {
              get: {
                responses: {
                  200: {
                    content: {
                      "application/x-www-form-urlencoded": {
                        schema: {
                          type: "object",
                          required: ["tags"],
                          properties: {
                            tags: {
                              type: "array",
                              minItems: 1,
                              maxItems: 1,
                              items: { type: "string" },
                            },
                          },
                        },
                        encoding: { tags: { explode: false } },
                        examples: { comma: { dataValue: { tags: ["a,b"] } } },
                      },
                    },
                  },
                },
              },
            },
            "/xml": {
              get: {
                responses: {
                  200: {
                    content: {
                      "application/xml": {
                        schema: { type: "string", pattern: "^<root>.*</root>$" },
                        examples: {
                          xml: {
                            dataValue: "<root>source</root>",
                            serializedValue: "<root>wire</root>",
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            "/unsupported": {
              get: {
                responses: {
                  200: {
                    content: {
                      "image/*": { schema: { type: "string", const: "pixels" } },
                    },
                  },
                },
              },
            },
          },
        },
        handlers: () => ({}),
        additionalOptions: { responseForUnhandledRoutes: "examples" },
      },
    ],
  })().listen(0);
  onTestFinished(() => server.ensureClose());
  const base = `http://127.0.0.1:${server.port}`;
  const form = await fetch(base + "/form");
  expect(form.headers.get("content-type")).toContain("application/x-www-form-urlencoded");
  expect(await form.text()).toBe("count=7&words=a+b&words=%2B");
  const comma = await fetch(base + "/comma");
  expect(comma.status).toBe(200);
  expect(await comma.text()).toBe("tags=a%2Cb");
  const xml = await fetch(base + "/xml");
  expect(xml.status).toBe(200);
  expect(xml.headers.get("content-type")).toContain("application/xml");
  expect(await xml.text()).toBe("<root>wire</root>");
  const json = await fetch(base + "/range");
  expect(json.headers.get("content-type")).toContain("application/json");
  expect(await json.json()).toEqual(schema.const);
  const unsupported = await fetch(base + "/unsupported");
  expect(unsupported.status).toBe(200);
  expect(unsupported.headers.get("content-type")).toContain("image/png");
  expect(await unsupported.text()).toBe("pixels");
});

test("requires streaming bodies and honors the actual content type under media ranges", async ({
  onTestFinished,
}) => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warning.mockRestore());
  const doc: OpenApiDocument = {
    openapi: "3.2.1",
    info,
    paths: {
      "/stream": {
        post: {
          operationId: "stream",
          requestBody: { required: true, content: { "application/*": { schema: false } } },
          responses: { 200: { content: { "application/*": { schema: false } } } },
        },
      },
    },
  };
  const simulator = await createFoundationSimulationServer({
    openapi: [
      {
        document: doc,
        handlers: () => ({
          stream: (_parsed, _req, res) => res.type("application/x-ndjson").end('{"done":true}\n'),
        }),
      },
    ],
  })().listen(0);
  onTestFinished(() => simulator.ensureClose());
  const url = `http://127.0.0.1:${simulator.port}/stream`;
  const headers = { "Content-Type": "application/x-ndjson" };
  const missing = await fetch(url, { method: "POST", headers });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({
    err: [{ message: "Request body is required", path: ["body"] }],
  });
  const streamed = await fetch(url, { method: "POST", headers, body: '{"input":1}\n' });
  expect(streamed.status).toBe(200);
  expect(await streamed.text()).toBe('{"done":true}\n');
  expect(warning).toHaveBeenCalledWith(expect.stringContaining("application/x-ndjson"));
});

test("diagnoses unsupported item schemas while allowing custom streaming responses", async ({
  onTestFinished,
}) => {
  const responses = {
    200: { content: { "text/event-stream": { itemSchema: { type: "string" } } } },
  };
  const server = await createFoundationSimulationServer({
    openapi: [
      {
        document: {
          openapi: "3.2.0",
          info,
          paths: {
            "/stream": { get: { operationId: "stream", responses } },
            "/buffered": { get: { operationId: "buffered", responses } },
            "/automatic": { get: { operationId: "automatic", responses } },
          },
        },
        handlers: () => ({
          buffered: (_parsed, _req, res) => res.type("text/event-stream").end("data: done\n\n"),
          stream: (_parsed, _req, res) => {
            res.type("text/event-stream");
            res.write("data: hello\n\n");
            res.end();
          },
        }),
      },
    ],
  })().listen(0);
  onTestFinished(() => server.ensureClose());
  const base = `http://127.0.0.1:${server.port}`;
  expect(await (await fetch(base + "/stream")).text()).toBe("data: hello\n\n");
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await (await fetch(base + "/buffered")).text()).toBe("data: done\n\n");
    expect(warning).toHaveBeenCalledWith(
      expect.stringMatching(/GET \/buffered.*text\/event-stream.*itemSchema/),
    );
  } finally {
    warning.mockRestore();
  }
  const automatic = await fetch(base + "/automatic");
  expect(automatic.status).toBe(500);
  expect(await automatic.json()).toMatchObject({
    error: expect.stringMatching(/automatic.*text\/event-stream.*itemSchema/),
  });
});
