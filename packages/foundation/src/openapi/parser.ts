import { METHODS } from "node:http";
import { fixedMethods, isAdditionalMethod, isFixedMethod, type OpenApiMethod } from "../methods.ts";
import type { OpenAPIV3 } from "openapi-types";
import type { OpenApiDocument, OpenApiVersion } from "./document.ts";
export type { OpenApiDocument, OpenApiVersion } from "./document.ts";

// Standalone route fragments can omit the document header.
function documentVersion(version = "3.1.0"): OpenApiVersion {
  const minor = version.match(/^(3\.[012])\.\d+$/)?.[1];
  if (minor === "3.0" || minor === "3.1" || minor === "3.2") return minor;
  throw new Error(`Unsupported OpenAPI version: ${version}`);
}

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
  document: OpenApiDocument;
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

export interface ResolvedSchema {
  schema: unknown;
  baseUri: string | undefined;
}

export type OpenApiRefResolver = ((ref: string, baseUri?: string) => unknown) & {
  resolveSchema?: (ref: string, baseUri?: string) => ResolvedSchema | undefined;
};

export interface RouteInfo {
  expressPath: string;
  template: string;
  pathParameterAliases: Record<string, string>;
  method: OpenApiMethod;
  operation: Operation;
}

export async function parseOpenApiSpec(
  document: OpenApiDocument | Record<string, any>,
  apiRoot: string = "/",
): Promise<ParsedOpenApiSpec> {
  // Route registration should not validate or dereference an entire document.
  // Schemas are resolved by the route that uses them, on first request.
  const source = document as OpenApiDocument;
  const version = documentVersion(source.openapi);
  const baseUri = documentBaseUri(source, version);
  const resolveRef = createOpenApiRefResolver(source, baseUri ?? fallbackBase);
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

  if (!source.paths || typeof source.paths !== "object") {
    return { document: source, version, routes };
  }

  const root = apiRoot.replace(/\/+$/, "");

  for (const [path, rawPathItem] of Object.entries(source.paths)) {
    const pathItem = resolvePathItem(rawPathItem, resolveRef);

    const pathParameterAliases: Record<string, string> = {};
    const declaredPath = `${root}${path}`;
    const template = normalizeOpenApiPath(declaredPath);
    const fullPath = openApiPathToExpressPath(template, pathParameterAliases);

    for (const [method, rawOperation] of operationsForPath(pathItem, version, declaredPath)) {
      const operation = resolveObjectReference(rawOperation, resolveRef) as Record<string, any>;
      if (!operation) continue;
      const routeKey = `${method}:${fullPath}`;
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
          const parameter = resolveContent(entry, (ref) =>
            unresolvedRequestRefs.push({ path: "parameters", ref }),
          );
          if (!parameter) continue;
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
          parameters.set(`${normalized.in}:${name}`, normalized);
        }
      }

      const normalizedParameters = [...parameters.values()];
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
        path: fullPath,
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

      routes.set(routeKey, {
        expressPath: fullPath,
        template,
        pathParameterAliases,
        method,
        operation: op,
      });
    }
  }

  return { document: source, version, routes };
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

export function openApiPathToExpressPath(
  path: string,
  parameterAliases?: Record<string, string>,
): string {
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
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !parameterAliases) {
      output += `:"${name.replace(/[\\"]/g, "\\$&")}"`;
      previousIndex = index + match[0].length;
      continue;
    }
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) || usedNames.has(name)) {
      do {
        expressName = `oasParam${parameterIndex++}`;
      } while (usedNames.has(expressName));
    }
    usedNames.add(expressName);
    if (parameterAliases) parameterAliases[expressName] = name;
    previousIndex = index + match[0].length;
    const hasNameSuffix = /^[$_\p{ID_Continue}]/u.test(path.slice(previousIndex));
    output += hasNameSuffix ? `:"${expressName}"` : `:${expressName}`;
  }
  return output + escapeExpressSyntax(path.slice(previousIndex));
}

function isRef(obj: unknown): obj is OpenAPIV3.ReferenceObject {
  return Boolean(obj && typeof obj === "object" && "$ref" in obj && typeof obj.$ref === "string");
}

const fallbackBase = "https://simulator.invalid/openapi-root";

function documentBaseUri(document: Record<string, any>, version: OpenApiVersion) {
  return resolveUri(version === "3.2" ? document.$self : document.$id, fallbackBase);
}

type OpenApiObjectPosition =
  | "document"
  | "components"
  | "path"
  | "operation"
  | "callback"
  | "parameter"
  | "body"
  | "response"
  | "media"
  | "encoding";

const openApiChildren: Record<
  OpenApiObjectPosition,
  readonly (readonly [string, OpenApiObjectPosition | "schema", true?])[]
> = {
  document: [
    ["paths", "path", true],
    ["webhooks", "path", true],
    ["components", "components"],
  ],
  components: [
    ["schemas", "schema", true],
    ["pathItems", "path", true],
    ["callbacks", "callback", true],
    ["parameters", "parameter", true],
    ["headers", "parameter", true],
    ["mediaTypes", "media", true],
    ["requestBodies", "body", true],
    ["responses", "response", true],
  ],
  path: [
    ...[...fixedMethods, "query"].map((method) => [method, "operation"] as const),
    ["additionalOperations", "operation", true],
    ["parameters", "parameter", true],
  ],
  operation: [
    ["parameters", "parameter", true],
    ["requestBody", "body"],
    ["responses", "response", true],
    ["callbacks", "callback", true],
  ],
  callback: [],
  parameter: [
    ["schema", "schema"],
    ["content", "media", true],
  ],
  body: [["content", "media", true]],
  response: [
    ["headers", "parameter", true],
    ["content", "media", true],
  ],
  media: [
    ["schema", "schema"],
    ["itemSchema", "schema"],
    ["encoding", "encoding", true],
    ["itemEncoding", "encoding"],
    ["prefixEncoding", "encoding", true],
  ],
  encoding: [
    ["headers", "parameter", true],
    ["encoding", "encoding", true],
    ["itemEncoding", "encoding"],
    ["prefixEncoding", "encoding", true],
  ],
};

export function createOpenApiRefResolver(
  document: OpenApiDocument | Record<string, any>,
  rootBase = documentBaseUri(document, documentVersion(document.openapi)) ?? fallbackBase,
): OpenApiRefResolver {
  const resources = new Map<string, object>([[rootBase, document]]);
  const anchors = new Map<string, Map<string, unknown>>();
  const visited = new WeakMap<object, Set<string>>();

  const index = (value: unknown, baseUri: string): void => {
    if (!value || typeof value !== "object") return;
    const objectValue = value as Record<string, any>;
    const id = resolveUri(objectValue.$id, baseUri);
    const resourceUri = id ?? baseUri;
    const previouslyVisited = visited.get(objectValue) ?? new Set<string>();
    if (previouslyVisited.has(resourceUri)) return;
    previouslyVisited.add(resourceUri);
    visited.set(objectValue, previouslyVisited);

    if (id !== undefined) resources.set(resourceUri, objectValue);
    const resourceAnchors = anchors.get(resourceUri) ?? new Map<string, unknown>();
    if (typeof objectValue.$anchor === "string") {
      resourceAnchors.set(objectValue.$anchor, objectValue);
    }
    if (typeof objectValue.$dynamicAnchor === "string") {
      resourceAnchors.set(objectValue.$dynamicAnchor, objectValue);
    }
    anchors.set(resourceUri, resourceAnchors);

    for (const keyword of [
      "additionalProperties",
      "unevaluatedProperties",
      "propertyNames",
      "additionalItems",
      "unevaluatedItems",
      "contains",
      "not",
      "if",
      "then",
      "else",
      "contentSchema",
    ])
      index(objectValue[keyword], resourceUri);
    for (const keyword of ["items", "prefixItems", "allOf", "anyOf", "oneOf"]) {
      const children = objectValue[keyword];
      if (Array.isArray(children)) {
        for (const child of children) index(child, resourceUri);
      } else index(children, resourceUri);
    }
    for (const keyword of [
      "$defs",
      "definitions",
      "properties",
      "patternProperties",
      "dependentSchemas",
      "dependencies",
    ]) {
      for (const child of Object.values(objectValue[keyword] ?? {})) {
        if (!Array.isArray(child)) index(child, resourceUri);
      }
    }
  };

  if (
    "openapi" in document ||
    "paths" in document ||
    "components" in document ||
    "webhooks" in document
  ) {
    const seen = new WeakMap<object, Set<OpenApiObjectPosition>>();
    function visit(value: unknown, position: OpenApiObjectPosition) {
      if (!value || typeof value !== "object") return;
      const object = value as Record<string, unknown>;
      const positions = seen.get(object) ?? new Set<OpenApiObjectPosition>();
      if (positions.has(position)) return;
      positions.add(position);
      seen.set(object, positions);
      for (const [key, childPosition, collection] of openApiChildren[position]) {
        const child = object[key];
        const children = collection ? Object.values(child ?? {}) : [child];
        for (const entry of children) {
          if (childPosition === "schema") index(entry, rootBase);
          else visit(entry, childPosition);
        }
      }
      if (position === "callback") {
        for (const [key, entry] of Object.entries(object)) {
          if (!key.startsWith("x-") && key !== "$ref") visit(entry, "path");
        }
      }
    }
    visit(document, "document");
  } else index(document, rootBase);

  function resolveSchema(ref: string, baseUri = rootBase): ResolvedSchema | undefined {
    let target: URL;
    try {
      target = new URL(ref, baseUri);
    } catch {
      return undefined;
    }

    const resourceUri = new URL(target.href);
    const fragment = decodeFragment(resourceUri.hash.slice(1));
    resourceUri.hash = "";
    const resource = resources.get(resourceUri.href);
    if (!resource) return undefined;
    let effectiveBase = resourceUri.href;
    if (!fragment) return { schema: resource, baseUri: effectiveBase };
    if (!fragment.startsWith("/")) {
      const schema = anchors.get(effectiveBase)?.get(fragment);
      return schema === undefined ? undefined : { schema, baseUri: effectiveBase };
    }

    let value: unknown = resource;
    for (const segment of fragment.slice(1).split("/")) {
      if (!value || typeof value !== "object") return undefined;
      const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
      if (!Object.hasOwn(value, key)) return undefined;
      value = (value as Record<string, unknown>)[key];
      if (value && typeof value === "object") {
        const id = (value as Record<string, unknown>).$id;
        const nextBase = resolveUri(id, effectiveBase);
        if (nextBase && visited.get(value)?.has(nextBase)) effectiveBase = nextBase;
      }
    }
    return value === undefined ? undefined : { schema: value, baseUri: effectiveBase };
  }
  return Object.assign((ref: string, baseUri?: string) => resolveSchema(ref, baseUri)?.schema, {
    resolveSchema,
  });
}

export function resolveReferencedSchema(
  resolve: OpenApiRefResolver | undefined,
  ref: string,
  baseUri: string | undefined,
): ResolvedSchema | undefined {
  if (resolve?.resolveSchema) return resolve.resolveSchema(ref, baseUri);
  const schema = resolve?.(ref, baseUri);
  if (schema === undefined) return;
  const id =
    schema && typeof schema === "object" ? (schema as Record<string, unknown>).$id : undefined;
  return { schema, baseUri: resolveSchemaBaseUri(id, baseUri) };
}

export function resolveSchemaBaseUri(id: unknown, baseUri: string | undefined) {
  return resolveUri(id, baseUri ?? fallbackBase) ?? baseUri;
}

function resolveUri(uri: unknown, baseUri: string): string | undefined {
  if (typeof uri !== "string") return undefined;
  try {
    const resolved = new URL(uri, baseUri);
    resolved.hash = "";
    return resolved.href;
  } catch {
    return undefined;
  }
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

export function resolveObjectReference(
  value: unknown,
  resolveRef?: (ref: string) => unknown,
): unknown {
  if (!resolveRef || !isRef(value)) return value;
  const seen = new Set<string>();
  while (isRef(value)) {
    if (seen.has(value.$ref)) return value;
    seen.add(value.$ref);
    const target = resolveRef(value.$ref);
    if (target === undefined) return value;
    value = target;
  }
  return value;
}

function normalizeParameter(param: Record<string, any>): Record<string, any> {
  return {
    ...param,
    name: param.name,
    in: param.in,
    required: param.required ?? param.in === "path",
  };
}
