import { createOpenApiSchemaConverter } from "./schema.ts";
import type { OpenApiDocument, Operation } from "./parser.ts";
import { createOpenApiRefResolver, resolveObjectReference } from "./parser.ts";
import {
  defaultResponseStatus,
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
  const { entry, mediaType: contentType } = mediaType;
  const validator = entry.schema === undefined ? undefined : convert(entry.schema);
  const preferExamples = preference === "examples";
  const sampler = validator
    ? createSchemaSampler(faker, entry.schema, resolveRef, convert, {
        ...schemaOptions,
        useExamplesAndDefaults: preferExamples,
      })
    : undefined;

  function findExample(): MockResponse | null {
    for (const example of responseExamples(
      entry,
      resolveRef,
      operation.version === "3.2" ? normalizeMediaType(contentType) : undefined,
    )) {
      if (!validator || validator.safeParse(example.mock).success) {
        return { status: statusCode, contentType, ...example };
      }
    }
    const hint = sampler?.example();
    return hint === undefined ? null : { status: statusCode, contentType, mock: hint };
  }

  let example: MockResponse | null | undefined;
  function getExample() {
    if (example === undefined) example = findExample();
    return example;
  }

  if (!sampler) return () => getExample() ?? { status: statusCode, contentType, mock: {} };

  return (params) => {
    if (preferExamples) {
      const example = getExample();
      if (example) return example;
    }
    try {
      return { status: statusCode, contentType, mock: sampler.sample(params) };
    } catch (error) {
      const example = getExample();
      if (example) return example;
      throw error;
    }
  };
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
      if (mediaType === "application/json" || mediaType.endsWith("+json")) {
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
