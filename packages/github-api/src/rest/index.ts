import type {
  OpenApiUnhandledResponsePreference,
  OpenApiStartupGenerateTypesOptions,
  SimulationHandlers,
} from "@simulacrum/foundation-simulator";
import type { ExtendedSimulationStore } from "../store/index.ts";
import { getSchema, publicUser, type SchemaFile } from "../utils.ts";
import { blobAsBase64, fileContents, gitTrees } from "./utils.ts";

const handlers =
  (
    initialState: Record<string, any> | undefined,
    extendedHandlers:
      | ((simulationStore: ExtendedSimulationStore) => SimulationHandlers)
      | undefined,
  ) =>
  (simulationStore: ExtendedSimulationStore): SimulationHandlers => {
    if (!initialState) return {};
    return {
      // GET /app/installations
      "apps/list-installations": async () => {
        const state = simulationStore.store.getState();
        const installations = simulationStore.schema.installations.selectTableAsList(state);
        const accounts = simulationStore.schema.organizations.selectTable(state);
        return {
          status: 200,
          json: installations.map((install) => ({
            ...install,
            account: accounts[install.account] ?? null,
          })),
        };
      },
      // POST /app/installations/{installation_id}/access_tokens
      "apps/create-installation-access-token": async (_parsed, _request, _response) => {
        const repositories =
          simulationStore.selectors.allReposWithOrgs(simulationStore.store.getState()) ?? [];
        const token = "ghs_16C7e42F292c6912E7710c838347Ae178B4a";
        return {
          status: 201,
          json: {
            token,
            expires_at: "2030-07-11T22:14:10Z",
            permissions: {
              issues: "write",
              contents: "read",
            },
            repository_selection: "selected",
            repositories,
          },
        };
      },
      // L#4134 /installation/repositories
      "apps/list-repos-accessible-to-installation": async (_parsed, _request, _response) => {
        const repos =
          simulationStore.selectors.allReposWithOrgs(simulationStore.store.getState()) ?? [];
        return {
          status: 200,
          json: {
            total_count: repos.length,
            repositories: repos,
          },
        };
      },
      // GET /orgs/{org}/installation - Get an organization installation for the authenticated app
      "apps/get-org-installation": async (parsed, _request, response) => {
        const { org } = parsed.params;
        const install = simulationStore.selectors.getAppInstallation(
          simulationStore.store.getState(),
          org,
        );
        if (!install) return response.status(404).type("html").send("Not Found");
        return response.status(200).json(install);
      },
      // GET /repos/{owner}/{repo}/installation - Get a repository installation for the authenticated app
      "apps/get-repo-installation": async (parsed, _request, response) => {
        const { owner, repo } = parsed.params;
        const install = simulationStore.selectors.getAppInstallation(
          simulationStore.store.getState(),
          owner,
          repo,
        );
        if (!install) return response.status(404).type("html").send("Not Found");
        return response.status(200).json(install);
      },

      // GET /orgs/{org}/repos
      "repos/list-for-org": async (parsed, _request, response) => {
        const { org } = parsed.params;
        const repos = simulationStore.selectors.allReposWithOrgs(
          simulationStore.store.getState(),
          org,
        );
        if (!repos) return response.status(404).send("Not Found");
        return { status: 200, json: repos };
      },
      // L#29067 /repos/{owner}/{repo}/branches
      "repos/list-branches": async (_parsed, _request, _response) => {
        const branches = simulationStore.schema.branches.selectTableAsList(
          simulationStore.store.getState(),
        );
        return { status: 200, json: branches };
      },
      // GET /repos/{owner}/{repo}/commits/{ref}/status
      "repos/get-combined-status-for-ref": async (parsed, request, response) => {
        const { owner, repo, ref } = parsed.params;
        const state = simulationStore.store.getState();
        const { repositories, organizations, users } = simulationStore.schema;
        const repository = repositories
          .selectTableAsList(state)
          .find((entry) => entry.owner === owner && entry.name === repo);
        if (!repository)
          return response.status(404).json({ message: "Repository fixture does not exist" });
        const organization = organizations.selectTable(state)[owner];
        const user = users.selectTable(state)[owner];
        const host = `${request.protocol}://${request.headers.host}`;
        const ownerFixture = organization ?? (user && publicUser(user, host));
        if (!ownerFixture)
          return response.status(404).json({ message: "Repository owner fixture does not exist" });
        const { name: _name, email: _email, ...account } = ownerFixture;
        const commitUrl = `${host}/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`;
        return response.status(200).json({
          state: "success",
          statuses: [],
          sha: ref,
          total_count: 0,
          repository: { ...repository, owner: account },
          commit_url: commitUrl,
          url: `${commitUrl}/status`,
        });
      },
      // GET /repos/{owner}/{repo}/contents/{path}
      "repos/get-content": async (parsed, request, response) => {
        const { owner, repo, path } = parsed.params;
        const blob = simulationStore.selectors.getBlob(
          simulationStore.store.getState(),
          owner,
          repo,
          path,
          "path",
        );
        if (!blob) return response.status(404).json({ message: "File fixture does not exist" });
        return response.json(fileContents(blob, `${request.protocol}://${request.headers.host}`));
      },
      // GET /repos/{owner}/{repo}/git/blobs/{file_sha}
      "git/get-blob": async (parsed, request, response) => {
        const { owner, repo, file_sha } = parsed.params;
        const blob = simulationStore.selectors.getBlob(
          simulationStore.store.getState(),
          owner,
          repo,
          file_sha,
          "sha",
        );
        if (!blob) return response.status(404).json({ message: "Blob fixture does not exist" });
        return response.json(blobAsBase64(blob, `${request.protocol}://${request.headers.host}`));
      },
      // GET /repos/{owner}/{repo}/git/trees/{tree_sha}
      "git/get-tree": async (parsed, request, response) => {
        const { owner, repo, tree_sha } = parsed.params;
        const blobs = simulationStore.selectors
          .getBlobAtOwnerRepo(simulationStore.store.getState(), owner, repo)
          .filter((blob) => blob.path !== "");
        if (!blobs.length)
          return response.status(404).json({ message: "Tree fixture does not exist" });
        return response.json(
          gitTrees(blobs, `${request.protocol}://${request.headers.host}`, tree_sha),
        );
      },

      // GET /user
      "users/get-authenticated": async (_parsed, request, response) => {
        const [user] = simulationStore.schema.users.selectTableAsList(
          simulationStore.store.getState(),
        );
        if (!user)
          return response.status(401).json({ message: "No authenticated user fixture configured" });
        return response.json(publicUser(user, `${request.protocol}://${request.headers.host}`));
      },

      // GET /user/memberships/orgs
      "orgs/list-memberships-for-authenticated-user": async (_parsed, request, _response) => {
        const users = simulationStore.schema.users.selectTableAsList(
          simulationStore.store.getState(),
        );
        const user = users[0];
        const organizations = simulationStore.selectors.allGithubOrganizations(
          simulationStore.store.getState(),
        );
        return {
          status: 200,
          json: organizations.map((organization) => ({
            url: `${organization.url}/memberships`,
            state: "active",
            organization,
            role: "admin",
            organization_url: organization.url,
            user: user ? publicUser(user, `${request.protocol}://${request.headers.host}`) : null,
          })),
        };
      },
      ...(extendedHandlers ? extendedHandlers(simulationStore) : {}),
    };
  };

export const openapi = (
  initialState: Record<string, any> | undefined,
  apiRoot: string,
  apiSchema: SchemaFile | string,
  openapiHandlers: ((simulationStore: ExtendedSimulationStore) => SimulationHandlers) | undefined,
  generateTypes: OpenApiStartupGenerateTypesOptions | undefined,
  responseForUnhandledRoutes: OpenApiUnhandledResponsePreference | undefined,
) => [
  {
    document: getSchema(apiSchema),
    handlers: handlers(initialState, openapiHandlers),
    apiRoot,
    ...(generateTypes || responseForUnhandledRoutes
      ? {
          additionalOptions: {
            ...(generateTypes ? { generateTypes } : {}),
            ...(responseForUnhandledRoutes ? { responseForUnhandledRoutes } : {}),
          },
        }
      : {}),
  },
];
