import express, {
  type NextFunction as ExpressNextFunction,
  type Request as ExpressRequest,
  type Router,
} from "express";
import type { SimulationRoute } from "../store/schema.ts";
import { mergeDocumentArray, type OpenApiDocument } from "./document.ts";
import { normalizeOpenApiUrl, readOpenApiRequest, wrapOpenApiResponse } from "./express.ts";
import type { OpenApiStartupGenerateTypesOptions } from "./generate.ts";
import { flattenHandlerObject, isJsonHandlerResult, type OpenApiConfig } from "./handlers.ts";
import { createOperationValidators } from "./validation.ts";
import { createMockResponseGenerator } from "./mock.ts";
import { createMockFaker } from "./mock-sampler.ts";
import { parseOpenApiSpec, type Operation } from "./parser.ts";
import { isJsonMediaType } from "./media.ts";
import { defaultResponseStatus, responseStatusCodes } from "./response.ts";

export type OpenApiRouteSource = { operation: Operation; specId: string };

type RouteRegistration = {
  verbose: boolean | undefined;
  recordRoute(route: SimulationRoute, source: OpenApiRouteSource): string;
  getRouteMetadata(routeId: string, operation: Operation): SimulationRoute | undefined;
};

/** Sets up the OpenAPI routers and compiles operation validators on first use. */
export function mountOpenApiRoutes<Store>(
  app: Router,
  configs: readonly OpenApiConfig<Store>[],
  simulationStore: Store,
  { verbose, recordRoute, getRouteMetadata }: RouteRegistration,
) {
  const matchedRoutes = new WeakMap<ExpressRequest, string>();
  const specs = new Map(
    configs.map(({ document, handlers, apiRoot, additionalOptions }, index) => {
      const specId: string = `openapi-${index + 1}`;
      const mergedDocument = Array.isArray(document) ? mergeDocumentArray(document) : document;
      const router = express.Router({ caseSensitive: true, strict: true });
      const requestUrls = new WeakMap<ExpressRequest, string>();
      app.use((req, res, next) => {
        const url = req.url;
        requestUrls.set(req, url);
        req.url = normalizeOpenApiUrl(url);
        router(req, res, (error) => {
          req.url = url;
          next(error);
        });
      });

      return [
        specId,
        {
          document: mergedDocument,
          router,
          requestUrls,
          apiRoot,
          additionalOptions,
          generateTypes: additionalOptions?.generateTypes,
          handlers: flattenHandlerObject(handlers(simulationStore)),
        },
      ] as const;
    }),
  );

  function registerRoutes() {
    if (specs.size === 0) return;
    const faker = createMockFaker();
    for (const [specId, spec] of specs) {
      const { document, router, requestUrls, apiRoot, additionalOptions, handlers } = spec;
      const { routes } = parseOpenApiSpec(document, apiRoot ?? "/");
      const orderedRoutes = [...routes.values()].sort((left, right) => {
        const isTemplate = (template: string) => /\{[^{}]+\}/.test(template);
        const literalLength = (template: string) => template.replace(/\{[^{}]+\}/g, "").length;
        return (
          Number(isTemplate(left.template)) - Number(isTemplate(right.template)) ||
          literalLength(right.template) - literalLength(left.template)
        );
      });
      for (const routeInfo of orderedRoutes) {
        const { operation, method, expressPath: url } = routeInfo;
        const wireMethod = method.toUpperCase();
        const handler = operation.operationId ? handlers[operation.operationId] : undefined;
        const definition: SimulationRoute = {
          type: "OpenAPI",
          behavior: handler ? "handler-backed" : "oas-generated",
          ...(operation.operationId ? { operationId: operation.operationId } : {}),
          validation: true,
          url,
          method,
          calls: 0,
          defaultCode: defaultResponseStatus(operation),
          responses: responseStatusCodes(operation),
        };
        let validators: ReturnType<typeof createOperationValidators> | undefined;
        let generateMock: ReturnType<typeof createMockResponseGenerator> | undefined;

        router.all(url, async (req, res, next) => {
          if (req.method !== wireMethod) return next("route");
          matchedRoutes.set(req, routeId);

          const matchedUrl = req.url;
          const requestUrl = requestUrls.get(req) ?? matchedUrl;
          req.url = requestUrl;
          const nextRoute: ExpressNextFunction = (error?: unknown) => {
            req.url = matchedUrl;
            next(error);
          };
          const rawRequest = readOpenApiRequest(req, routeInfo.pathParameterAliases);
          validators ??= createOperationValidators(operation, additionalOptions);
          const validation = validators.parseRequest(rawRequest);
          if (!validation.success) {
            return res.status(400).json({ err: validation.error.issues });
          }
          const parsed = validation.data;

          const routeMetadata = getRouteMetadata(routeId, operation) ?? definition;

          if (handler) {
            const restoreResponse = wrapOpenApiResponse(res, {
              operation,
              validateResponse: validators.validateResponse,
              method: req.method,
              verbose,
            });
            const nextHandler: ExpressNextFunction = (error?: unknown) => {
              restoreResponse();
              nextRoute(error);
            };

            try {
              const result = await handler(parsed, req, res, nextHandler, routeMetadata);
              if (isJsonHandlerResult(result)) return res.status(result.status).json(result.json);
            } catch (error) {
              nextHandler(error);
            }
          } else {
            const statusCode =
              routeMetadata.url === "" ? definition.defaultCode : routeMetadata.defaultCode;
            let responseMock: ReturnType<NonNullable<typeof generateMock>>;
            try {
              generateMock ??= createMockResponseGenerator(
                faker,
                operation,
                document,
                additionalOptions,
              );
              responseMock = generateMock(statusCode, parsed.params);
            } catch (error) {
              return res.status(500).json({
                error: error instanceof Error ? error.message : String(error),
              });
            }
            const { status, mock, contentType } = responseMock;
            const response = res.status(status);
            if (contentType) response.set("Content-Type", contentType);
            if (responseMock.serialized !== undefined)
              return response.send(responseMock.serialized);
            if (!contentType || isJsonMediaType(contentType)) return response.json(mock);
            return response.send(mock);
          }
        });
        const routeId = recordRoute(definition, { operation, specId });
      }
    }
  }

  const documents: ReadonlyMap<
    string,
    { document: OpenApiDocument; generateTypes: OpenApiStartupGenerateTypesOptions | undefined }
  > = specs;

  let registrationError: { cause: unknown } | undefined;
  try {
    registerRoutes();
  } catch (cause) {
    // Keep the configured documents available to generateTypes() if listen() fails.
    registrationError = { cause };
  }

  return {
    documents,
    registrationError,
    matchedRouteId: (request: ExpressRequest) => matchedRoutes.get(request),
    mountDocumentRoute(path: string) {
      app.get(`${path}/:specId`, (req, res) => {
        const document = documents.get(req.params.specId)?.document;
        if (!document) return res.status(404).json({ error: "OpenAPI document not found" });
        return res.status(200).json(document);
      });
    },
  };
}
