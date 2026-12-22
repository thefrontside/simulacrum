import { METHODS } from "node:http";
import { fixedMethods, isAdditionalMethod, isFixedMethod, type OpenApiMethod } from "../methods.ts";
import { documentVersion, type OpenApiDocument, type OpenApiVersion } from "./document.ts";
import {
  createOpenApiRefResolver,
  documentBaseUri,
  isRef,
  resolveObjectReference,
  type OpenApiRefResolver,
} from "./references.ts";

function operationsForPath(item: Record<string, unknown>, version: OpenApiVersion, path: string) {
  const entries: [OpenApiMethod, unknown][] = [];
  for (const method of fixedMethods) {
    if (item[method]) entries.push([method, item[method]]);
  }
  if (version !== "3.2") return entries;

  function warnUnsupported(method: string) {
    console.warn(
      `[OpenAPI] Skipping ${method} ${path}: this Node HTTP server cannot route that method`,
    );
  }
  if (item.query) {
    if (METHODS.includes("QUERY")) entries.push(["query", item.query]);
    else warnUnsupported("QUERY");
  }
  for (const [method, operation] of Object.entries(item.additionalOperations ?? {})) {
    if (isAdditionalMethod(method)) entries.push([method, operation]);
    else if (isFixedMethod(method)) {
      throw new Error(`[OpenAPI] ${path} must declare ${method} using the fixed operation field`);
    } else warnUnsupported(method);
  }
  return entries;
}

function resolveMediaTypes(
  value: Record<string, any>,
  resolveRef: (ref: string) => unknown,
  onUnresolved?: (ref: string) => void,
) {
  if (!value?.content) return value;
  const content = Object.fromEntries(
    Object.entries(value.content).map(([mediaType, media]) => {
      const resolved = resolveObjectReference(media, resolveRef);
      if (isRef(resolved)) {
        if (!onUnresolved)
          throw new Error(`[OpenAPI] Unresolved ${mediaType} media type: ${resolved.$ref}`);
        onUnresolved(resolved.$ref);
      }
      return [mediaType, resolved];
    }),
  );
  return { ...value, content };
}

function validateQuerystring(
  normalizedParameters: Record<string, any>[],
  method: string,
  template: string,
) {
  const querystrings = normalizedParameters.filter((p) => p.in === "querystring");
  const [querystring] = querystrings;
  if (!querystring) return;
  if (querystrings.length > 1 || normalizedParameters.some((p) => p.in === "query")) {
    throw new Error(
      `[OpenAPI] ${method.toUpperCase()} ${template}: querystring cannot be combined with other query or querystring parameters`,
    );
  }
  if (
    !querystring.name ||
    Object.keys(querystring.content ?? {}).length !== 1 ||
    querystring.schema !== undefined
  ) {
    throw new Error(
      `[OpenAPI] ${method.toUpperCase()} ${template}: querystring requires a name and exactly one content media type`,
    );
  }
}

export interface ParsedOpenApiSpec {
  version: OpenApiVersion;
  routes: Map<string, RouteInfo>;
}

export interface Operation {
  version?: OpenApiVersion;
  baseUri?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  operationId: string | undefined;
  method: OpenApiMethod;
  path: string;
  parameters: Record<string, any>[];
  requestBody?: Record<string, any> | undefined;
  responses: Record<string, any>;
  resolveRef?: OpenApiRefResolver;
  unresolvedRequestRefs?: { path: "parameters" | "body"; ref: string }[];
}

export interface RouteInfo {
  expressPath: string;
  template: string;
  pathParameterAliases: Record<string, string>;
  method: OpenApiMethod;
  operation: Operation;
}

export function parseOpenApiSpec(
  document: OpenApiDocument | Record<string, any>,
  apiRoot: string = "/",
): ParsedOpenApiSpec {
  // Route registration should not validate or dereference an entire document.
  // Schemas are resolved by the route that uses them, on first request.
  const source = document as OpenApiDocument;
  const version = documentVersion(source.openapi);
  const baseUri = documentBaseUri(source, version);
  const resolveRef = createOpenApiRefResolver(source, baseUri);
  const resolveContent = (entry: unknown, onUnresolved?: (ref: string) => void) => {
    const value = resolveObjectReference(entry, resolveRef);
    if (isRef(value)) {
      onUnresolved?.(value.$ref);
      return undefined;
    }
    if (!value || typeof value !== "object") return undefined;
    return version === "3.2" ? resolveMediaTypes(value, resolveRef, onUnresolved) : value;
  };

  const routes = new Map<string, RouteInfo>();
  const unresolvedRequestErrors: string[] = [];

  if (!source.paths || typeof source.paths !== "object") {
    return { version, routes };
  }

  const root = apiRoot.replace(/\/+$/, "");

  for (const [path, rawPathItem] of Object.entries(source.paths)) {
    const pathItem = resolvePathItem(rawPathItem, resolveRef);

    const declaredPath = `${root}${path}`;
    const template = normalizeOpenApiPath(declaredPath);
    const { expressPath, pathParameterAliases } = openApiPathToExpressPath(template);

    for (const [method, rawOperation] of operationsForPath(pathItem, version, declaredPath)) {
      const operation = resolveObjectReference(rawOperation, resolveRef) as Record<string, any>;
      if (!operation) continue;
      const routeKey = `${method}:${expressPath}`;
      if (routes.has(routeKey)) {
        console.warn(
          `[OpenAPI] Skipping duplicate ${method.toUpperCase()} ${declaredPath}; dispatch already uses ${template}`,
        );
        continue;
      }
      if (version === "3.0" && operation.responses === undefined) {
        console.warn(
          `[OpenAPI] ${method.toUpperCase()} ${template} is missing responses required by OpenAPI 3.0`,
        );
      }

      const pathItemParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
      const opParams = operation.parameters ?? [];
      const parameters = new Map<string, Record<string, any>>();
      const unresolvedRequestRefs: NonNullable<Operation["unresolvedRequestRefs"]> = [];
      for (const list of [pathItemParams, opParams]) {
        const querystrings = new Set<string>();
        for (const entry of list) {
          const parameter = resolveObjectReference(entry, resolveRef);
          if (isRef(parameter)) {
            unresolvedRequestRefs.push({ path: "parameters", ref: parameter.$ref });
            continue;
          }
          if (!parameter || typeof parameter !== "object") continue;
          const normalized = normalizeParameter(parameter);
          const name =
            normalized.in === "header" ? normalized.name?.toLowerCase() : normalized.name;
          if (version === "3.2" && normalized.in === "querystring") {
            if (querystrings.has(name)) {
              throw new Error(
                `[OpenAPI] ${method.toUpperCase()} ${template}: duplicate querystring parameter '${name}'`,
              );
            }
            querystrings.add(name);
          }
          parameters.set(`${normalized.in}:${name}`, parameter);
        }
      }

      const normalizedParameters = [...parameters.values()].flatMap((parameter) => {
        const resolved = resolveContent(parameter, (ref) =>
          unresolvedRequestRefs.push({ path: "parameters", ref }),
        );
        return resolved ? [normalizeParameter(resolved)] : [];
      });
      if (version === "3.2") validateQuerystring(normalizedParameters, method, template);

      const requestBody = resolveContent(operation.requestBody, (ref) =>
        unresolvedRequestRefs.push({ path: "body", ref }),
      );
      const op: Operation = {
        ...(version === "3.2" ? operation : {}),
        version,
        ...(baseUri ? { baseUri } : {}),
        operationId: operation.operationId,
        method,
        path: expressPath,
        parameters: normalizedParameters,
        requestBody,
        ...(unresolvedRequestRefs.length > 0 && { unresolvedRequestRefs }),
        responses: Object.fromEntries(
          Object.entries(operation.responses ?? {}).map(([status, response]) => [
            status,
            resolveContent(response) ?? response,
          ]),
        ),
        resolveRef,
      };
      if (unresolvedRequestRefs.length > 0) {
        unresolvedRequestErrors.push(
          `${method.toUpperCase()} ${template}: ${unresolvedRequestRefs
            .map(({ path, ref }) => `${path}: ${ref}`)
            .join(", ")}`,
        );
      }

      routes.set(routeKey, {
        expressPath,
        template,
        pathParameterAliases,
        method,
        operation: op,
      });
    }
  }

  if (unresolvedRequestErrors.length > 0) {
    throw new Error(
      `[OpenAPI] Unresolved request references:\n${unresolvedRequestErrors.join("\n")}`,
    );
  }

  return { version, routes };
}

export function normalizeOpenApiPath(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

function resolvePathItem(value: unknown, resolveRef: (ref: string) => unknown) {
  if (!value || typeof value !== "object") return {};
  if (!isRef(value)) return value as Record<string, unknown>;

  const seen = new Set<string>();
  let fields: Record<string, unknown> = {};
  // Overlapping fields are undefined by OpenAPI. Keep the nearest declaration.
  while (value && typeof value === "object") {
    if (!isRef(value)) return { ...value, ...fields };
    const { $ref, ...local } = value as Record<string, unknown> & { $ref: string };
    fields = { ...local, ...fields };
    if (seen.has($ref)) break;
    seen.add($ref);
    value = resolveRef($ref);
  }
  return fields;
}

function openApiPathToExpressPath(path: string) {
  const pathParameterAliases: Record<string, string> = {};
  const escapeExpressSyntax = (literal: string) => literal.replace(/[\\:!*?+()[\]{}]/g, "\\$&");
  let output = "";
  let previousIndex = 0;
  let parameterIndex = 0;
  const usedNames = new Set<string>();
  const parameterPattern = /\{([^{}]+)\}/g;
  for (const match of path.matchAll(parameterPattern)) {
    const index = match.index ?? 0;
    output += escapeExpressSyntax(path.slice(previousIndex, index));
    const name = match[1]!;
    let expressName = name;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || usedNames.has(name)) {
      do {
        expressName = `oasParam${parameterIndex++}`;
      } while (usedNames.has(expressName));
    }
    usedNames.add(expressName);
    pathParameterAliases[expressName] = name;
    previousIndex = index + match[0].length;
    const hasNameSuffix = /^[$_\p{ID_Continue}]/u.test(path.slice(previousIndex));
    output += hasNameSuffix ? `:"${expressName}"` : `:${expressName}`;
  }
  return {
    expressPath: output + escapeExpressSyntax(path.slice(previousIndex)),
    pathParameterAliases,
  };
}

function normalizeParameter(param: Record<string, any>): Record<string, any> {
  return {
    ...param,
    name: param.name,
    in: param.in,
    required: param.required ?? param.in === "path",
  };
}
