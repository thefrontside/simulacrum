import { z } from "zod";
import {
  createOpenApiSchemaConverter,
  type SchemaMode,
  type SchemaOptions,
} from "./schema/convert.ts";
import { parseInSequence } from "./schema/logic.ts";
import type { Operation } from "./parser.ts";
import { resolveObjectReference } from "./references.ts";
import {
  isJsonMediaType,
  selectContent,
  normalizeMediaType,
  streamingFeature,
  warnForStreaming,
} from "./media.ts";
import { selectResponse, selectResponseContent } from "./response.ts";
import { decodeFormValue, parseMultipart } from "./wire/body.ts";
import {
  consumesParameterKey,
  findFreeFormParameter,
  isParameter,
  parameterLocation,
  parameterName,
  readParameterValue,
  type OpenApiLocation,
} from "./wire/parameters.ts";

type ZodTypeAny = z.ZodType;

export interface RawRequestData {
  rawQuery?: string;
  rawBody?: string;
  rawBodyCharset?: string;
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

      const media = selectResponseContent(selected, contentType);
      if (!media) {
        if (contentType && selected.content) {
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
  { body: value, bodyPresent, contentType, rawBody, rawBodyCharset }: RawRequestData,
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
  let parsedValue: unknown;
  try {
    parsedValue =
      mediaType.startsWith("multipart/") && Buffer.isBuffer(value)
        ? parseMultipart(
            value,
            contentType,
            selected.entry.schema,
            operation.resolveRef,
            selected.entry.encoding,
          )
        : mediaType === "application/x-www-form-urlencoded" && rawBody !== undefined
          ? decodeFormValue(rawBody, selected, operation.resolveRef, undefined, rawBodyCharset)
          : mediaType === "application/x-www-form-urlencoded" &&
              value !== null &&
              typeof value === "object" &&
              !Array.isArray(value)
            ? decodeFormValue(value as Record<string, unknown>, selected, operation.resolveRef)
            : value;
  } catch (error) {
    return {
      success: false,
      error: new z.ZodError([
        {
          code: "custom",
          input: value,
          path: [],
          message: error instanceof Error ? error.message : "Invalid request body",
        },
      ]),
    };
  }
  const schema = compile(selected.entry.schema, mediaType);
  const result = schema.safeParse(parsedValue);
  return result.success
    ? { success: true, data: result.data }
    : { success: false, error: result.error };
}

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}
