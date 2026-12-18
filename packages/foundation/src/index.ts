import express from "express";
import cors from "cors";
import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction as ExpressNextFunction,
} from "express";
import type { Server, IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { fdir } from "fdir";
import fs from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { defu } from "defu";
import { z } from "zod";
import {
  parseOpenApiSpec,
  generateOpenApiTypes,
  createMockResponseGenerator,
  buildRequestValidators,
  selectResponse,
  selectResponseContent,
  responseStatusCodes,
  defaultResponseStatus,
} from "./openapi/index.ts";
import type { GenerateOpenApiTypesOptions } from "./openapi/index.ts";
import { checkTypeOutputPaths } from "./openapi/generate.ts";
import type { OpenApiUnhandledResponsePreference } from "./openapi/mock.ts";
import { isJsonMediaType, warnForStreaming } from "./openapi/response.ts";
import { openApiSchemaToZod } from "./openapi/schema.ts";
import type { OpenApiFormatValidators } from "./openapi/schema.ts";
import type { OpenApiDocument, Operation } from "./openapi/parser.ts";
import { normalizeOpenApiPath } from "./openapi/parser.ts";
import type { ParsedRequestData, RawRequestData } from "./openapi/index.ts";
import type {
  OpenApiOperationId,
  OpenApiRequestFor,
  OpenApiRequestForPath,
  OpenApiResponseFor,
  OpenApiResponseForPath,
} from "./openapi/static-types.ts";
export type {
  OpenApiOperationForPath,
  OpenApiRequestForPath,
  OpenApiResponseBodyFor,
  OpenApiResponseForPath,
  OpenApiSchemaType,
} from "./openapi/static-types.ts";
export type { OpenApiFormatValidator, OpenApiFormatValidators } from "./openapi/schema.ts";
export type { OpenApiUnhandledResponsePreference } from "./openapi/mock.ts";
export type { OpenApi32Document, OpenApiVersion } from "./openapi/document.ts";
export type { ParsedRequestData } from "./openapi/index.ts";
import { isExpressMethod } from "./methods.ts";
import { createSimulationStore } from "./store/index.ts";
import type {
  SimulationStore,
  ExtendSimulationActionsInput,
  ExtendSimulationActions,
  ExtendSimulationSelectorsInput,
  ExtendSimulationSelectors,
  ExtendSimulationTaskInput,
  ExtendSimulationTasks,
  ExtendSimulationActionsInputLoose,
  ExtendSimulationSelectorsInputLoose,
  ExtendStoreConfig,
} from "./store/index.ts";
import type {
  ExtendSimulationSchemaInput,
  ExtendSimulationSchema,
  SimulationRoute,
} from "./store/schema.ts";
import type { RecursivePartial } from "./store/types.ts";
import { apiProxy } from "./middleware/proxy.ts";
import { delayMiddleware } from "./middleware/delay.ts";
import { generateRoutesHTML, routeDetailUrl } from "./routeTemplate.ts";
import { createAppServer } from "./server.ts";
import { createDiagnosticEvents } from "./diagnostic-events.ts";
import { sleep, type IdProp } from "starfx";
export { foundationCLI, foundationCLIOptions, runFoundationCLI } from "./cli.ts";

function isSimulationPath(pathname: string | undefined) {
  return /^\/_simulation(?:\/|$)/i.test(pathname ?? "");
}

export type OpenApiHandlerResponse<Body = unknown, Status extends number = number> = {
  status: Status;
  json: Body;
};

export type OpenApiHandlerReturn<Body = unknown, Status extends number = number> =
  | void
  | OpenApiHandlerResponse<Body, Status>
  | ExpressResponse
  | Promise<void | OpenApiHandlerResponse<Body, Status> | ExpressResponse>;

export interface RouteContractResponse {
  description?: string;
  contentType?: string;
  schema?: z.ZodType;
  example?: unknown;
}

/** Descriptive I/O schemas for a non-OpenAPI route, keyed by `method:/route`. */
export interface RouteContract {
  request?: Partial<Record<"params" | "query" | "headers" | "cookies" | "body", z.ZodType>>;
  responses?: Record<string, RouteContractResponse>;
}

export type OpenApiHandler<
  Body = unknown,
  Status extends number = number,
  RequestData = ParsedRequestData,
> = (
  parsed: RequestData,
  request: ExpressRequest,
  response: ExpressResponse,
  next: ExpressNextFunction,
  routeMetadata: SimulationRoute,
) => OpenApiHandlerReturn<Body, Status>;

export type OpenApiHandlerFor<Document, OperationId extends PropertyKey> = (
  parsed: OpenApiRequestFor<Document, OperationId>,
  request: ExpressRequest,
  response: ExpressResponse,
  next: ExpressNextFunction,
  routeMetadata: SimulationRoute,
) => OpenApiHandlerReturnFor<Document, OperationId>;

export type OpenApiHandlerForPath<
  Document,
  Path extends keyof DocumentPaths<Document>,
  Method extends PropertyKey,
> = (
  parsed: OpenApiRequestForPath<Document, Path, Method>,
  request: ExpressRequest,
  response: ExpressResponse,
  next: ExpressNextFunction,
  routeMetadata: SimulationRoute,
) => OpenApiHandlerReturnForPath<Document, Path, Method>;

export type OpenApiHandlerReturnForPath<
  Document,
  Path extends keyof DocumentPaths<Document>,
  Method extends PropertyKey,
> =
  | void
  | ExpressResponse
  | OpenApiResponseForPath<Document, Path, Method>
  | Promise<void | ExpressResponse | OpenApiResponseForPath<Document, Path, Method>>;

export type OpenApiHandlersFor<Document> = Partial<{
  [OperationId in OpenApiOperationId<Document>]: OpenApiHandlerFor<Document, OperationId>;
}>;

type DocumentPaths<Document> = Document extends { paths: infer Paths extends object } ? Paths : {};

export type OpenApiHandlerReturnFor<Document, OperationId extends PropertyKey> =
  | void
  | ExpressResponse
  | OpenApiResponseFor<Document, OperationId>
  | Promise<void | ExpressResponse | OpenApiResponseFor<Document, OperationId>>;

// Keep the public handler map compatible with operation-specific request types.
type SimulationHandlerFunctions = {
  bivarianceHack(
    parsed: ParsedRequestData,
    request: ExpressRequest,
    response: ExpressResponse,
    next: ExpressNextFunction,
    routeMetadata: SimulationRoute,
  ): OpenApiHandlerReturn;
}["bivarianceHack"];
export type SimulationHandlers = Record<string, SimulationHandlerFunctions>;

export type {
  ExtendSimulationActions,
  ExtendSimulationActionsInput,
  ExtendSimulationSelectors,
  ExtendSimulationSelectorsInput,
  ExtendSimulationActionsInputLoose,
  ExtendSimulationSelectorsInputLoose,
  ExtendStoreConfig,
  ExtendSimulationSchema,
  ExtendSimulationSchemaInput,
  ExtendSimulationTaskInput,
  ExtendSimulationTasks,
  SimulationStore,
  OpenApiDocument as Document,
};

export const convertObjToProp = <T extends { [k: string]: any }>(
  arrayOfObjects: T[],
  key: IdProp = "id",
): Record<IdProp, T> =>
  arrayOfObjects.reduce(
    (final, obj: T) => {
      final[obj[key].toString()] = obj;
      return final;
    },
    {} as Record<IdProp, T>,
  );

export type { AnyState, TableOutput, IdProp } from "starfx";

export type PartialDocument = RecursivePartial<OpenApiDocument>;

// the return type after a server is listening, useful for
// referring to the running server while testing
export type FoundationSimulatorListening<ExtendedSimulationStore> = {
  server: Server<typeof IncomingMessage, typeof ServerResponse>;
  port: number | undefined;
  simulationStore: ExtendedSimulationStore;
  ensureClose: () => Promise<void>;
};

export type FoundationSimulator<ExtendedSimulationStore> = {
  listen(
    ...Parameters: Parameters<Server["listen"]> | undefined[]
  ): Promise<FoundationSimulatorListening<ExtendedSimulationStore>>;
};

export type FoundationSimulatorWithTypeGeneration<ExtendedSimulationStore> =
  FoundationSimulator<ExtendedSimulationStore> & {
    generateTypes(options: GenerateTypesOptions): Promise<void>;
  };

export type GenerateTypesOptions = Omit<GenerateOpenApiTypesOptions, "outputPath"> & {
  outputPath: string | readonly string[];
};

export type OpenApiStartupGenerateTypesOptions = Pick<
  GenerateOpenApiTypesOptions,
  "outputPath" | "exportName"
>;

const defaultSimulationPage = "/_simulation";

export function createFoundationSimulationServer<
  ExtendedSimulationSchema,
  ExtendedSimulationActions,
  ExtendedSimulationSelectors,
  ExtendedSimulationTasks = Record<string, unknown>,
>({
  port = 9000,
  protocol = "http",
  simulationContextPage = "/",
  simulationInfoPage = simulationContextPage === "/"
    ? `${defaultSimulationPage}/info`
    : `${simulationContextPage.replace(/\/$/, "")}/info`,
  simulationRoutesPage: configuredRoutesPage = simulationContextPage === "/"
    ? defaultSimulationPage
    : simulationContextPage,
  verbose,
  proxyAndSave,
  delayResponses,
  serveJsonFiles,
  routeContracts,
  openapi,
  extendStore,
  extendRouter,
}: {
  port?: number;
  protocol?: "http" | "https";
  simulationContextPage?: string;
  simulationInfoPage?: string;
  simulationRoutesPage?: string;
  verbose?: boolean;
  proxyAndSave?: string;
  delayResponses?: number | { minimum: number; maximum: number };
  serveJsonFiles?: string;
  routeContracts?: Record<string, RouteContract>;
  openapi?: {
    document: OpenApiDocument | (OpenApiDocument | PartialDocument)[];
    handlers: (
      simulationStore: SimulationStore<
        ExtendedSimulationSchema,
        ExtendedSimulationActions,
        ExtendedSimulationSelectors,
        ExtendedSimulationTasks
      >,
    ) => HandlerEntries<SimulationHandlerFunctions>;
    apiRoot?: string;
    additionalOptions?: {
      responseForUnhandledRoutes?: OpenApiUnhandledResponsePreference;
      strictSchemas?: boolean;
      formatValidators?: OpenApiFormatValidators;
      readOnlyInRequests?: "ignore" | "reject";
      generateTypes?: OpenApiStartupGenerateTypesOptions;
    };
  }[];
  extendStore?: ExtendStoreConfig<
    ExtendedSimulationSchema,
    ExtendedSimulationActions,
    ExtendedSimulationSelectors,
    ExtendedSimulationTasks
  >;
  extendRouter?(
    router: express.Router,
    simulationStore: SimulationStore<
      ExtendedSimulationSchema,
      ExtendedSimulationActions,
      ExtendedSimulationSelectors,
      ExtendedSimulationTasks
    >,
  ): void;
}) {
  return () => {
    let app = express().disable("x-powered-by");
    const dashboardPage =
      simulationContextPage === "/" ? defaultSimulationPage : simulationContextPage;
    const simulationRoutesPage = configuredRoutesPage.replace(/\/+$/, "");
    const initializeOpenApi: (() => Promise<void>)[] = [];
    let catchAllRegistered = false;
    const openapiDocuments = new Map<string, OpenApiDocument>();
    const routeDefinitions = new Map<
      string,
      { route: SimulationRoute; openapi: { operation: Operation; specId: string } | undefined }
    >();
    function recordRoute(
      route: SimulationRoute,
      openapi?: { operation: Operation; specId: string },
    ) {
      const id = normalizeRouteId(`${route.method}:${route.url}`);
      // Discovery lists the first registration for each method and path.
      if (!routeDefinitions.has(id)) routeDefinitions.set(id, { route, openapi });
    }
    const routeContractEntries = new Map(
      Object.entries(routeContracts ?? {}).map(([key, contract]) => [
        normalizeRouteId(key),
        contract,
      ]),
    );

    app.use((_req, res, next) => {
      res.append("Link", `<${simulationInfoPage}>; rel="describedby"; type="application/json"`);
      next();
    });

    function detailRouteId(pathname: string) {
      if (!pathname.toLowerCase().startsWith(`${simulationRoutesPage.toLowerCase()}/`)) return;
      const suffix = pathname.slice(simulationRoutesPage.length + 1);
      const separator = suffix.indexOf("/");
      if (separator < 1) return;
      try {
        const method = decodeURIComponent(suffix.slice(0, separator)).toLowerCase();
        return normalizeRouteId(`${method}:${decodeURIComponent(suffix.slice(separator))}`);
      } catch {
        return undefined;
      }
    }

    function isDiscoveryRequest(req: express.Request) {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      const pathname = req.path.replace(/\/$/, "");
      if (pathname.toLowerCase() === simulationInfoPage.replace(/\/$/, "").toLowerCase())
        return true;
      const routeId = detailRouteId(req.path);
      if (routeId && routeDefinitions.has(routeId)) return true;
      const specPrefix = `${simulationRoutesPage}/specs/`;
      return (
        pathname.toLowerCase().startsWith(specPrefix.toLowerCase()) &&
        openapiDocuments.has(pathname.slice(specPrefix.length))
      );
    }

    const proxy = proxyAndSave ? apiProxy(proxyAndSave) : undefined;
    if (proxy) {
      app.use((req, res, next) => {
        if (isSimulationPath(req.path) || isDiscoveryRequest(req)) return next();
        return proxy(req, res, next);
      });
    }

    app.use(
      cors((req, callback) => {
        const isPreflight =
          req.method === "OPTIONS" &&
          typeof req.headers["access-control-request-method"] === "string";
        callback(null, {
          exposedHeaders: ["Link"],
          preflightContinue: !isPreflight,
        });
      }),
    );
    app.use(express.json({ type: ["application/json", "application/*+json"], strict: false }));
    app.use(express.urlencoded({ extended: false }));
    app.use(express.text({ type: ["text/*", "application/xml", "application/*+xml"] }));
    app.use(
      express.raw({
        type: [
          "multipart/form-data",
          "application/octet-stream",
          "application/pdf",
          "image/*",
          "audio/*",
          "video/*",
        ],
      }),
    );

    let simulationStore = createSimulationStore(extendStore);
    app.use(delayMiddleware(delayResponses));

    app.use((req, _res, next) => {
      // add each response to the internal log
      simulationStore.store.dispatch(
        simulationStore.actions.simulationLog({
          method: req.method,
          url: req.url,
          query: req.query,
          body: req.body,
        }),
      );
      next();
    });

    const sendDashboard: express.RequestHandler = (_req, res) => {
      const routes = simulationStore.schema.simulationRoutes.selectTableAsList(
        simulationStore.store.getState(),
      );
      const logs = simulationStore.schema.simulationLogs.selectTableAsList(
        simulationStore.store.getState(),
      );
      if (routes.length === 0) return res.sendStatus(404);
      return res
        .status(200)
        .send(generateRoutesHTML(routes, logs, simulationInfoPage, simulationRoutesPage));
    };
    const updateDashboard: express.RequestHandler = (req, res) => {
      const entries: Record<string, Partial<SimulationRoute>> = Object.create(null);
      for (const [key, value] of Object.entries(req.body ?? {})) {
        const definition = routeDefinitions.get(key);
        const status = typeof value === "number" || typeof value === "string" ? String(value) : "";
        if (!definition || !/^[2-5]\d{2}$/.test(status)) continue;
        const defaultCode = Number(status);
        if (
          definition.route.behavior === "oas-generated" &&
          definition.openapi &&
          !selectResponse(definition.openapi.operation, defaultCode)
        )
          continue;
        entries[key] = { defaultCode };
      }
      simulationStore.store.dispatch(
        simulationStore.actions.batchUpdater([
          simulationStore.schema.simulationRoutes.patch(entries),
        ]),
      );
      res.redirect(dashboardPage);
    };

    if (extendRouter) {
      extendRouter(app, simulationStore);

      if (app?.router?.stack) {
        const layers = app.router.stack
          .map((stack) => stack.route)
          .filter((route): route is NonNullable<typeof route> => Boolean(route));

        for (let layer of layers) {
          for (const path of [layer.path].flat()) {
            const url = String(path);
            for (let stack of layer.stack) {
              if (!isExpressMethod(stack.method)) continue;
              const routeId = normalizeRouteId(`${stack.method}:${url}`);
              const contract = routeContractEntries.get(routeId);
              const responseStatuses = contract ? routeContractStatusCodes(contract) : [200];
              recordRoute({
                type: "JSON",
                behavior: "handler-backed",
                url,
                method: stack.method,
                calls: 0,
                defaultCode: defaultStatusFromCodes(responseStatuses),
                responses: responseStatuses,
              });
            }
          }
        }
      }
    }

    if (serveJsonFiles) {
      const jsonFiles = new fdir()
        .filter((path, _isDirectory) => path.endsWith(".json"))
        .withDirs()
        .withRelativePaths()
        .crawl(serveJsonFiles)
        .sync();

      if (jsonFiles.length > 0) {
        for (let jsonFile of jsonFiles) {
          const route = `/${jsonFile.slice(0, jsonFile.length - 5)}`;
          const filename = path.join(serveJsonFiles, jsonFile);
          app.get(route, function staticJson(_req, res) {
            res.setHeader("content-type", "application/json");
            fs.createReadStream(filename).pipe(res);
          });

          recordRoute({
            type: "JSON",
            behavior: "static-json",
            url: route,
            method: "get",
            calls: 0,
            defaultCode: 200,
            responses: [200],
          });
        }
      }
    }

    if (openapi) {
      const mockResponseForOperation = createMockResponseGenerator();
      for (const [specIndex, spec] of openapi.entries()) {
        const specId = `openapi-${specIndex + 1}`;
        const { document, apiRoot, additionalOptions } = spec;
        const mergedOAS = Array.isArray(document) ? mergeDocumentArray(document) : document;

        openapiDocuments.set(specId, mergedOAS);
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

        const flatHandlers = flattenHandlerObject(spec.handlers(simulationStore));

        initializeOpenApi.push(() =>
          parseOpenApiSpec(mergedOAS, apiRoot ?? "/").then((parsedSpec) => {
            const orderedRoutes = [...parsedSpec.routes.values()].sort((left, right) => {
              const isTemplate = (template: string) => /\{[^{}]+\}/.test(template);
              const literalLength = (template: string) =>
                template.replace(/\{[^{}]+\}/g, "").length;
              return (
                Number(isTemplate(left.template)) - Number(isTemplate(right.template)) ||
                literalLength(right.template) - literalLength(left.template)
              );
            });
            for (const routeInfo of orderedRoutes) {
              const { operation, method, expressPath: url } = routeInfo;
              const routeId = normalizeRouteId(`${method}:${url}`);
              const wireMethod = method.toUpperCase();
              const handler = operation.operationId
                ? flatHandlers[operation.operationId]
                : undefined;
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
              let requestValidators: ReturnType<typeof buildRequestValidators> | undefined;
              const responseSchemas = new Map<
                string,
                ReturnType<typeof openApiSchemaToZod> | null
              >();

              router.all(url, async (req, res, next) => {
                if (req.method !== wireMethod) return next("route");

                const matchedUrl = req.url;
                const requestUrl = requestUrls.get(req) ?? matchedUrl;
                req.url = requestUrl;
                const nextRoute: ExpressNextFunction = (error?: unknown) => {
                  req.url = matchedUrl;
                  next(error);
                };
                const queryStart = requestUrl.indexOf("?");
                const rawRequest: RawRequestData = {
                  params: Object.fromEntries(
                    Object.entries(req.params).map(([name, value]) => [
                      routeInfo.pathParameterAliases[name] ?? name,
                      value,
                    ]),
                  ),
                  query: req.query as Record<string, unknown>,
                  rawQuery: queryStart === -1 ? "" : requestUrl.slice(queryStart + 1),
                  headers: normalizeHeaders(req.headers),
                  cookies: parseCookies(req.headers.cookie),
                  body: req.body,
                  bodyPresent:
                    Number(req.headers["content-length"]) > 0 ||
                    req.headers["transfer-encoding"] !== undefined,
                  contentType: req.headers["content-type"],
                };
                requestValidators ??= buildRequestValidators(operation, additionalOptions);
                const validation = requestValidators.safeParse(rawRequest);
                if (!validation.success) {
                  return res.status(400).json({ err: validation.error.issues });
                }
                const parsed = validation.data;

                const routeMetadata =
                  routeDefinitions.get(routeId)?.openapi?.operation === operation
                    ? simulationStore.schema.simulationRoutes.selectById(
                        simulationStore.store.getState(),
                        { id: routeId },
                      )
                    : definition;

                if (handler) {
                  const restoreResponse = wrapOpenApiResponse(res, {
                    operation,
                    responseSchemas,
                    method: req.method,
                    verbose,
                    strictSchemas: additionalOptions?.strictSchemas,
                    formatValidators: additionalOptions?.formatValidators,
                  });
                  const nextHandler: ExpressNextFunction = (error?: unknown) => {
                    restoreResponse();
                    nextRoute(error);
                  };

                  try {
                    const result = await handler(parsed, req, res, nextHandler, routeMetadata);
                    if (isJsonHandlerResult(result))
                      return res.status(result.status).json(result.json);
                  } catch (error) {
                    nextHandler(error);
                  }
                } else {
                  const statusCode =
                    routeMetadata.url === "" ? definition.defaultCode : routeMetadata.defaultCode;
                  let responseMock: ReturnType<typeof mockResponseForOperation>;
                  try {
                    responseMock = mockResponseForOperation(
                      operation,
                      parsedSpec.document,
                      statusCode,
                      additionalOptions,
                      parsed.params,
                    );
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
              recordRoute(definition, { operation, specId });
            }
          }),
        );
      }
    }

    app.use((req, res, next) => {
      if (req.method === "OPTIONS") return res.status(204).set("Content-Length", "0").end();
      return next();
    });
    function simulationDiagnostics() {
      return {
        type: "snapshot",
        state: simulationStore.store.getState(),
      };
    }

    app.get("/_simulation/state", (_req, res) => {
      res.status(200).json(simulationDiagnostics());
    });

    app.get(simulationInfoPage, (_req, res) => {
      const routes = simulationStore.schema.simulationRoutes.selectTableAsList(
        simulationStore.store.getState(),
      );
      res.status(200).json({
        version: 1,
        dashboard: dashboardPage,
        routes: routes
          .filter((route) => route.url !== "")
          .map((route) => ({
            method: route.method.toUpperCase(),
            path: route.url,
            detailUrl: routeDetailUrl(simulationRoutesPage, route.method, route.url),
            ...(route.operationId ? { operationId: route.operationId } : {}),
            ...(route.behavior ? { behavior: route.behavior } : {}),
            ...(route.validation !== undefined ? { validation: route.validation } : {}),
            defaultStatus: route.defaultCode,
            calls: route.calls,
            responseStatuses: route.responses,
          })),
      });
    });

    app.get(`${simulationRoutesPage}/specs/:specId`, (req, res) => {
      const document = openapiDocuments.get(req.params.specId);
      if (!document) return res.status(404).json({ error: "OpenAPI document not found" });
      return res.status(200).json(document);
    });

    app.get(`${simulationRoutesPage}/:method/{*routePath}`, (req, res) => {
      // The original path preserves a final slash in the advertised route.
      const routeId = detailRouteId(req.path);
      if (!routeId) return res.status(404).json({ error: "Route not found" });
      const route = simulationStore.schema.simulationRoutes.selectById(
        simulationStore.store.getState(),
        { id: routeId },
      );
      if (!route || route.url === "") return res.status(404).json({ error: "Route not found" });

      const openapiOperation = routeDefinitions.get(routeId)?.openapi;
      const routeContract = routeContractEntries.get(routeId);
      const contract = openapiOperation
        ? {
            source: "openapi",
            validation: route.validation,
            operationId: openapiOperation.operation.operationId,
            operation: openapiOperation.operation,
            request: {
              parameters: openapiOperation.operation.parameters ?? [],
              body: openapiOperation.operation.requestBody,
            },
            responses: openapiOperation.operation.responses,
            documentUrl: `${simulationRoutesPage}/specs/${openapiOperation.specId}`,
          }
        : routeContract
          ? serializeRouteContract(routeContract)
          : null;

      return res.status(200).json({
        method: route.method.toUpperCase(),
        path: route.url,
        ...(route.operationId ? { operationId: route.operationId } : {}),
        ...(route.behavior ? { behavior: route.behavior } : {}),
        ...(route.validation !== undefined ? { validation: route.validation } : {}),
        defaultStatus: route.defaultCode,
        responseStatuses: route.responses,
        contract,
      });
    });

    async function registerOpenApiRoutes() {
      for (const initialize of initializeOpenApi) await initialize();
    }

    let ready: Promise<void> | undefined;
    const ensureReady = () =>
      (ready ??= Promise.all([
        simulationStore.store.run(function* () {
          // Give the store's child scopes a chance to initialize.
          yield* sleep(0);
        }),
        registerOpenApiRoutes(),
      ]).then(() => {
        const routes = Object.fromEntries(
          [...routeDefinitions].map(([id, { route }]) => [id, route]),
        );
        simulationStore.store.dispatch(
          simulationStore.actions.batchUpdater([
            simulationStore.schema.simulationRoutes.add(routes),
          ]),
        );
      }));

    const genericAppServer = createAppServer(app, protocol);
    const diagnosticEvents = createDiagnosticEvents(simulationStore.store, simulationDiagnostics);
    genericAppServer.on("upgrade", (request, socket, head) => {
      const pathname = URL.parse(request.url ?? "", "http://localhost")?.pathname;
      if (pathname === "/_simulation/events") {
        diagnosticEvents.upgrade(request, socket, head);
      } else if (proxy && !isSimulationPath(pathname) && socket instanceof Socket) {
        proxy.upgrade(request, socket, head);
      } else if (genericAppServer.listenerCount("upgrade") === 1) {
        socket.destroy();
      }
    });

    return {
      generateTypes: async (options: GenerateTypesOptions) => {
        const documents = [...openapiDocuments.values()];
        const outputPaths =
          typeof options.outputPath === "string" ? [options.outputPath] : [...options.outputPath];

        if (documents.length === 0) {
          throw new Error("Cannot generate OpenAPI types without an OpenAPI document");
        }
        if (documents.length !== outputPaths.length) {
          throw new Error(
            `Expected ${documents.length} OpenAPI type output paths, received ${outputPaths.length}`,
          );
        }
        checkTypeOutputPaths(outputPaths);

        await Promise.all(
          documents.map((document, index) =>
            generateOpenApiTypes(document, {
              ...options,
              outputPath: outputPaths[index]!,
            }),
          ),
        );
      },
      listen: async (...listenArgs: Parameters<typeof genericAppServer.listen> | undefined[]) => {
        const jobs = (openapi ?? []).flatMap(({ document, additionalOptions }) => {
          const options = additionalOptions?.generateTypes;
          if (!options) return [];
          const mergedDocument = Array.isArray(document) ? mergeDocumentArray(document) : document;
          return [{ document: mergedDocument, options }];
        });
        checkTypeOutputPaths(jobs.map(({ options }) => options.outputPath));
        await Promise.all(
          jobs.map(({ document, options }) =>
            generateOpenApiTypes(document, { ...options, skipIfUnchanged: true }),
          ),
        );
        await ensureReady();

        // Register dashboards after API handlers so an API operation at the same
        // path wins, while unknown API paths can still fall through to the page.
        if (!catchAllRegistered) {
          catchAllRegistered = true;
          if (simulationContextPage !== defaultSimulationPage) {
            app.get(defaultSimulationPage, sendDashboard);
            app.post(defaultSimulationPage, updateDashboard);
          }
          app.get(simulationContextPage, sendDashboard);
          app.post(simulationContextPage, updateDashboard);
          app.all("/{*splat}", (_req, res) => res.status(404).json({ error: "not found" }));
        }

        // over and above the `net` listen behavior, allow setting:
        if (listenArgs.length === 0) {
          // no args, use default port
          listenArgs = [port];
        }
        if (listenArgs[0] === undefined) {
          // if someone wants to force using the default port
          // but also set a callback, then they may pass the first arg as undefined
          listenArgs[0] = port;
        }
        const server = genericAppServer;
        const callback = listenArgs.at(-1);
        // Give each attempt its own listener so cleanup only removes that attempt's callback.
        const onListening = typeof callback === "function" ? callback.bind(server) : undefined;
        if (onListening) listenArgs[listenArgs.length - 1] = onListening;

        try {
          server.listen(...listenArgs);
          if (!server.listening) {
            await once(server, "listening");
          }
        } catch (error) {
          if (onListening) server.off("listening", onListening);
          throw error;
        }

        const address = server.address();
        return {
          server,
          port:
            address && typeof address !== "string" && "port" in address ? address.port : undefined,
          simulationStore,
          ensureClose: async () => {
            await Promise.all([
              diagnosticEvents.close(),
              new Promise<void>((resolve) => {
                server.once("close", resolve);
                server.closeIdleConnections();
                server.closeAllConnections();
                server.close();
              }),
            ]);
            // it takes a bit to close the server, but there is not a method
            //  that will cleanly await that process
            await new Promise((resolve) => setTimeout(resolve, 20));
          },
        };
      },
    };
  };
}

const mergeDocumentArray = (_documents: (OpenApiDocument | PartialDocument)[]): OpenApiDocument => {
  const versions = new Set(
    _documents.map((doc) => doc.openapi?.split(".").slice(0, 2).join(".")).filter(Boolean),
  );
  if (versions.size > 1)
    throw new Error("Use separate openapi entries for different OpenAPI versions");
  const document = defu({}, ..._documents);
  return document as OpenApiDocument;
};

type HandlerEntries<Handler> = { [name: string]: Handler | HandlerEntries<Handler> };

function flattenHandlerObject<Handler>(
  entries: HandlerEntries<Handler>,
  prefix?: string,
): Record<string, Handler> {
  const result: Record<string, Handler> = Object.create(null);
  for (const [key, handler] of Object.entries(entries)) {
    const name = prefix ? `${prefix}/${key}` : key;
    if (typeof handler === "function") {
      result[name] = handler;
    } else {
      Object.assign(result, flattenHandlerObject(handler as HandlerEntries<Handler>, name));
    }
  }
  return result;
}

function normalizeRouteId(routeId: string): string {
  const separator = routeId.indexOf(":");
  if (separator < 0) return routeId.toLowerCase();
  const method = routeId.slice(0, separator).toLowerCase();
  const routePath = routeId.slice(separator + 1);
  return `${method}:${routePath.startsWith("/") ? routePath : `/${routePath}`}`;
}

function serializeRouteContract(contract: RouteContract) {
  const request = Object.fromEntries(
    Object.entries(contract.request ?? {}).map(([location, schema]) => [
      location,
      toJsonSchema(schema, "input"),
    ]),
  );
  const responses = Object.fromEntries(
    Object.entries(contract.responses ?? {}).map(([status, response]) => [
      status,
      {
        ...(response.description ? { description: response.description } : {}),
        contentType: response.contentType ?? "application/json",
        ...(response.schema ? { schema: toJsonSchema(response.schema, "output") } : {}),
        ...(response.example !== undefined ? { example: response.example } : {}),
      },
    ]),
  );
  return { source: "zod", request, responses };
}

function routeContractStatusCodes(contract: RouteContract): number[] {
  const statuses = new Set<number>();
  for (const key of Object.keys(contract.responses ?? {})) {
    if (/^\d{3}$/.test(key)) statuses.add(Number(key));
    else if (/^[1-5]XX$/.test(key)) statuses.add(Number(key[0]) * 100);
  }
  if (statuses.size === 0 && contract.responses?.default) statuses.add(200);
  return [...statuses].sort((a, b) => a - b);
}

function defaultStatusFromCodes(statuses: number[]): number {
  return statuses.find((status) => status >= 200 && status < 300) ?? statuses[0] ?? 200;
}

function toJsonSchema(schema: z.ZodType, io: "input" | "output") {
  try {
    return z.toJSONSchema(schema, { io });
  } catch (error) {
    return {
      unavailable:
        error instanceof Error ? error.message : "Unable to convert schema to JSON Schema",
    };
  }
}

function validateResponse(
  body: unknown,
  operation: Operation,
  statusCode: number,
  contentType?: string,
  responseSchemas?: Map<string, ReturnType<typeof openApiSchemaToZod> | null>,
  strictSchemas?: boolean,
  formatValidators?: OpenApiFormatValidators,
): { success: true } | { success: false; errors: any[] } {
  const selectedResponse = selectResponse(operation, statusCode);
  if (!selectedResponse) {
    return { success: true };
  }

  const mediaType = selectResponseContent(selectedResponse.response, contentType);
  if (!mediaType) {
    if (contentType && selectedResponse.response.content) {
      return {
        success: false,
        errors: [{ message: `Unsupported response content type: ${contentType}` }],
      };
    }
    return { success: true };
  }
  if (warnForStreaming(operation, mediaType, contentType)) {
    return { success: true };
  }
  if (mediaType.entry.schema === undefined) {
    return { success: true };
  }

  const cacheKey = `${selectedResponse.key}:${mediaType.mediaType}`;
  let responseSchema = responseSchemas?.get(cacheKey);
  if (responseSchema === undefined) {
    responseSchema = openApiSchemaToZod(mediaType.entry.schema, {
      mode: "response",
      version: operation.version,
      baseUri: operation.baseUri,
      ...(strictSchemas ? { strictSchemas: true } : {}),
      ...(formatValidators ? { formatValidators } : {}),
      ...(operation.resolveRef ? { resolveRef: operation.resolveRef } : {}),
    });
    responseSchemas?.set(cacheKey, responseSchema);
  }

  if (!responseSchema) return { success: true };
  const wireBody = Buffer.isBuffer(body) ? body.toString("utf8") : body;
  let decodedBody = wireBody;
  if (typeof wireBody === "string" && contentType && isJsonMediaType(contentType)) {
    try {
      decodedBody = JSON.parse(wireBody);
    } catch {
      return { success: false, errors: [{ message: "Invalid JSON response body" }] };
    }
  }
  const result = responseSchema.safeParse(decodedBody);
  if (result.success) {
    return { success: true };
  }
  return { success: false, errors: result.error.issues };
}

function normalizeOpenApiUrl(url: string): string {
  const queryStart = url.indexOf("?");
  const pathname = queryStart < 0 ? url : url.slice(0, queryStart);
  const query = queryStart < 0 ? "" : url.slice(queryStart);
  return normalizeOpenApiPath(pathname) + query;
}

function wrapOpenApiResponse(
  res: ExpressResponse,
  options: {
    operation: Operation;
    responseSchemas: Map<string, ReturnType<typeof openApiSchemaToZod> | null>;
    method: string;
    verbose: boolean | undefined;
    strictSchemas: boolean | undefined;
    formatValidators: OpenApiFormatValidators | undefined;
  },
): () => void {
  const { operation, responseSchemas, method, verbose, strictSchemas, formatValidators } = options;
  const originalSend = res.send;
  const originalEnd = res.end;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    res.send = originalSend;
    res.end = originalEnd;
  };
  const ensureContentType = () => {
    if (res.get("content-type")) return;
    const selected = selectResponse(operation, res.statusCode);
    const mediaType = selectResponseContent(selected?.response)?.mediaType;
    if (mediaType) res.set("Content-Type", mediaType);
  };

  res.send = (body: unknown) => {
    ensureContentType();
    return originalSend.call(res, body);
  };
  res.end = ((chunk?: unknown, encoding?: BufferEncoding | (() => void), callback?: () => void) => {
    if (!res.headersSent && method !== "HEAD" && ![204, 205, 304].includes(res.statusCode)) {
      ensureContentType();
      const result = validateResponse(
        typeof chunk === "string" && typeof encoding === "string"
          ? Buffer.from(chunk, encoding)
          : typeof chunk === "function"
            ? undefined
            : chunk,
        operation,
        res.statusCode,
        res.get("content-type"),
        responseSchemas,
        strictSchemas,
        formatValidators,
      );
      if (!result.success) {
        if (verbose) console.dir({ errors: result.errors, operation }, { depth: 10 });
        const status = res.statusCode;
        restore();
        res.removeHeader("ETag");
        res.removeHeader("Content-Length");
        res.removeHeader("Content-Encoding");
        const done =
          typeof chunk === "function"
            ? chunk
            : typeof encoding === "function"
              ? encoding
              : callback;
        if (done) res.once("finish", () => done.call(res));
        return res
          .status(502)
          .type("application/json")
          .json({
            status: 502,
            err: result.errors,
            response: { status, json: chunk },
            operation,
          });
      }
    }
    return Reflect.apply(originalEnd, res, [chunk, encoding, callback]);
  }) as ExpressResponse["end"];

  return restore;
}

function isJsonHandlerResult(value: unknown): value is { status: number; json: unknown } {
  return Boolean(
    value &&
    typeof value === "object" &&
    "status" in value &&
    typeof value.status === "number" &&
    "json" in value,
  );
}

function normalizeHeaders(headers: ExpressRequest["headers"]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

function parseCookies(header: string | undefined): Record<string, unknown> {
  if (!header) return {};
  return Object.fromEntries(
    header.split(";").flatMap((part) => {
      const separator = part.indexOf("=");
      if (separator < 0) return [];
      const name = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (!name) return [];
      try {
        return [[name, decodeURIComponent(value)] as const];
      } catch {
        // Keep malformed cookie values opaque rather than failing unrelated routes.
        return [[name, value] as const];
      }
    }),
  );
}

/**
 * Configures and immediately starts the foundation simulation server.
 */
export async function startFoundationSimulationServer<
  ExtendedSimulationSchema,
  ExtendedSimulationActions,
  ExtendedSimulationSelectors,
  ExtendedSimulationTasks,
>(
  arg: Parameters<
    // eslint has a parsing error which means we can't fix this
    //  it is however valid TypeScript
    typeof createFoundationSimulationServer<
      ExtendedSimulationSchema,
      ExtendedSimulationActions,
      ExtendedSimulationSelectors,
      ExtendedSimulationTasks
    >
  >[0],
): Promise<{
  server: Server<typeof IncomingMessage, typeof ServerResponse>;
  port?: number | undefined;
  simulationStore: SimulationStore<
    ExtendedSimulationSchema,
    ExtendedSimulationActions,
    ExtendedSimulationSelectors,
    ExtendedSimulationTasks
  >;
  ensureClose: () => Promise<void>;
}> {
  let simulation = createFoundationSimulationServer(arg)();
  return simulation.listen().then((s) => {
    console.log(`Foundation simulation server started on port ${s.port}`);
    return s;
  });
}
