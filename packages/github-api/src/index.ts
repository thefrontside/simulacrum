import { createRequire } from "node:module";
import {
  createFoundationSimulationServer,
  type OpenApiHandlersFor,
  type OpenApiUnhandledResponsePreference,
  type OpenApiStartupGenerateTypesOptions,
  type SimulationHandlers,
  type FoundationSimulatorWithTypeGeneration,
  type SimulationStore as FoundationSimulationStore,
} from "@simulacrum/foundation-simulator";
import { foundationCLI } from "@simulacrum/foundation-simulator/cli";
import { description, name, version, type ModelOf } from "@simulacrum/foundation-simulator/router";

import {
  type ExtendedSimulationStore,
  extendStore as mergeStoreConfig,
  type GitHubExtendStoreInput,
} from "./store/index.ts";
import { extendRouter } from "./extend-api.ts";
import { openapi } from "./rest/index.ts";
import { type GitHubInitialStore, gitubInitialStoreSchema } from "./store/entities.ts";
import type { SchemaFile } from "./utils.ts";

const pkg: {
  name: "@simulacrum/github-api-simulator";
  version: string;
} = createRequire(import.meta.url)("../package.json");

export const githubCLI: ReturnType<
  typeof foundationCLI<"@simulacrum/github-api-simulator", readonly [ReturnType<typeof version>]>
> = foundationCLI(name(pkg.name), description("Simulate the GitHub API."), version(pkg.version));

export type InitialState = GitHubInitialStore;

export type GitHubOpenApiHandlers<RestDocument> = SimulationHandlers &
  OpenApiHandlersFor<RestDocument>;

type FoundationRouter = Parameters<
  NonNullable<Parameters<typeof createFoundationSimulationServer>[0]["extendRouter"]>
>[0];

export type GitHubSimulatorArgs<RestDocument = unknown> = Partial<ModelOf<typeof githubCLI>> & {
  initialState?: GitHubInitialStore;
  apiUrl?: string;
  apiSchema?: SchemaFile | string;
  responseForUnhandledRoutes?: OpenApiUnhandledResponsePreference;
  generateTypes?: OpenApiStartupGenerateTypesOptions;
  extend?: {
    extendStore?: GitHubExtendStoreInput;
    openapiHandlers?: (
      simulationStore: ExtendedSimulationStore,
    ) => GitHubOpenApiHandlers<RestDocument>;
    extendRouter?: (router: FoundationRouter, simulationStore: ExtendedSimulationStore) => void;
  };
};

// derive the concrete generic parameters from the exported ExtendedSimulationStore
type _GitHubSchema =
  ExtendedSimulationStore extends FoundationSimulationStore<infer S, infer _A, infer _Sel>
    ? S
    : never;
type _GitHubActions =
  ExtendedSimulationStore extends FoundationSimulationStore<infer _S, infer A, infer _Sel>
    ? A
    : never;
type _GitHubSelectors =
  ExtendedSimulationStore extends FoundationSimulationStore<infer _S, infer _A, infer Sel>
    ? Sel
    : never;

export const simulation = <RestDocument = unknown>(
  args: GitHubSimulatorArgs<RestDocument> = {},
): FoundationSimulatorWithTypeGeneration<ExtendedSimulationStore> => {
  const parsedInitialState = !args?.initialState
    ? undefined
    : gitubInitialStoreSchema.parse(args?.initialState);
  const extendStoreConfig = mergeStoreConfig(parsedInitialState, args?.extend?.extendStore);

  return createFoundationSimulationServer<_GitHubSchema, _GitHubActions, _GitHubSelectors>({
    port: args.port ?? 3300,
    ...(args.protocol !== undefined && { protocol: args.protocol }),
    ...(args.delayResponses !== undefined && { delayResponses: args.delayResponses }),
    simulationContextPage: "/_simulation",
    extendStore: extendStoreConfig,
    extendRouter: extendRouter(args?.extend?.extendRouter),
    openapi: openapi(
      parsedInitialState,
      args?.apiUrl ?? "/",
      args?.apiSchema ?? "api.github.com.json",
      args?.extend?.openapiHandlers,
      args?.generateTypes,
      args?.responseForUnhandledRoutes,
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
