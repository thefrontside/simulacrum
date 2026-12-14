import type { OpenApiDocument, Operation } from "./parser.ts";
import { createOpenApiRefResolver } from "./parser.ts";
import { defaultResponseStatus, selectResponse, selectResponseContent } from "./response.ts";
import {
  createMockFaker,
  createSchemaSampler,
  type MockSchemaOptions,
  type PathParams,
} from "./mock-sampler.ts";

type MockResponse = { status: number; mock: unknown; contentType?: string };
type MockResponseBuilder = (params: PathParams) => MockResponse;

export function createMockResponseGenerator() {
  const faker = createMockFaker();
  const operations = new WeakMap<Operation, Map<number, MockResponseBuilder | Error>>();

  return (
    operation: Operation,
    document: OpenApiDocument,
    statusCode: number = defaultResponseStatus(operation),
    options: MockSchemaOptions = {},
    params: PathParams = {},
  ): MockResponse => {
    const responses = operations.get(operation) ?? new Map<number, MockResponseBuilder | Error>();
    let build = responses.get(statusCode);
    if (build === undefined) {
      try {
        build = prepareMockResponse(faker, operation, document, statusCode, options);
      } catch (error) {
        build = error instanceof Error ? error : new Error(String(error));
      }
      responses.set(statusCode, build);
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
): MockResponseBuilder {
  const mediaType = selectResponseContent(selectResponse(operation, statusCode)?.response);
  if (!mediaType) {
    return () => ({ status: statusCode, mock: {} });
  }

  const resolveRef = operation.resolveRef ?? createOpenApiRefResolver(document);
  const examples = responseExamples(mediaType.entry, resolveRef);
  if (mediaType.entry.schema === undefined) {
    const example = examples.next();
    return () => ({
      status: statusCode,
      mock: example.done ? {} : example.value,
      contentType: mediaType.mediaType,
    });
  }

  const sample = createSchemaSampler(faker, mediaType.entry.schema, resolveRef, examples, options);
  return (params) => ({
    status: statusCode,
    mock: sample(params),
    contentType: mediaType.mediaType,
  });
}

function* responseExamples(
  media: Record<string, any>,
  resolveRef: (ref: string) => unknown,
): Generator<unknown, void, unknown> {
  if (media.example !== undefined) yield media.example;
  for (const example of Object.values(media.examples ?? {})) {
    const value = resolveExample(example, resolveRef);
    if (value !== undefined) yield value;
  }
}

function resolveExample(example: unknown, resolveRef: (ref: string) => unknown): unknown {
  const seen = new Set<string>();
  while (example && typeof example === "object") {
    if (!("$ref" in example) || typeof example.$ref !== "string") {
      return "value" in example ? example.value : undefined;
    }
    if (seen.has(example.$ref)) return undefined;
    seen.add(example.$ref);
    example = resolveRef(example.$ref);
  }
  return undefined;
}
