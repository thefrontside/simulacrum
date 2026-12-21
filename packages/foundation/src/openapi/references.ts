import type { OpenAPIV3 } from "openapi-types";
import { fixedMethods } from "../methods.ts";
import { documentVersion, type OpenApiDocument, type OpenApiVersion } from "./document.ts";

export interface ResolvedSchema {
  schema: unknown;
  baseUri: string | undefined;
}

export type OpenApiRefResolver = ((ref: string, baseUri?: string) => unknown) & {
  resolveSchema?: (ref: string, baseUri?: string) => ResolvedSchema | undefined;
};

export function isRef(obj: unknown): obj is OpenAPIV3.ReferenceObject {
  return Boolean(obj && typeof obj === "object" && "$ref" in obj && typeof obj.$ref === "string");
}

const fallbackBase = "https://simulator.invalid/openapi-root";

export function documentBaseUri(document: Record<string, any>, version: OpenApiVersion) {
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
