export { openApiSchemaToZod } from "./schema.ts";
export type { OpenApiFormatValidator, OpenApiFormatValidators } from "./schema.ts";
export { parseOpenApiSpec, openApiPathToExpressPath } from "./parser.ts";
export { generateOpenApiTypes } from "./generate.ts";
export type { GenerateOpenApiTypesOptions } from "./generate.ts";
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
export { mockResponseForOperation } from "./mock.ts";
export {
  defaultResponseStatus,
  normalizeMediaType,
  selectResponse,
  selectResponseContent,
  responseStatusCodes,
} from "./response.ts";
export type { ParsedOpenApiSpec, Operation, RouteInfo } from "./parser.ts";

import { z } from "zod";
import { openApiSchemaToZod } from "./schema.ts";
import type { OpenApiFormatValidators } from "./schema.ts";
import type { Operation } from "./parser.ts";

type ZodTypeAny = z.ZodType;

export type OpenApiLocation = "params" | "query" | "headers" | "cookies";

export interface RawRequestData {
  params: Record<string, unknown>;
  query: Record<string, unknown>;
  headers: Record<string, unknown>;
  cookies: Record<string, unknown>;
  body: unknown;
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

export function buildRequestValidators(
  operation: Operation,
  options: { strictSchemas?: boolean; formatValidators?: OpenApiFormatValidators } = {},
): RequestValidators | null {
  const parameters = operation.parameters ?? [];
  const parameterSchemas = new Map<any, ZodTypeAny>();
  const grouped = new Map<OpenApiLocation, any[]>();

  for (const parameter of parameters) {
    if (!isParameter(parameter)) continue;
    const location = parameterLocation(parameter.in);
    if (!location) continue;

    const list = grouped.get(location) ?? [];
    list.push(parameter);
    grouped.set(location, list);
      parameterSchemas.set(
        parameter,
        openParameterSchema(parameter, operation.resolveRef, options.strictSchemas, options.formatValidators),
      );
  }

  const body = requestBodySchema(operation);
  const queryParameters = grouped.get("query") ?? [];
  const freeFormQuery = [...queryParameters].reverse().find(
    (parameter) => parameter.schema?.additionalProperties !== undefined,
  )?.schema.additionalProperties;
  const extraQuerySchema = openApiSchemaToZod(freeFormQuery ?? false, {
    mode: "request",
    coerce: true,
    ...(operation.resolveRef ? { resolveRef: operation.resolveRef } : {}),
    ...options,
  });

  return {
    safeParse(input) {
      const issues: any[] = [];
      const parsed = {
        params: { ...input.params },
        query: { ...input.query },
        headers: { ...input.headers },
        cookies: { ...input.cookies },
        body: input.body,
      } satisfies ParsedRequestData;

      for (const [name, value] of Object.entries(input.query)) {
        if (queryParameters.some((parameter) => consumesQueryKey(parameter, name))) continue;
        const result = extraQuerySchema.safeParse(value);
        if (result.success) parsed.query[name] = result.data;
        else issues.push({
          code: "custom",
          path: ["query", name],
          message: freeFormQuery ? "Invalid query parameter" : "Unexpected query parameter",
        });
      }

      for (const [location, locationParameters] of grouped) {
        const source = input[location];
        const values = location === "query" ? { ...parsed.query } : { ...source };

        for (const parameter of locationParameters) {
          const value = readParameterValue(parameter, source);
          const name = parameterName(parameter);
          if (value !== undefined) values[name] = value;
          else delete values[name];
        }

        const shape: Record<string, ZodTypeAny> = {};
        for (const parameter of locationParameters) {
          const schema = parameterSchemas.get(parameter) ?? z.any();
          shape[parameterName(parameter)] = parameter.required ? schema : schema.optional();
        }

        const result = z.object(shape).passthrough().safeParse(values);
        if (!result.success) {
          issues.push(...result.error.issues.map((issue) => ({
            ...issue,
            path: [location, ...issue.path],
          })));
        } else {
          parsed[location] = result.data as Record<string, unknown>;
        }
      }

      if (body) {
        const bodyResult = parseRequestBody(
          body,
          input.body,
          input.contentType,
          operation.resolveRef,
          options.strictSchemas,
          options.formatValidators,
        );
        if (!bodyResult.success) issues.push(...bodyResult.error.issues.map((issue) => ({
          ...issue,
          path: ["body", ...issue.path],
        })));
        else parsed.body = bodyResult.data;
      }

      if (issues.length > 0) {
        return { success: false, error: new z.ZodError(issues) };
      }
      return { success: true, data: parsed };
    },
  };
}

function consumesQueryKey(parameter: any, name: string): boolean {
  if (parameter.name === name) return true;
  if (parameter.style === "deepObject") {
    return name.startsWith(`${parameter.name}[`) && name.endsWith("]");
  }
  const style = parameter.style ?? "form";
  return (parameter.explode ?? style === "form") && Object.hasOwn(parameter.schema?.properties ?? {}, name);
}

function openParameterSchema(
  parameter: any,
  resolveRef?: (ref: string) => unknown,
  strictSchemas?: boolean,
  formatValidators?: OpenApiFormatValidators,
): ZodTypeAny {
  const schema = parameter.content
    ? selectContent(parameter.content, undefined)?.entry?.schema
    : parameter.schema;
  return openApiSchemaToZod(schema ?? true, {
    coerce: true,
    mode: "request",
    ...(strictSchemas ? { strictSchemas: true } : {}),
    ...(formatValidators ? { formatValidators } : {}),
    ...(resolveRef ? { resolveRef } : {}),
  });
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
  body: { required: boolean; content: Record<string, any> },
  value: unknown,
  contentType: string | undefined,
  resolveRef?: (ref: string) => unknown,
  strictSchemas?: boolean,
  formatValidators?: OpenApiFormatValidators,
): { success: true; data: unknown } | RequestValidationFailure {
  const selected = selectContent(body.content, contentType);
  if (!selected) {
    if (!contentType && value === undefined && !body.required) {
      return { success: true, data: value };
    }
    return {
      success: false,
      error: new z.ZodError([{
        code: "custom",
        input: undefined,
        path: [],
        message: `Unsupported request content type: ${contentType ?? "missing"}`,
      }]),
    };
  }

  if (value === undefined && !body.required) return { success: true, data: value };
  if (value === undefined && body.required) {
    return {
      success: false,
      error: new z.ZodError([{
        code: "custom",
        input: undefined,
        path: [],
        message: "Request body is required",
      }]),
    };
  }

  // Express's JSON parser has already decoded JSON request bodies. Parsing a
  // string again here would change valid JSON string bodies into other values.
  const parsedValue = parseContentValue(value, selected.mediaType, contentType, true);
  const schema = openApiSchemaToZod(selected.entry?.schema ?? true, {
    coerce: !selected.mediaType.toLowerCase().includes("json"),
    mode: "request",
    ...(strictSchemas ? { strictSchemas: true } : {}),
    ...(formatValidators ? { formatValidators } : {}),
    ...(resolveRef ? { resolveRef } : {}),
  });
  const result = schema.safeParse(parsedValue);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: result.error };
}

function readParameterValue(parameter: any, source: Record<string, unknown>): unknown {
  const name = parameterName(parameter);
  const style = parameter.style ?? defaultStyle(parameter.in);
  const explode = parameter.explode ?? (style === "form");
  if (parameter.content) {
    const raw = source[name];
    return parseContentValue(raw, selectContent(parameter.content, undefined)?.mediaType);
  }
  const schema = parameter.content
    ? selectContent(parameter.content, undefined)?.entry?.schema
    : parameter.schema;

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

  if (schema?.type === "object" || schema?.properties) {
    if (explode && (parameter.in === "query" || parameter.in === "cookie")) {
      const value: Record<string, unknown> = {};
      for (const property of Object.keys(schema.properties ?? {})) {
        if (source[property] !== undefined) value[property] = source[property];
      }
      if (Object.keys(value).length > 0) return value;
    }

    const raw = source[name];
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
    return parseObject(raw, objectDelimiter(style));
  }

  const raw = source[name];
  if (schema?.type === "array") {
    if (Array.isArray(raw)) return raw;
    if (raw === undefined) return undefined;
    if (explode && style === "form") return [raw];
    return splitValue(raw, arrayDelimiter(style));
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

function objectDelimiter(style: string): string {
  return style === "form" || style === "simple" ? "," : ",";
}

function splitValue(value: unknown, delimiter: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [value];
  return value.split(delimiter);
}

function parseObject(value: unknown, delimiter: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return undefined;

  const parts = value.split(delimiter);
  const result: Record<string, unknown> = {};
  for (let index = 0; index + 1 < parts.length; index += 2) {
    result[parts[index]] = parts[index + 1];
  }
  return result;
}

function parseContentValue(
  value: unknown,
  mediaType: string | undefined,
  contentType?: string,
  jsonAlreadyParsed = false,
): unknown {
  if (mediaType?.toLowerCase().startsWith("multipart/") && Buffer.isBuffer(value)) {
    return parseMultipart(value, contentType);
  }
  if (typeof value !== "string") return value;
  if (!jsonAlreadyParsed && mediaType?.toLowerCase().includes("json")) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function parseMultipart(value: Buffer, contentType: string | undefined): Record<string, unknown> {
  const boundary = contentType?.match(/boundary=(?:"([^"]+)"|([^;]+))/i)?.[1] ??
    contentType?.match(/boundary=(?:"([^"]+)"|([^;]+))/i)?.[2];
  if (!boundary) return {};

  const result: Record<string, unknown> = {};
  const delimiter = Buffer.from(`--${boundary}`);
  for (const part of splitBuffer(value, delimiter)) {
    const start = part.indexOf(Buffer.from("\r\n\r\n"));
    if (start < 0) continue;

    const headers = part.subarray(0, start).toString("utf8");
    const body = part.subarray(start + 4).subarray(0, -2);
    const name = headers.match(/name="([^"]+)"/i)?.[1];
    if (!name) continue;
    const filename = headers.match(/filename="([^"]*)"/i)?.[1];
    result[name] = filename
      ? { filename, contentType: headers.match(/content-type:\s*([^\r\n]+)/i)?.[1], data: body }
      : body.toString("utf8");
  }
  return result;
}

function splitBuffer(value: Buffer, delimiter: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  while (start <= value.length) {
    const end = value.indexOf(delimiter, start);
    if (end < 0) {
      parts.push(value.subarray(start));
      break;
    }
    if (end > start) parts.push(value.subarray(start, end));
    start = end + delimiter.length;
  }
  return parts;
}

function selectContent(
  content: Record<string, any> | undefined,
  contentType: string | undefined,
): { mediaType: string; entry: any } | undefined {
  if (!content) return undefined;
  const normalized = normalizeMediaType(contentType);
  if (normalized) {
    const exact = Object.entries(content).find(([mediaType]) => normalizeMediaType(mediaType) === normalized);
    if (exact) return { mediaType: exact[0], entry: exact[1] };

    const wildcard = Object.entries(content).find(([mediaType]) => {
      const [type] = mediaType.split("/");
      return mediaType.endsWith("/*") && normalized.startsWith(`${type}/`);
    });
    if (wildcard) return { mediaType: wildcard[0], entry: wildcard[1] };
    return undefined;
  }

  const preferred = Object.entries(content).find(([mediaType]) => normalizeMediaType(mediaType) === "application/json");
  const first = preferred ?? Object.entries(content)[0];
  return first ? { mediaType: first[0], entry: first[1] } : undefined;
}

function normalizeMediaType(contentType: string | undefined): string | undefined {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

function isParameter(value: any): boolean {
  return Boolean(value && typeof value === "object" && typeof value.in === "string" && value.name);
}

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}
