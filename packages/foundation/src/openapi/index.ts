export { openApiSchemaToZod } from "./schema.ts";
export type { OpenApiFormatValidator, OpenApiFormatValidators } from "./schema.ts";
export { parseOpenApiSpec, openApiPathToExpressPath } from "./parser.ts";
export { generateOpenApiTypes } from "./generate.ts";
export type {
  GenerateOpenApiTypesOptions,
  OpenApiStartupGenerateTypesOptions,
} from "./generate.ts";
export type { OpenApiDocument, PartialDocument } from "./document.ts";
export type { OpenApiHandler, OpenApiHandlersFor, SimulationHandlers } from "./handlers.ts";
export type { OpenApiUnhandledResponsePreference } from "./mock.ts";
export type {
  OpenApiOperationFor,
  OpenApiOperationId,
  OpenApiOperationForPath,
  OpenApiRequestFor,
  OpenApiRequestForPath,
  OpenApiResponseBodyFor,
  OpenApiResponseFor,
  OpenApiResponseForPath,
  OpenApiSchemaType,
} from "./static-types.ts";
export { createMockResponseGenerator } from "./mock.ts";
export {
  defaultResponseStatus,
  normalizeMediaType,
  selectResponse,
  selectResponseContent,
  responseStatusCodes,
} from "./response.ts";
export type { ParsedOpenApiSpec, Operation, RouteInfo } from "./parser.ts";

import { z } from "zod";
import { createOpenApiSchemaConverter, type SchemaMode, type SchemaOptions } from "./schema.ts";
import { parseInSequence } from "./schema-logic.ts";
import { resolveObjectReference, type Operation } from "./parser.ts";
import {
  isJsonMediaType,
  selectContent,
  selectResponse,
  selectResponseContent,
  normalizeMediaType,
  streamingFeature,
  warnForStreaming,
  type SelectedContent,
} from "./response.ts";

type ZodTypeAny = z.ZodType;

export type OpenApiLocation = "params" | "query" | "headers" | "cookies";

export interface RawRequestData {
  rawQuery?: string;
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, unknown>;
  cookies: Record<string, unknown>;
  body: unknown;
  bodyPresent?: boolean;
  contentType: string | undefined;
}

export interface ParsedRequestData {
  params: Record<string, any>;
  query: Record<string, any>;
  headers: Record<string, any>;
  cookies: Record<string, any>;
  body: unknown;
}

export interface RequestValidationResult {
  success: true;
  data: ParsedRequestData;
}

export interface RequestValidationFailure {
  success: false;
  error: z.ZodError;
}

export interface RequestValidators {
  safeParse(input: RawRequestData): RequestValidationResult | RequestValidationFailure;
}

type ValidationOptions = Pick<
  SchemaOptions,
  "strictSchemas" | "formatValidators" | "readOnlyInRequests"
>;

function operationSchemaOptions(
  operation: Operation,
  options: ValidationOptions,
  mode: SchemaMode,
): SchemaOptions {
  return {
    ...options,
    mode,
    coerce: false,
    version: operation.version,
    baseUri: operation.baseUri,
    ...(operation.resolveRef ? { resolveRef: operation.resolveRef } : {}),
  };
}

/**
 * Created on the first request to an operation. Request parameter validators
 * are ready immediately. Body and response schemas compile as they are used.
 */
export function createOperationValidators(operation: Operation, options: ValidationOptions = {}) {
  const { safeParse: parseRequest } = buildRequestValidators(operation, options);
  const responseOptions = operationSchemaOptions(operation, options, "response");
  const compileResponse = createOpenApiSchemaConverter(responseOptions);
  let compileForm: typeof compileResponse | undefined;

  return {
    parseRequest,
    validateResponse(
      body: unknown,
      statusCode: number,
      contentType?: string,
    ): { success: true } | { success: false; errors: { message: string }[] } {
      const selected = selectResponse(operation, statusCode);
      if (!selected) return { success: true };

      const media = selectResponseContent(selected.response, contentType);
      if (!media) {
        if (contentType && selected.response.content) {
          return {
            success: false,
            errors: [{ message: `Unsupported response content type: ${contentType}` }],
          };
        }
        return { success: true };
      }
      if (warnForStreaming(operation, media, contentType) || media.entry.schema === undefined) {
        return { success: true };
      }

      const isForm =
        normalizeMediaType(contentType ?? media.mediaType) === "application/x-www-form-urlencoded";
      let decoded = Buffer.isBuffer(body) ? body.toString("utf8") : body;
      if (typeof decoded === "string" && isJsonMediaType(contentType)) {
        try {
          decoded = JSON.parse(decoded);
        } catch {
          return { success: false, errors: [{ message: "Invalid JSON response body" }] };
        }
      }
      if (typeof decoded === "string" && isForm) {
        decoded = decodeFormValue(decoded, media, operation.resolveRef);
      }
      const compile = isForm
        ? (compileForm ??= createOpenApiSchemaConverter({ ...responseOptions, coerce: true }))
        : compileResponse;
      const schema = compile(media.entry.schema);
      const result = schema.safeParse(decoded);
      return result.success ? { success: true } : { success: false, errors: result.error.issues };
    },
  };
}

type CompileRequestSchema = (schema: unknown, mediaType?: string) => ZodTypeAny;

export function buildRequestValidators(
  operation: Operation,
  options: ValidationOptions = {},
): RequestValidators {
  if (operation.unresolvedRequestRefs?.length) {
    const error = new z.ZodError(
      operation.unresolvedRequestRefs.map(({ path, ref }) => ({
        code: "custom",
        input: undefined,
        path: [path],
        message: `Unresolved OpenAPI request reference: ${ref}`,
      })),
    );
    return { safeParse: () => ({ success: false, error }) };
  }
  const schemaOptions = operationSchemaOptions(operation, options, "request");
  // A wildcard media entry can serve both JSON and form data. Share compiled
  // schemas within each mode so strict JSON never inherits wire coercion.
  const compileWire = createOpenApiSchemaConverter({ ...schemaOptions, coerce: true });
  const compileJson = createOpenApiSchemaConverter(schemaOptions);
  const compile: CompileRequestSchema = (schema, mediaType) =>
    (isJsonMediaType(mediaType) ? compileJson : compileWire)(schema ?? true);
  const parameters = operation.parameters ?? [];
  const grouped = new Map<
    OpenApiLocation,
    { definition: Record<string, any>; name: string; validator: ZodTypeAny }[]
  >();

  for (const parameter of parameters) {
    if (!isParameter(parameter)) continue;
    const location = parameterLocation(parameter.in);
    if (!location) continue;

    // Resolve only for wire decoding. Validation keeps the original schema and its siblings.
    const definition = {
      ...parameter,
      schema: resolveObjectReference(parameter.schema, operation.resolveRef),
    };
    const validator = openParameterSchema(parameter, compile);
    const list = grouped.get(location) ?? [];
    list.push({
      definition,
      name: parameterName(parameter),
      validator: parameter.required ? validator : validator.optional(),
    });
    grouped.set(location, list);
  }

  const parameterGroups = Array.from(grouped, ([location, parameters]) => ({
    location,
    parameters,
    validator: z.looseObject(
      Object.fromEntries(parameters.map(({ name, validator }) => [name, validator])),
    ),
  }));
  const body = requestBodySchema(operation);
  const querystring =
    operation.version === "3.2"
      ? parameters.find((parameter) => parameter.in === "querystring")
      : undefined;
  const parseQuerystring =
    querystring && buildQuerystringParser(querystring, compile, operation.resolveRef);
  const queryParameters = (grouped.get("query") ?? []).map(({ definition }) => definition);
  const cookieParameters = (grouped.get("cookies") ?? []).map(({ definition }) => definition);
  const freeFormQueryParameter = findFreeFormParameter(queryParameters);
  const freeFormCookieParameter = findFreeFormParameter(cookieParameters);
  const freeFormQuery = freeFormQueryParameter?.schema.additionalProperties;
  const extraQuerySchema = compile(freeFormQuery ?? false);

  return {
    safeParse(input) {
      const issues: any[] = [];
      const parsed = {
        params: { ...input.params },
        query: parseQuerystring ? {} : { ...input.query },
        headers: { ...input.headers },
        cookies: { ...input.cookies },
        body: input.body,
      } satisfies ParsedRequestData;

      const extraQuery: Record<string, unknown> = {};
      if (parseQuerystring) {
        const result = parseQuerystring(input.rawQuery);
        if (result.success) {
          if (result.data !== undefined) parsed.query = { [querystring.name]: result.data };
        } else {
          issues.push(
            ...result.error.issues.map((issue) => ({
              ...issue,
              path: ["query", querystring.name, ...issue.path],
            })),
          );
        }
      } else {
        for (const [name, value] of Object.entries(input.query)) {
          if (queryParameters.some((parameter) => consumesParameterKey(parameter, name))) continue;
          const result = extraQuerySchema.safeParse(value);
          if (result.success) {
            parsed.query[name] = result.data;
            extraQuery[name] = result.data;
          } else
            issues.push({
              code: "custom",
              path: ["query", name],
              message: freeFormQuery ? "Invalid query parameter" : "Unexpected query parameter",
            });
        }
      }
      for (const { location, parameters, validator } of parameterGroups) {
        const source = input[location];
        const values = location === "query" ? { ...parsed.query } : { ...source };
        const freeFormParameter =
          location === "query"
            ? freeFormQueryParameter
            : location === "cookies"
              ? freeFormCookieParameter
              : undefined;
        const extras =
          location === "query"
            ? extraQuery
            : freeFormParameter &&
              Object.fromEntries(
                Object.entries(source).filter(
                  ([name]) =>
                    !cookieParameters.some((parameter) => consumesParameterKey(parameter, name)),
                ),
              );

        for (const { definition, name } of parameters) {
          const value = readParameterValue(
            definition,
            source,
            definition === freeFormParameter ? extras : undefined,
          );
          if (value !== undefined) values[name] = value;
          else delete values[name];
        }

        const result = validator.safeParse(values);
        if (!result.success) {
          issues.push(
            ...result.error.issues.map((issue) => ({
              ...issue,
              path: [location, ...issue.path],
            })),
          );
        } else {
          parsed[location] = result.data as Record<string, unknown>;
        }
      }

      if (body) {
        const bodyResult = parseRequestBody(operation, body, input, compile);
        if (!bodyResult.success)
          issues.push(
            ...bodyResult.error.issues.map((issue) => ({
              ...issue,
              path: ["body", ...issue.path],
            })),
          );
        else parsed.body = bodyResult.data;
      }

      if (issues.length > 0) {
        return { success: false, error: new z.ZodError(issues) };
      }
      return { success: true, data: parsed };
    },
  };
}

function buildQuerystringParser(
  parameter: Record<string, any>,
  compile: CompileRequestSchema,
  resolveRef: Operation["resolveRef"],
) {
  const selected = selectContent(parameter.content, undefined)!;
  const mediaType = normalizeMediaType(selected.mediaType)!;
  const json = isJsonMediaType(mediaType);
  const schema = compile(selected.entry.schema, mediaType);
  return (raw: string | undefined) => {
    const fail = (message: string): RequestValidationFailure => ({
      success: false,
      error: new z.ZodError([{ code: "custom", input: undefined, path: [], message }]),
    });
    if (!raw)
      return parameter.required
        ? fail("Query string is required")
        : { success: true as const, data: undefined };
    let value: unknown;
    try {
      if (mediaType === "application/x-www-form-urlencoded") {
        value = decodeFormValue(raw, selected, resolveRef);
      } else {
        const decoded = decodeURIComponent(raw);
        value = json ? JSON.parse(decoded) : decoded;
      }
    } catch {
      return fail(`Invalid ${mediaType} query string`);
    }
    return schema.safeParse(value);
  };
}

function decodeFormValue(
  raw: string,
  selected: SelectedContent,
  resolveRef: SchemaOptions["resolveRef"],
) {
  const schema = resolveObjectReference(selected.entry.schema, resolveRef) as
    | Record<string, any>
    | undefined;
  const form = new Map<string, string[]>();
  for (const [name, value] of new URLSearchParams(raw)) {
    const values = form.get(name);
    if (values) values.push(value);
    else form.set(name, [value]);
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const [name, values] of form) {
    const property = resolveObjectReference(
      schema?.properties?.[name] ?? schema?.additionalProperties,
      resolveRef,
    ) as Record<string, any> | undefined;
    const encoding = selected.entry.encoding?.[name];
    if (property?.type === "array" && encoding?.explode === false) {
      const delimiter = arrayDelimiter(encoding.style ?? "form");
      result[name] = values.flatMap((value) => value.split(delimiter));
    } else {
      result[name] = property?.type === "array" || values.length > 1 ? values : values[0];
    }
  }
  return result;
}

function findFreeFormParameter(parameters: Record<string, any>[]) {
  return [...parameters]
    .reverse()
    .find(
      (parameter) =>
        (parameter.style ?? "form") === "form" &&
        parameter.explode !== false &&
        parameter.schema?.additionalProperties !== undefined &&
        parameter.schema.additionalProperties !== false,
    );
}

function consumesParameterKey(parameter: any, name: string): boolean {
  if (parameter.name === name) return true;
  if (parameter.style === "deepObject") {
    return name.startsWith(`${parameter.name}[`) && name.endsWith("]");
  }
  const style = parameter.style ?? "form";
  return (
    (parameter.explode ?? style === "form") &&
    Object.hasOwn(parameter.schema?.properties ?? {}, name)
  );
}

function openParameterSchema(parameter: any, compile: CompileRequestSchema): ZodTypeAny {
  if (!parameter.content) return compile(parameter.schema);
  const selected = selectContent(parameter.content, undefined);
  const schema = compile(selected?.entry.schema, selected?.mediaType);
  if (!isJsonMediaType(selected?.mediaType)) return schema;

  const decode = z.any().transform((value, ctx) => {
    if (value === undefined) return value;
    if (typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {
        // The input must be valid JSON before the schema is checked.
      }
    }
    ctx.addIssue({ code: "custom", input: undefined, message: "Invalid JSON parameter" });
    return z.NEVER;
  });
  return parseInSequence([decode, schema]);
}

function requestBodySchema(operation: Operation): {
  required: boolean;
  content: Record<string, any>;
} | null {
  const body = operation.requestBody;
  if (!body || isRef(body) || !body.content) return null;
  return { required: body.required === true, content: body.content };
}

function parseRequestBody(
  operation: Operation,
  body: { required: boolean; content: Record<string, any> },
  { body: value, bodyPresent, contentType }: RawRequestData,
  compile: CompileRequestSchema,
): { success: true; data: unknown } | RequestValidationFailure {
  const selected = selectContent(body.content, contentType);
  if (!selected) {
    if (!contentType && value === undefined && !body.required) {
      return { success: true, data: value };
    }
    return {
      success: false,
      error: new z.ZodError([
        {
          code: "custom",
          input: undefined,
          path: [],
          message: `Unsupported request content type: ${contentType ?? "missing"}`,
        },
      ]),
    };
  }

  const streaming = streamingFeature(operation, selected, contentType);
  if (value === undefined && body.required && !(streaming && bodyPresent)) {
    return {
      success: false,
      error: new z.ZodError([
        {
          code: "custom",
          input: undefined,
          path: [],
          message: "Request body is required",
        },
      ]),
    };
  }

  if (streaming) {
    warnForStreaming(operation, selected, contentType);
    return { success: true, data: value };
  }
  if (value === undefined) return { success: true, data: value };

  // Express's JSON parser has already decoded JSON request bodies. Parsing a
  // string again here would change valid JSON string bodies into other values.
  const mediaType = normalizeMediaType(contentType) ?? selected.mediaType;
  const parsedValue =
    mediaType.startsWith("multipart/") && Buffer.isBuffer(value)
      ? parseMultipart(value, contentType, selected.entry.schema, operation.resolveRef)
      : value;
  const schema = compile(selected.entry.schema, mediaType);
  const result = schema.safeParse(parsedValue);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: result.error };
}

function readParameterValue(
  parameter: any,
  source: Record<string, unknown>,
  extras?: Record<string, unknown>,
): unknown {
  const name = parameterName(parameter);
  const style = parameter.style ?? defaultStyle(parameter.in);
  const explode = parameter.explode ?? style === "form";
  if (parameter.content) return source[name];
  const schema = parameter.schema;
  let raw = source[name];
  if (typeof raw === "string") {
    if (style === "label") raw = raw.replace(/^\./, "");
    else if (style === "matrix") {
      const prefix = `;${name}=`;
      if (explode && schema?.type === "array") return raw.split(prefix).slice(1);
      raw = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw.replace(/^;/, "");
    }
  }

  if (style === "deepObject" && parameter.in === "query") {
    const value: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(source)) {
      const prefix = `${name}[`;
      if (key.startsWith(prefix) && key.endsWith("]")) {
        value[key.slice(prefix.length, -1)] = raw;
      }
    }
    return Object.keys(value).length > 0 ? value : source[name];
  }

  if (
    schema?.type === "object" ||
    schema?.properties ||
    schema?.additionalProperties !== undefined
  ) {
    if (explode && (parameter.in === "query" || parameter.in === "cookie")) {
      const value: Record<string, unknown> = { ...extras };
      for (const property of Object.keys(schema.properties ?? {})) {
        if (source[property] !== undefined) value[property] = source[property];
      }
      if (Object.keys(value).length > 0) return value;
    }

    return parseObject(raw, explode && style !== "form", style);
  }

  if (schema?.type === "array") {
    if (Array.isArray(raw)) return raw;
    if (raw === undefined) return undefined;
    if (explode && style === "form") return [raw];
    return splitValue(raw, style === "label" && explode ? "." : arrayDelimiter(style));
  }

  return raw;
}

function parameterName(parameter: any): string {
  return parameter.in === "header" ? parameter.name.toLowerCase() : parameter.name;
}

function parameterLocation(location: string): OpenApiLocation | undefined {
  if (location === "path") return "params";
  if (location === "query") return "query";
  if (location === "header") return "headers";
  if (location === "cookie") return "cookies";
  return undefined;
}

function defaultStyle(location: string): string {
  return location === "path" || location === "header" ? "simple" : "form";
}

function arrayDelimiter(style: string): string {
  if (style === "spaceDelimited") return " ";
  if (style === "pipeDelimited") return "|";
  return ",";
}

function splitValue(value: unknown, delimiter: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [value];
  return value.split(delimiter);
}

function parseObject(
  value: unknown,
  explode: boolean,
  style: string,
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value !== "string") return undefined;

  const delimiter =
    explode && style === "matrix"
      ? ";"
      : explode && style === "label"
        ? "."
        : arrayDelimiter(style);
  const parts = value.split(delimiter);
  if (explode) {
    return Object.fromEntries(
      parts.map((part) => {
        const separator = part.indexOf("=");
        return separator < 0 ? [part, ""] : [part.slice(0, separator), part.slice(separator + 1)];
      }),
    );
  }
  const result: Record<string, unknown> = {};
  for (let index = 0; index + 1 < parts.length; index += 2) {
    result[parts[index]] = parts[index + 1];
  }
  return result;
}

function parseMultipart(
  value: Buffer,
  contentType: string | undefined,
  schema: unknown,
  resolveRef: SchemaOptions["resolveRef"],
): Record<string, unknown> {
  const objectSchema = resolveObjectReference(schema, resolveRef) as
    | Record<string, any>
    | undefined;
  const match = contentType?.match(/(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const boundary = match?.[1] ?? match?.[2]?.trim();
  if (!boundary) return {};

  const result: Record<string, unknown> = Object.create(null);
  for (const part of multipartParts(value, boundary)) {
    const start = part.indexOf(Buffer.from("\r\n\r\n"));
    if (start < 0) continue;

    const headers = part.subarray(0, start).toString("utf8");
    const body = part.subarray(start + 4);
    const name = headers.match(/name="([^"]+)"/i)?.[1];
    if (!name) continue;
    const filename = headers.match(/filename="([^"]*)"/i)?.[1];
    const item =
      filename !== undefined
        ? { filename, contentType: headers.match(/content-type:\s*([^\r\n]+)/i)?.[1], data: body }
        : body.toString("utf8");
    const property = resolveObjectReference(objectSchema?.properties?.[name], resolveRef) as
      | Record<string, any>
      | undefined;
    if (property?.type === "array") {
      const items = result[name];
      if (Array.isArray(items)) items.push(item);
      else result[name] = [item];
    } else result[name] = item;
  }
  return result;
}

function* multipartParts(value: Buffer, boundary: string): Generator<Buffer> {
  const delimiter = Buffer.from(`--${boundary}`);
  const lineBreak = Buffer.from("\r\n");
  const closingMarker = Buffer.from("--");
  let partStart: number | undefined;
  for (
    let offset = value.indexOf(delimiter);
    offset !== -1;
    offset = value.indexOf(delimiter, offset + delimiter.length)
  ) {
    if (offset !== 0 && !value.subarray(offset - 2, offset).equals(lineBreak)) continue;

    let end = offset + delimiter.length;
    const closing = value.subarray(end, end + 2).equals(closingMarker);
    if (closing) end += closingMarker.length;
    while (value[end] === 0x20 || value[end] === 0x09) end++;
    if (!(closing && end === value.length) && !value.subarray(end, end + 2).equals(lineBreak))
      continue;

    // The CRLF before the boundary belongs to the delimiter, not the file.
    if (partStart !== undefined && offset >= partStart + 2) {
      yield value.subarray(partStart, offset - 2);
    }
    if (closing) return;
    partStart = end + lineBreak.length;
  }
}

function isParameter(value: any): boolean {
  return Boolean(value && typeof value === "object" && typeof value.in === "string" && value.name);
}

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}
