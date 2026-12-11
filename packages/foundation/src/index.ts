import express from "express";
import cors from "cors";
import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction as ExpressNextFunction,
} from "express";
import type { Server, IncomingMessage, ServerResponse } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { fdir } from "fdir";
import fs from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { defu } from "defu";
import { OpenAPIBackend } from "openapi-backend";
import type {
  Handler,
  Request,
  Document,
  Context as OpenAPIBackendContext,
  Options as OpenAPIBackendOptions,
} from "openapi-backend";
import * as addFormats from "ajv-formats";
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
import { generateRoutesHTML } from "./routeTemplate.ts";
import { createAppServer } from "./server.ts";
import { sleep, type AnyState, type IdProp } from "starfx";
export { foundationCLI, foundationCLIOptions, runFoundationCLI } from "./cli.ts";

// for use in the OpenAPI handler functions
type SimulationHandlerFunctions = (
  context: OpenAPIBackendContext,
  request: ExpressRequest,
  response: ExpressResponse,
  next: ExpressNextFunction,
  routeMetadata: SimulationRoute,
) => void;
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
  Document,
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

export type PartialDocument = RecursivePartial<Document>;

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

export function createFoundationSimulationServer<
  ExtendedSimulationSchema,
  ExtendedSimulationActions,
  ExtendedSimulationSelectors,
  ExtendedSimulationTasks = Record<string, unknown>,
>({
  port = 9000,
  protocol = "http",
  simulationContextPage = "/",
  verbose,
  proxyAndSave,
  delayResponses,
  serveJsonFiles,
  openapi,
  extendStore,
  extendRouter,
}: {
  port?: number;
  protocol?: "http" | "https";
  simulationContextPage?: string;
  verbose?: boolean;
  proxyAndSave?: string;
  delayResponses?: number | { minimum: number; maximum: number };
  serveJsonFiles?: string;
  openapi?: {
    document: Document | (Document | RecursivePartial<Document>)[];
    handlers: (
      simulationStore: SimulationStore<
        ExtendedSimulationSchema,
        ExtendedSimulationActions,
        ExtendedSimulationSelectors,
        ExtendedSimulationTasks
      >,
    ) => Record<string, Handler | Record<string, Handler>>;
    apiRoot?: string;
    additionalOptions?: {
      validate?: boolean;
      quick?: boolean;
      ajvOpts?: OpenAPIBackendOptions["ajvOpts"];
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

    if (proxyAndSave) {
      app.use(apiProxy(proxyAndSave));
    }

    app.use(cors());
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));

    let simulationStore = createSimulationStore(extendStore);
    const simulationRoutes = [] as ((s: AnyState) => void)[];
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

    if (extendRouter) {
      extendRouter(app, simulationStore);

      if (app?.router?.stack) {
        const layers = app.router.stack
          .map((stack) => stack.route)
          .filter((route): route is NonNullable<typeof route> => Boolean(route));

        for (let layer of layers) {
          for (let stack of layer.stack) {
            simulationRoutes.push(
              simulationStore.schema.simulationRoutes.add({
                [`${stack.method}:${layer.path}`]: {
                  type: "JSON",
                  url: layer.path,
                  method: stack.method as SimulationRoute["method"],
                  calls: 0,
                  defaultCode: 200,
                  responses: [200],
                },
              }),
            );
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

          simulationRoutes.push(
            simulationStore.schema.simulationRoutes.add({
              [`get:${route}`]: {
                type: "JSON",
                url: route,
                method: "get",
                calls: 0,
                defaultCode: 200,
                responses: [200],
              },
            }),
          );
        }
      }
    }

    if (openapi) {
      for (let spec of openapi) {
        let { document, handlers, apiRoot, additionalOptions } = spec;
        let mergedOAS = Array.isArray(document) ? mergeDocumentArray(document) : document;

        let api = new OpenAPIBackend({
          definition: mergedOAS,
          apiRoot: apiRoot ?? "/",
          quick: additionalOptions?.quick ?? false,
          validate: additionalOptions?.validate ?? true,
          ajvOpts: { ...additionalOptions?.ajvOpts },
          customizeAjv: (ajv) => {
            // support both ESM default export and CommonJS namespace shapes
            const _addFormats = (addFormats as any)?.default ?? addFormats;
            if (typeof _addFormats === "function") {
              _addFormats(ajv);
            }
            return ajv;
          },
        });

        // register your framework specific request handlers here
        let handlerObjectRegistration = (
          handlerEntries: Record<string, Handler | Record<string, Handler>>,
          prefix?: string,
        ) => {
          for (let [key, handler] of Object.entries(handlerEntries)) {
            if (typeof handler === "object") {
              handlerObjectRegistration(handler, key);
            } else {
              api.register(`${prefix ? `${prefix}/` : ""}${key}`, handler);
            }
          }
        };
        handlerObjectRegistration(handlers(simulationStore));

        api.register({
          validationFail: (c, _req, res) => res.status(400).json({ err: c.validation.errors }),
          // if route not in API, continue to next API or `app.all('*')` fallback
          notFound: (_c, _req, _res, next) => next(),
          notImplemented: (c, _req, res) => {
            let { status, mock } = c.api.mockResponseForOperation(
              // the route validates this exists and throws if it does not
              // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
              c.operation.operationId!,
            );
            return res.status(status).json(mock);
          },
          postResponseHandler: (
            c: OpenAPIBackendContext,
            _req: ExpressRequest,
            res: ExpressResponse,
          ) => {
            if (c?.response?.json) {
              const valid = c.api.validateResponse(c.response.json, c.operation, c.response.status);
              if (valid.errors) {
                if (verbose)
                  console.dir({ errors: valid.errors, operation: c.operation }, { depth: 10 });

                if (!res.headersSent)
                  res.status(502).json({
                    status: 502,
                    err: valid.errors,
                    response: c.response,
                    operation: c.operation,
                  });
              } else {
                if (!res.headersSent) res.status(c.response.status).json(c.response.json);
              }
            }
          },
        });

        // initialize the backend
        api.init().then((init) => {
          const router = init.router;
          const operations = router.getOperations();
          const oasSimulationRoutes = operations.reduce(
            (routes, operation) => {
              const url = `${router.apiRoot === "/" ? "" : router.apiRoot}${operation.path}`;
              routes[`${operation.method}:${url}`] = {
                type: "OpenAPI",
                url,
                method: operation.method as SimulationRoute["method"],
                calls: 0,
                defaultCode: 200,
                responses: Object.keys(operation.responses ?? {}).map((key) => parseInt(key)),
              };
              return routes;
            },
            {} as Record<string, SimulationRoute>,
          );
          simulationRoutes.push(simulationStore.schema.simulationRoutes.add(oasSimulationRoutes));
          return init;
        });
        app.use((req, res, next) => {
          const routeId = `${req.method.toLowerCase()}:${req.path}`;
          const routeMetadata = simulationStore.schema.simulationRoutes.selectById(
            simulationStore.store.getState(),
            {
              id: routeId,
            },
          );
          return api.handleRequest(req as Request, req, res, next, routeMetadata);
        });
      }
    }

    // return simulation helper page
    app.get(simulationContextPage, (_req, res) => {
      let routes = simulationStore.schema.simulationRoutes.selectTableAsList(
        simulationStore.store.getState(),
      );
      let logs = simulationStore.schema.simulationLogs.selectTableAsList(
        simulationStore.store.getState(),
      );
      if (routes.length === 0) {
        res.sendStatus(404);
      } else {
        res.status(200).send(generateRoutesHTML(routes, logs));
      }
    });
    app.post("/_simulation", (req, res) => {
      const formValue = req.body;
      const entries = {} as Record<string, Partial<SimulationRoute>>;
      for (let [key, value] of Object.entries(formValue)) {
        entries[key] = { defaultCode: parseInt(value as string) };
      }
      simulationStore.store.dispatch(
        simulationStore.actions.batchUpdater([
          simulationStore.schema.simulationRoutes.patch(entries),
        ]),
      );
      res.redirect(simulationContextPage);
    });

    function simulationDiagnostics() {
      const state = simulationStore.store.getState();
      return {
        type: "snapshot",
        state,
        routes: simulationStore.schema.simulationRoutes.selectTableAsList(state),
        logs: simulationStore.schema.simulationLogs.selectTableAsList(state),
      };
    }

    app.get("/_simulation/state", (_req, res) => {
      res.status(200).json(simulationDiagnostics());
    });

    // if no extendRouter routes or openapi routes handle this, return 404
    app.all("/{*splat}", (_req, res) => res.status(404).json({ error: "not found" }));

    // wait to start passing route records to give the store a moment to register
    //  which is technically race-y but in practice should be fine
    //  as we don't have a way to wait currently
    simulationStore.store
      .run(function* () {
        // forces some async work to allow children scopes to start, e.g. the thunks
        yield* sleep(0);
      })
      .then(() => {
        simulationStore.store.dispatch(simulationStore.actions.batchUpdater(simulationRoutes));
      });

    const genericAppServer = createAppServer(app, protocol);
    const webSocketServer = new WebSocketServer({ noServer: true });
    genericAppServer.on("upgrade", (request, socket, head) => {
      let pathname: string;
      try {
        pathname = new URL(request.url ?? "", "http://127.0.0.1").pathname;
      } catch {
        socket.destroy();
        return;
      }

      if (pathname !== "/_simulation/events") {
        socket.destroy();
        return;
      }

      const origin = request.headers.origin;
      if (origin) {
        try {
          const originHost = new URL(origin).hostname;
          const requestHost = request.headers.host
            ? new URL(`http://${request.headers.host}`).hostname
            : undefined;
          if (originHost !== requestHost) {
            socket.destroy();
            return;
          }
        } catch {
          socket.destroy();
          return;
        }
      }

      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        webSocketServer.emit("connection", client, request);
      });
    });

    webSocketServer.on("connection", (socket) => {
      const sendSnapshot = () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        try {
          socket.send(JSON.stringify(simulationDiagnostics()));
        } catch {
          socket.close(1011, "could not serialize simulation state");
        }
      };
      const unsubscribe = simulationStore.store.subscribe(sendSnapshot);
      socket.on("close", unsubscribe);
      socket.on("message", (message) => {
        try {
          if ((JSON.parse(message.toString()) as { type?: string }).type === "refresh") {
            sendSnapshot();
          }
        } catch {
          // Ignore malformed diagnostic messages.
        }
      });
      sendSnapshot();
    });

    return {
      listen: async (...listenArgs: Parameters<typeof genericAppServer.listen> | undefined[]) => {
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
            for (const socket of webSocketServer.clients) socket.terminate();
            webSocketServer.close();
            await new Promise<void>((resolve) => {
              server.once("close", resolve);
              server.closeIdleConnections();
              server.closeAllConnections();
              server.close();
            });
            // it takes a bit to close the server, but there is not a method
            //  that will cleanly await that process
            await new Promise((resolve) => setTimeout(resolve, 20));
          },
        };
      },
    };
  };
}

const mergeDocumentArray = (documents: PartialDocument[]): Document => {
  let document = defu({}, ...documents);
  return document as Document;
};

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
