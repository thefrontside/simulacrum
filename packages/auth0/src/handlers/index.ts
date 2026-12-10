import express, { type Request, type Express, type Router } from "express";
import type { ExtendedSimulationStore } from "../store/index.ts";
import { createCors } from "../middleware/create-cors.ts";
import { noCache } from "../middleware/no-cache.ts";
import { createSession } from "../middleware/session.ts";
import { defaultErrorHandler } from "../middleware/error-handling.ts";
import { createAuth0Handlers } from "./auth0-handlers.ts";
import { createOpenIdHandlers } from "./openid-handlers.ts";
import { createManagementApiHandlers } from "./management-api-handlers.ts";
import path from "path";
import { type Auth0Configuration } from "../types.ts";

const publicDir = path.join(import.meta.dirname, "..", "views", "public");
export const extendRouter =
  (
    config: Auth0Configuration,
    extend: ((router: Router, simulationStore: ExtendedSimulationStore) => void) | undefined,
    debug = false,
  ) =>
  (router: Express, simulationStore: ExtendedSimulationStore) => {
    const serviceURL = (request: Request) => `${request.protocol}://${request.get("Host")}/`;
    const auth0 = createAuth0Handlers(simulationStore, serviceURL, config, debug);
    const openid = createOpenIdHandlers(serviceURL);
    const management = createManagementApiHandlers(simulationStore, serviceURL);

    router.use(express.static(publicDir)).use(createSession()).use(createCors()).use(noCache());

    if (extend) {
      extend(router, simulationStore);
    }

    router
      .get("/health", (_, response) => {
        response.send({ status: "ok" });
      })
      .get("/heartbeat", auth0["/heartbeat"])
      .get("/authorize", auth0["/authorize"])
      .get("/login", auth0["/login"])
      .get("/u/login", auth0["/usernamepassword/login"])
      .post("/usernamepassword/login", auth0["/usernamepassword/login"])
      .post("/dbconnections/signup", auth0["/dbconnections/signup"])
      .post("/login/callback", auth0["/login/callback"])
      .post("/oauth/token", auth0["/oauth/token"])
      .post("/passwordless/start", auth0["/passwordless/start"])
      .get("/userinfo", auth0["/userinfo"])
      .get("/v2/logout", auth0["/v2/logout"])
      .get("/.well-known/jwks.json", openid["/.well-known/jwks.json"])
      .get("/.well-known/openid-configuration", openid["/.well-known/openid-configuration"])
      .get(
        "/.well-known/oauth-authorization-server",
        openid["/.well-known/oauth-authorization-server"],
      )
      .post("/oidc/register", auth0["/oidc/register"])
      .get("/lo/reset", management["GET /lo/reset"])
      .post("/lo/reset", management["POST /lo/reset"])
      .use("/api/v2", management.authenticate)
      .post("/api/v2/users", management["POST /api/v2/users"])
      .get("/api/v2/users/:id", management["GET /api/v2/users/:id"])
      .patch("/api/v2/users/:id", management["PATCH /api/v2/users/:id"])
      .delete("/api/v2/users/:id", management["DELETE /api/v2/users/:id"])
      .get("/api/v2/users-by-email", management["GET /api/v2/users-by-email"])
      .post("/api/v2/tickets/password-change", management["POST /api/v2/tickets/password-change"]);

    // needs to be the last middleware added
    router.use(defaultErrorHandler);
  };
