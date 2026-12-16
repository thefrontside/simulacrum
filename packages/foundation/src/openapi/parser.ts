import type { OpenAPIV3, OpenAPIV3_1 } from "openapi-types";

export type OpenApiDocument = OpenAPIV3.Document | OpenAPIV3_1.Document;

export interface ParsedOpenApiSpec {
  document: OpenApiDocument;
  routes: Map<string, RouteInfo>;
}

export interface Operation {
  operationId: string | undefined;
  method: string;
  path: string;
  parameters: Record<string, any>[];
  requestBody?: Record<string, any> | undefined;
  responses: Record<string, any>;
  resolveRef?: (ref: string, baseUri?: string) => unknown;
}

export interface RouteInfo {
  expressPath: string;
  template: string;
  pathParameterAliases: Record<string, string>;
  method: string;
  operation: Operation;
}

export async function parseOpenApiSpec(
  document: OpenApiDocument | Record<string, any>,
  apiRoot: string = "/",
): Promise<ParsedOpenApiSpec> {
  // Route registration should not validate or dereference an entire document.
  // Schemas are resolved by the route that uses them, on first request.
  const source = document as OpenApiDocument;
  const resolveRef = createOpenApiRefResolver(source);

  const routes = new Map<string, RouteInfo>();

  if (!source.paths || typeof source.paths !== "object") {
    return { document: source, routes };
  }

  const root = apiRoot.replace(/\/+$/, "");

  for (const [path, rawPathItem] of Object.entries(source.paths)) {
    const pathItem = resolveObjectReference(rawPathItem, resolveRef);
    if (!pathItem) continue;

    const pathParameterAliases: Record<string, string> = {};
    const template = `${root}${path}`;
    const fullPath = openApiPathToExpressPath(template, pathParameterAliases);
    const pathItemRecord =
      pathItem && typeof pathItem === "object" ? (pathItem as Record<string, unknown>) : {};

    const httpMethods = [
      "head",
      "get",
      "post",
      "put",
      "delete",
      "patch",
      "options",
      "trace",
    ] as const;

    for (const method of httpMethods) {
      const operation = resolveObjectReference(pathItemRecord[method], resolveRef) as
        | OpenAPIV3.OperationObject
        | undefined;
      if (!operation) continue;
      if (source.openapi?.startsWith("3.0.") && operation.responses === undefined) {
        console.warn(
          `[OpenAPI] ${method.toUpperCase()} ${template} is missing responses required by OpenAPI 3.0`,
        );
      }

      const pathItemParams = Array.isArray(pathItemRecord.parameters)
        ? pathItemRecord.parameters
        : [];
      const opParams = operation.parameters ?? [];
      const parameters = new Map<string, Record<string, any>>();
      for (const entry of [...pathItemParams, ...opParams]) {
        const parameter = resolveObjectReference(entry, resolveRef);
        if (!parameter || typeof parameter !== "object" || isRef(parameter)) continue;
        const normalized = normalizeParameter(parameter);
        const name = normalized.in === "header" ? normalized.name?.toLowerCase() : normalized.name;
        parameters.set(`${normalized.in}:${name}`, normalized);
      }

      let requestBody: Record<string, any> | undefined;
      const resolvedRequestBody = resolveObjectReference(operation.requestBody, resolveRef);
      if (resolvedRequestBody && !isRef(resolvedRequestBody)) {
        requestBody = resolvedRequestBody;
      }

      const routeKey = `${method}:${fullPath}`;
      const op: Operation = {
        operationId: operation.operationId,
        method,
        path: fullPath,
        parameters: [...parameters.values()],
        requestBody,
        responses: Object.fromEntries(
          Object.entries(operation.responses ?? {}).map(([status, response]) => [
            status,
            resolveObjectReference(response, resolveRef),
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

  return { document: source, routes };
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

export function createOpenApiRefResolver(
  document: OpenApiDocument | Record<string, any>,
): (ref: string, baseUri?: string) => unknown {
  const fallbackBase = "https://simulator.invalid/openapi-root";
  const rootBase = resolveUri((document as Record<string, any>).$id, fallbackBase) ?? fallbackBase;
  const resources = new Map<string, object>([[rootBase, document]]);
  const anchors = new Map<string, Map<string, unknown>>();
  const visited = new WeakMap<object, Set<string>>();

  const index = (value: unknown, baseUri: string): void => {
    if (!value || typeof value !== "object") return;
    const objectValue = value as Record<string, any>;
    const resourceUri = resolveUri(objectValue.$id, baseUri) ?? baseUri;
    const previouslyVisited = visited.get(objectValue) ?? new Set<string>();
    if (previouslyVisited.has(resourceUri)) return;
    previouslyVisited.add(resourceUri);
    visited.set(objectValue, previouslyVisited);

    if (objectValue.$id !== undefined) resources.set(resourceUri, objectValue);
    const resourceAnchors = anchors.get(resourceUri) ?? new Map<string, unknown>();
    if (typeof objectValue.$anchor === "string") {
      resourceAnchors.set(objectValue.$anchor, objectValue);
    }
    if (typeof objectValue.$dynamicAnchor === "string") {
      resourceAnchors.set(objectValue.$dynamicAnchor, objectValue);
    }
    anchors.set(resourceUri, resourceAnchors);

    for (const child of Object.values(objectValue)) index(child, resourceUri);
  };
  index(document, rootBase);

  return (ref, baseUri = rootBase) => {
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
    if (!fragment) return resource;
    if (!fragment.startsWith("/")) return anchors.get(resourceUri.href)?.get(fragment);

    let value: unknown = resource;
    for (const segment of fragment.slice(1).split("/")) {
      if (!value || typeof value !== "object") return undefined;
      const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  };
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
