import type { Faker } from "@faker-js/faker";
import { createOpenApiSchemaConverter } from "./schema/convert.ts";
import type { OpenApiDocument } from "./document.ts";
import type { Operation } from "./parser.ts";
import { createOpenApiRefResolver, resolveObjectReference } from "./references.ts";
import { isJsonMediaType, normalizeMediaType, streamingFeature } from "./media.ts";
import { defaultResponseStatus, selectResponse, selectResponseContent } from "./response.ts";
import { createSchemaSampler, type MockSchemaOptions, type PathParams } from "./mock-sampler.ts";
import { decodeFormValue } from "./wire/body.ts";

type MockExample = { mock: unknown; serialized?: string };
type MockResponse = MockExample & { status: number; contentType?: string };
type MockResponseBuilder = (params: PathParams) => MockResponse;
export type OpenApiUnhandledResponsePreference = "generated" | "examples";
type MockOptions = MockSchemaOptions & {
  responseForUnhandledRoutes?: OpenApiUnhandledResponsePreference;
};

export function createMockResponseGenerator(
  faker: Faker,
  operation: Operation,
  document: OpenApiDocument,
  options: MockOptions = {},
) {
  const preferExamples = options.responseForUnhandledRoutes === "examples";
  const responses = new Map<number, MockResponseBuilder | Error>();

  return (
    statusCode: number = defaultResponseStatus(operation),
    params: PathParams = {},
  ): MockResponse => {
    let build = responses.get(statusCode);
    if (build === undefined) {
      try {
        build = prepareMockResponse(
          faker,
          operation,
          document,
          statusCode,
          options,
          preferExamples,
        );
      } catch (error) {
        build = error instanceof Error ? error : new Error(String(error));
      }
      responses.set(statusCode, build);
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
  faker: Faker,
  operation: Operation,
  document: OpenApiDocument,
  statusCode: number,
  options: MockSchemaOptions,
  preferExamples: boolean,
): MockResponseBuilder {
  const mediaType = selectResponseContent(selectResponse(operation, statusCode));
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
  const sampler = validator
    ? createSchemaSampler(faker, entry.schema, resolveRef, convert, {
        ...schemaOptions,
        useExamplesAndDefaults: preferExamples,
      })
    : undefined;

  function responseFor(example: MockExample): MockResponse {
    const serialized =
      example.serialized ?? serializeMock(example.mock, contentType, entry.encoding);
    if (
      validator &&
      normalizeMediaType(contentType) === "application/x-www-form-urlencoded" &&
      serialized !== undefined &&
      !validator.safeParse(decodeFormValue(serialized, mediaType!, resolveRef, example.mock))
        .success
    ) {
      throw new Error("Serialized form response does not satisfy its schema");
    }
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
        if (
          validator &&
          !isJsonMediaType(contentType) &&
          example.serialized !== undefined &&
          !validator.safeParse(example.serialized).success
        ) {
          // If the serialized representation is not itself accepted by the
          // schema (as with form-encoded objects), derive it from dataValue.
          return responseFor({ mock: example.mock });
        }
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
  if (normalized === "image/*") return "image/png";
  if (normalized === "audio/*") return "audio/mpeg";
  if (normalized === "video/*") return "video/mp4";
  if (normalized === "font/*") return "font/woff";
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
    const form: string[] = [];
    const encodeComponent = (value: string) =>
      new URLSearchParams([["", value]]).toString().slice(1);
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
      if (rule?.explode === false) {
        form.push(`${encodeComponent(name)}=${values.map(encodeComponent).join(",")}`);
      } else {
        for (const item of values) {
          form.push(`${encodeComponent(name)}=${encodeComponent(item)}`);
        }
      }
    }
    return form.join("&");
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
