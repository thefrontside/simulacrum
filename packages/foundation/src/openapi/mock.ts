import type { OpenApiDocument, Operation } from "./parser.ts";
import { createOpenApiRefResolver } from "./parser.ts";
import { defaultResponseStatus, selectResponse, selectResponseContent } from "./response.ts";
import { sampleOpenApiSchema } from "./mock-sampler.ts";

export function mockResponseForOperation(
  operation: Operation,
  document: OpenApiDocument,
  statusCode: number = defaultResponseStatus(operation),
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

  if (mediaType.entry.example !== undefined) {
    return { status: statusCode, mock: mediaType.entry.example, contentType: mediaType.mediaType };
  }

  if (mediaType.entry.examples) {
    const resolveRef = operation.resolveRef ?? createOpenApiRefResolver(document);
    for (const example of Object.values(mediaType.entry.examples)) {
      const value = resolveExample(example, resolveRef);
      if (value !== undefined) {
        return { status: statusCode, mock: value, contentType: mediaType.mediaType };
      }
    }
  }

  if (mediaType.entry.schema !== undefined) {
    const mock = sampleOpenApiSchema(mediaType.entry.schema, document);
    return { status: statusCode, mock, contentType: mediaType.mediaType };
  }

  return { status: statusCode, mock: {}, contentType: mediaType.mediaType };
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
