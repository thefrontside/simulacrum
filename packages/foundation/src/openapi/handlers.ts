import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
  NextFunction as ExpressNextFunction,
} from "express";
import type { SimulationRoute } from "../store/schema.ts";
import type { OpenApiDocument, PartialDocument } from "./document.ts";
import type { OpenApiStartupGenerateTypesOptions } from "./generate.ts";
import type { ParsedRequestData } from "./validation.ts";
import type { OpenApiUnhandledResponsePreference } from "./mock.ts";
import type { OpenApiFormatValidators } from "./schema/convert.ts";
import type { OpenApiOperationId, OpenApiRequestFor, OpenApiResponseFor } from "./static-types.ts";

export type OpenApiConfig<Store> = {
  document: OpenApiDocument | (OpenApiDocument | PartialDocument)[];
  handlers: (simulationStore: Store) => HandlerEntries<SimulationHandlerFunctions>;
  apiRoot?: string;
  additionalOptions?: {
    responseForUnhandledRoutes?: OpenApiUnhandledResponsePreference;
    strictSchemas?: boolean;
    formatValidators?: OpenApiFormatValidators;
    readOnlyInRequests?: "ignore" | "reject";
    generateTypes?: OpenApiStartupGenerateTypesOptions;
  };
};

type OpenApiHandlerResponse<Body, Status extends number> = {
  status: Status;
  json: Body;
};

type OpenApiHandlerReturn<Body = unknown, Status extends number = number> =
  | void
  | OpenApiHandlerResponse<Body, Status>
  | ExpressResponse
  | Promise<void | OpenApiHandlerResponse<Body, Status> | ExpressResponse>;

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

type OpenApiHandlerFor<Document, OperationId extends PropertyKey> = (
  parsed: OpenApiRequestFor<Document, OperationId>,
  request: ExpressRequest,
  response: ExpressResponse,
  next: ExpressNextFunction,
  routeMetadata: SimulationRoute,
) => OpenApiHandlerReturnFor<Document, OperationId>;

export type OpenApiHandlersFor<Document> = Partial<{
  [OperationId in OpenApiOperationId<Document>]: OpenApiHandlerFor<Document, OperationId>;
}>;

type OpenApiHandlerReturnFor<Document, OperationId extends PropertyKey> =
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

type HandlerEntries<Handler> = { [name: string]: Handler | HandlerEntries<Handler> };

export function flattenHandlerObject<Handler>(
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

export function isJsonHandlerResult(value: unknown): value is { status: number; json: unknown } {
  return Boolean(
    value &&
    typeof value === "object" &&
    "status" in value &&
    typeof value.status === "number" &&
    "json" in value,
  );
}
