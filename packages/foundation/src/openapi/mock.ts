import { createOpenApiSchemaConverter } from "./schema.ts";
import type { OpenApiDocument, Operation } from "./parser.ts";
import { createOpenApiRefResolver, resolveObjectReference } from "./parser.ts";
import {
  defaultResponseStatus,
  isJsonMediaType,
  selectResponse,
  selectResponseContent,
  streamingFeature,
  normalizeMediaType,
} from "./response.ts";
import {
  createMockFaker,
  createSchemaSampler,
  type MockSchemaOptions,
  type PathParams,
} from "./mock-sampler.ts";

type MockExample = { mock: unknown; serialized?: string };
type MockResponse = MockExample & { status: number; contentType?: string };
type MockResponseBuilder = (params: PathParams) => MockResponse;
export type OpenApiUnhandledResponsePreference = "generated" | "examples";
type MockOptions = MockSchemaOptions & {
  responseForUnhandledRoutes?: OpenApiUnhandledResponsePreference;
};

export function createMockResponseGenerator() {
  const faker = createMockFaker();
  const operations = new WeakMap<Operation, Map<string, MockResponseBuilder | Error>>();

  return (
    operation: Operation,
    document: OpenApiDocument,
    statusCode: number = defaultResponseStatus(operation),
    options: MockOptions = {},
    params: PathParams = {},
  ): MockResponse => {
    const responseForUnhandledRoutes = options.responseForUnhandledRoutes ?? "generated";
    const key = `${statusCode}:${responseForUnhandledRoutes}`;
    const responses = operations.get(operation) ?? new Map<string, MockResponseBuilder | Error>();
    let build = responses.get(key);
    if (build === undefined) {
      try {
        build = prepareMockResponse(
          faker,
          operation,
          document,
          statusCode,
          options,
          responseForUnhandledRoutes,
        );
      } catch (error) {
        build = error instanceof Error ? error : new Error(String(error));
      }
      responses.set(key, build);
      operations.set(operation, responses);
    }

    try {
      if (build instanceof Error) throw build;
      return build(params);
    } catch (error) {
      const route = `${operation.method.toUpperCase()} ${operation.path}`;
      const name = operation.operationId ? ` (${operation.operationId})` : "";
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${route}${name} response ${statusCode}: ${detail}`, { cause: error });
    }
  };
}

function prepareMockResponse(
  faker: ReturnType<typeof createMockFaker>,
  operation: Operation,
  document: OpenApiDocument,
  statusCode: number,
  options: MockSchemaOptions,
  preference: OpenApiUnhandledResponsePreference,
): MockResponseBuilder {
  const mediaType = selectResponseContent(selectResponse(operation, statusCode)?.response);
  if (!mediaType) {
    return () => ({ status: statusCode, mock: {} });
  }

  const unsupported = streamingFeature(operation, mediaType);
  if (unsupported) throw new Error(unsupported);
  const resolveRef = operation.resolveRef ?? createOpenApiRefResolver(document);
  const schemaOptions = { ...options, version: operation.version, baseUri: operation.baseUri };
  const convert = createOpenApiSchemaConverter({ ...schemaOptions, resolveRef, mode: "response" });
  const { entry } = mediaType;
  const contentType = concreteMockContentType(mediaType.mediaType);
  const validator = entry.schema === undefined ? undefined : convert(entry.schema);
  const preferExamples = preference === "examples";
  const sampler = validator
    ? createSchemaSampler(faker, entry.schema, resolveRef, convert, {
        ...schemaOptions,
        useExamplesAndDefaults: preferExamples,
      })
    : undefined;

  function responseFor(example: MockExample): MockResponse {
    const serialized =
      example.serialized ?? serializeMock(example.mock, contentType, entry.encoding);
    return {
      status: statusCode,
      contentType,
      mock: example.mock,
      ...(serialized !== undefined ? { serialized } : {}),
    };
  }

  function findExample(): MockResponse | null {
    for (const example of responseExamples(
      entry,
      resolveRef,
      operation.version === "3.2" ? normalizeMediaType(contentType) : undefined,
    )) {
      if (validator && !validator.safeParse(example.mock).success) continue;
      try {
        return responseFor(example);
      } catch {
        // Another example may provide a supported wire representation.
      }
    }
    const hint = sampler?.example();
    if (hint === undefined) return null;
    try {
      return responseFor({ mock: hint });
    } catch {
      return null;
    }
  }

  let example: MockResponse | null | undefined;
  function getExample() {
    if (example === undefined) example = findExample();
    return example;
  }

  if (!sampler) {
    return () =>
      getExample() ??
      (isJsonMediaType(contentType)
        ? responseFor({ mock: {} })
        : responseFor({ mock: "", serialized: "" }));
  }

  return (params) => {
    if (preferExamples) {
      const example = getExample();
      if (example) return example;
    }
    try {
      return responseFor({ mock: sampler.sample(params) });
    } catch (error) {
      const example = getExample();
      if (example) return example;
      throw error;
    }
  };
}

function concreteMockContentType(mediaType: string): string {
  const normalized = normalizeMediaType(mediaType);
  if (normalized === "*/*" || normalized === "application/*") return "application/json";
  if (normalized === "text/*") return "text/plain";
  if (!normalized || normalized.includes("*")) {
    throw new Error(`No supported concrete mock response type for ${mediaType}`);
  }
  return mediaType;
}

function serializeMock(
  value: unknown,
  contentType: string,
  encoding?: Record<string, { explode?: boolean; style?: string }>,
): string | undefined {
  if (isJsonMediaType(contentType)) return undefined;
  if (normalizeMediaType(contentType) === "application/x-www-form-urlencoded") {
    if (!value || typeof value !== "object" || Array.isArray(value) || Buffer.isBuffer(value)) {
      throw new Error("Form response mocks require an object or a serialized example");
    }
    const form = new URLSearchParams();
    for (const [name, field] of Object.entries(value)) {
      const values = (Array.isArray(field) ? field : [field]).map((item) => {
        if (item === null) return "";
        if (typeof item === "string" || typeof item === "number" || typeof item === "boolean")
          return String(item);
        throw new Error(`Cannot form-encode response field ${name}; use a serialized example`);
      });
      const rule = encoding?.[name];
      if (rule?.style && rule.style !== "form") {
        throw new Error(
          `Unsupported form encoding style for response field ${name}: ${rule.style}`,
        );
      }
      if (rule?.explode === false) form.append(name, values.join(","));
      else for (const item of values) form.append(name, item);
    }
    return form.toString();
  }
  if (typeof value === "string" || Buffer.isBuffer(value)) return undefined;
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return String(value);
  throw new Error(`Cannot serialize mock response as ${contentType}; use a serialized example`);
}

function* responseExamples(
  media: Record<string, any>,
  resolveRef: (ref: string) => unknown,
  mediaType: string | undefined,
): Generator<MockExample> {
  if (media.example !== undefined) yield { mock: media.example };
  for (const example of Object.values(media.examples ?? {})) {
    const resolved = resolveObjectReference(example, resolveRef);
    if (!resolved || typeof resolved !== "object") continue;
    if (
      mediaType &&
      "serializedValue" in resolved &&
      typeof resolved.serializedValue === "string"
    ) {
      const serialized = resolved.serializedValue;
      if (isJsonMediaType(mediaType)) {
        try {
          yield { mock: JSON.parse(serialized), serialized };
        } catch {
          // Skip malformed JSON and try the data value or the next example.
        }
      } else {
        yield { mock: "dataValue" in resolved ? resolved.dataValue : serialized, serialized };
      }
    }
    if (mediaType && "dataValue" in resolved) yield { mock: resolved.dataValue };
    if ("value" in resolved) yield { mock: resolved.value };
  }
}
