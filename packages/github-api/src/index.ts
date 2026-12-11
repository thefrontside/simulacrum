import {
  createFoundationSimulationServer,
  type SimulationHandlers,
  type FoundationSimulator,
} from "@simulacrum/foundation-simulator";

import {
  type ExtendedSimulationStore,
  extendStore as mergeStoreConfig,
  type GitHubExtendStoreInput,
  type GitHubSchema,
  type GitHubActions,
  type GitHubSelectors,
  type WebhookActions,
} from "./store/index.ts";
import { extendRouter } from "./extend-api.ts";
import { openapi } from "./rest/index.ts";
import { type GitHubInitialStore, gitubInitialStoreSchema } from "./store/entities.ts";
import { getSchema, type SchemaFile } from "./utils.ts";
import { webhookEventNames, type GitHubWebhookDestination } from "./webhooks.ts";

export type InitialState = GitHubInitialStore;

type FoundationRouter = Parameters<
  NonNullable<Parameters<typeof createFoundationSimulationServer>[0]["extendRouter"]>
>[0];

export type GitHubSimulatorArgs<Tasks extends Record<string, unknown> = Record<string, unknown>> = {
  initialState?: GitHubInitialStore;
  apiUrl?: string;
  apiSchema?: SchemaFile | string;
  webhooks?: Record<string, string | GitHubWebhookDestination>;
  extend?: {
    extendStore?: GitHubExtendStoreInput<Tasks>;
    openapiHandlers?: (
      simulationStore: ExtendedSimulationStore<NoInfer<Tasks>>,
    ) => SimulationHandlers;
    extendRouter?: (
      router: FoundationRouter,
      simulationStore: ExtendedSimulationStore<NoInfer<Tasks>>,
    ) => void;
  };
};

export const simulation = <Tasks extends Record<string, unknown> = Record<string, unknown>>(
  args: GitHubSimulatorArgs<Tasks> = {},
): FoundationSimulator<ExtendedSimulationStore<Tasks>> => {
  const parsedInitialState = !args?.initialState
    ? undefined
    : gitubInitialStoreSchema.parse(args?.initialState);
  const apiSchema = args.apiSchema ?? "api.github.com.json";
  const document = getSchema(apiSchema);
  const hasSubscriptions = Object.values(args.webhooks ?? {}).some(
    (destination) => typeof destination !== "string" && destination.events.length > 0,
  );
  const eventNames = hasSubscriptions
    ? webhookEventNames(
        document.webhooks || document["x-webhooks"] || apiSchema === "api.github.com.json"
          ? document
          : getSchema("api.github.com.json"),
      )
    : new Set<string>();

  const extendStoreConfig = mergeStoreConfig(
    parsedInitialState,
    args.webhooks,
    eventNames,
    args.extend?.extendStore,
  );

  return createFoundationSimulationServer<
    GitHubSchema,
    GitHubActions,
    GitHubSelectors,
    Tasks & WebhookActions
  >({
    port: 3300, // default port
    simulationContextPage: "/simulation",
    extendStore: extendStoreConfig,
    extendRouter: extendRouter(args?.extend?.extendRouter),
    openapi: openapi(
      parsedInitialState,
      args?.apiUrl ?? "/",
      document,
      args?.extend?.openapiHandlers,
    ),
  })();
};

export {
  githubUserSchema,
  githubOrganizationSchema,
  githubRepositorySchema,
  githubBranchSchema,
  githubBlobSchema,
} from "./store/entities.ts";

export type { GitHubExtendStoreInput, GitHubWebhookDelivery } from "./store/index.ts";

export type { GitHubWebhookDestination, GitHubWebhookEvent } from "./webhooks.ts";
