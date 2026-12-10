import type { OpenApiDocument, Operation } from "./parser.ts";
import { createOpenApiRefResolver } from "./parser.ts";
import { defaultResponseStatus, selectResponse, selectResponseContent } from "./response.ts";
import { sampleOpenApiSchema, type MockSchemaOptions } from "./mock-sampler.ts";

export function mockResponseForOperation(
  operation: Operation,
  document: OpenApiDocument,
  statusCode: number = defaultResponseStatus(operation),
  options: MockSchemaOptions = {},
): { status: number; mock: unknown; contentType?: string } {
  const selectedResponse = selectResponse(operation, statusCode);
  const responseObj = selectedResponse?.response;

  if (!responseObj) {
    return { status: statusCode, mock: {} };
  }

  const mediaType = selectResponseContent(responseObj);
  if (!mediaType) {
    return { status: statusCode, mock: {} };
  }

  const resolveRef = operation.resolveRef ?? createOpenApiRefResolver(document);
  const examples = responseExamples(mediaType.entry, resolveRef);
  if (mediaType.entry.schema === undefined) {
    const example = examples.next();
    return { status: statusCode, mock: example.done ? {} : example.value, contentType: mediaType.mediaType };
  }

  try {
    const mock = sampleOpenApiSchema(mediaType.entry.schema, resolveRef, examples, options);
    return { status: statusCode, mock, contentType: mediaType.mediaType };
  } catch (error) {
    const route = `${operation.method.toUpperCase()} ${operation.path}`;
    const name = operation.operationId ? ` (${operation.operationId})` : "";
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${route}${name} response ${statusCode}: ${detail}`, { cause: error });
  }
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
