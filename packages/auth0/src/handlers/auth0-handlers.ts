import type { ExtendedSimulationStore } from "../store/index.ts";
import type { Request, RequestHandler } from "express";
import type { Auth0Configuration, QueryParams, ResponseModes } from "../types.ts";
import { createLoginRedirectHandler } from "./login-redirect.ts";
import { createWebMessageHandler } from "./web-message.ts";
import { loginView } from "../views/login.ts";
import {
  AccessDeniedError,
  InvalidGrantError,
  InvalidRequestError,
  createTokens,
} from "./oauth-handlers.ts";
import { createActionsRunner } from "../actions/actions-runner.ts";
import { assert } from "assert-ts";
import { stringify } from "querystring";
import { userNamePasswordForm } from "../views/username-password.ts";
import { decodeJwt as decodeToken } from "jose";
import { createPersonQuery, firstString } from "./utils.ts";
import { findTransaction, issueCode, recordLogin } from "../auth/login-transactions.ts";
import { epochTime } from "../auth/date.ts";
import { faker } from "@faker-js/faker";
import { auth0UserSchema } from "../store/entities.ts";

export type Routes =
  | "/heartbeat"
  | "/authorize"
  | "/login"
  | "/usernamepassword/login"
  | "/dbconnections/signup"
  | "/login/callback"
  | "/oauth/token"
  | "/oidc/register"
  | "/v2/logout"
  | "/userinfo"
  | "/passwordless/start";

type LoggerArgs = Parameters<typeof console.dir>;

const createLogger = (debug: boolean) => ({
  log: (...args: LoggerArgs): void => {
    if (!debug) {
      return;
    }

    console.dir(...args);
  },
});

// a client authenticating with client_secret_basic names itself in the Authorization header
const basicAuthClientID = (req: Request): string | undefined => {
  let credentials = /^basic (\S+)$/i.exec(req.get("authorization") ?? "")?.[1];
  if (!credentials) return undefined;
  let [id] = Buffer.from(credentials, "base64").toString().split(":");
  // form-encoded before Base64 (RFC 6749 §2.3.1), so a "+" is a space
  return id ? decodeURIComponent(id.replace(/\+/g, " ")) : undefined;
};

export const createAuth0Handlers = (
  simulationStore: ExtendedSimulationStore,
  serviceURL: (request: Request) => string,
  options: Auth0Configuration,
  debug: boolean,
): Record<Routes, RequestHandler> => {
  let { audience, scope, clientID, rulesDirectory } = options;
  let actionsRunner = createActionsRunner(options.actions);
  let personQuery = createPersonQuery(simulationStore);

  let authorizeHandlers: Record<ResponseModes, RequestHandler> = {
    query: createLoginRedirectHandler(options, simulationStore),
    web_message: createWebMessageHandler(simulationStore, serviceURL),
  };

  let logger = createLogger(debug);

  return {
    ["/heartbeat"]: function (_, res) {
      res.status(200).json({ ok: true });
    },

    ["/authorize"]: function (req, res, next) {
      logger.log({
        "/authorize": {
          body: req.body,
          query: req.query,
          session: req.session,
        },
      });
      let currentUser = req.query.currentUser as string | undefined;

      assert(!!req.session, "no session");

      if (currentUser) {
        // the request is a silent login.
        // We fake an existing login by
        // adding the user to the session
        req.session.username = currentUser;
      }

      let responseMode = (req.query.response_mode ?? "query") as ResponseModes;

      assert(
        ["query", "web_message"].includes(responseMode),
        `unknown response_mode ${responseMode}`,
      );

      // RFC 7636 §4.4.1: a code challenge method the server doesn't support is an invalid_request
      let challengeMethod = firstString(req.query.code_challenge_method);
      if (
        req.query.code_challenge &&
        challengeMethod &&
        !["S256", "plain"].includes(challengeMethod)
      ) {
        let error = {
          error: "invalid_request",
          error_description: `unsupported code_challenge_method ${challengeMethod}`,
        };
        let redirectUri = firstString(req.query.redirect_uri);
        if (!redirectUri) {
          res.status(400).json(error);
          return;
        }
        let state = firstString(req.query.state);
        let qs = stringify({ ...error, ...(state && { state }), iss: serviceURL(req) });
        res.redirect(302, `${redirectUri}?${qs}`);
        return;
      }

      let handler = authorizeHandlers[responseMode];

      handler(req, res, next);
    },

    ["/login"]: function (req, res) {
      logger.log({ "/login": { body: req.body, query: req.query } });
      let query = req.query as QueryParams;
      let responseClientID = query.client_id ?? clientID;
      let responseAudience = query.audience ?? audience;
      assert(!!responseClientID, `no clientID assigned`);

      let signup = !options.disableSignup && query.screen_hint === "signup";
      // appended one by one, as URLSearchParams would join a repeated value with commas
      let switchModeQuery = new URLSearchParams();
      for (let [key, value] of Object.entries(req.query)) {
        for (let item of [value].flat()) switchModeQuery.append(key, String(item));
      }
      if (signup) switchModeQuery.delete("screen_hint");
      else switchModeQuery.set("screen_hint", "signup");

      let html = loginView({
        domain: new URL(serviceURL(req)).host,
        scope,
        redirectUri: query.redirect_uri,
        clientID: responseClientID,
        audience: responseAudience,
        loginFailed: false,
        signup,
        // a repeated login_hint arrives as an array
        loginHint: typeof query.login_hint === "string" ? query.login_hint : undefined,
        ...(!options.disableSignup && { switchModeUrl: `/login?${switchModeQuery}` }),
      });

      res.set("Content-Type", "text/html");

      res.status(200).send(Buffer.from(html));
    },

    ["/usernamepassword/login"]: function (req, res) {
      logger.log({
        "/usernamepassword/login": { body: req.body, query: req.query },
      });
      let { username, state, password } = req.body;

      assert(!!username, "no username in /usernamepassword/login");
      if (!state) {
        // as Auth0 answers a login without a valid state:
        // https://github.com/auth0/auth0-spa-js/issues/350
        res.status(403).json({
          statusCode: 403,
          description: "Invalid state",
          name: "AnomalyDetected",
          code: "access_denied",
        });
        return;
      }
      assert(!!req.session, "no session");

      let user = personQuery(
        (person) =>
          person.email?.toLowerCase() === username.toLowerCase() && person.password === password,
      );

      if (!user) {
        let query = req.query as QueryParams;
        let responseClientID = query.client_id ?? clientID;
        let responseAudience = query.audience ?? audience;

        assert(!!responseClientID, `no clientID assigned`);

        let html = loginView({
          domain: new URL(serviceURL(req)).host,
          scope,
          redirectUri: query.redirect_uri,
          clientID: responseClientID,
          audience: responseAudience,
          loginFailed: true,
        });

        res.set("Content-Type", "text/html");

        res.status(400).send(html);
        return;
      }

      req.session.username = username;
      recordLogin(simulationStore, state, username);

      res.status(200).send(userNamePasswordForm(req.body));
    },

    // https://auth0.com/docs/api/authentication#signup
    ["/dbconnections/signup"]: function (req, res) {
      logger.log({ "/dbconnections/signup": { body: { ...req.body, password: undefined } } });
      let { email, password, name, user_metadata, connection } = req.body ?? {};

      let badRequest = (code: string, description: string) => {
        res.status(400).json({ name: "BadRequestError", code, description, statusCode: 400 });
      };

      if (options.disableSignup) {
        return badRequest("operation_not_allowed", "Public signup is disabled");
      }

      // the simulator's passwordless connections; any other name is taken as a database connection
      if (connection === "email" || connection === "sms") {
        return badRequest("invalid_connection", "Connection is not a database connection");
      }
      if (typeof email !== "string" || !email) {
        return badRequest("invalid_body", "Missing required property: email");
      }
      if (typeof password !== "string" || !password) {
        return badRequest("invalid_body", "Missing required property: password");
      }
      // Auth0 answers only "Invalid sign up" here, to avoid user enumeration. The simulator
      // keeps the code but says why, as there is nothing to hide
      if (personQuery((person) => person.email?.toLowerCase() === email.toLowerCase())) {
        return badRequest(
          "invalid_signup",
          "Invalid sign up: a user with this email already exists (Auth0 itself does not say why)",
        );
      }

      let _id = faker.database.mongodbObjectId();
      let parsed = auth0UserSchema.safeParse({
        id: `auth0|${_id}`,
        name: name ?? email,
        email: email.toLowerCase(),
        email_verified: false,
        password,
        user_metadata: user_metadata ?? undefined,
      });
      if (!parsed.success) {
        return badRequest("invalid_body", parsed.error.message);
      }

      simulationStore.store.dispatch(
        simulationStore.actions.batchUpdater([
          simulationStore.schema.users.add({ [parsed.data.id]: parsed.data }),
        ]),
      );
      res.status(200).json({ _id, email: parsed.data.email, email_verified: false });
    },

    ["/login/callback"]: function (req, res) {
      let wctx = JSON.parse(req.body.wctx);
      logger.log({
        "/login/callback": { body: req.body, query: req.query, wctx },
      });

      let transaction = findTransaction(simulationStore, wctx.state);
      let username = transaction?.username;
      assert(!!username, "400::no login for this state");

      // A login opened by /authorize answers that request. A caller that drove the login
      // endpoints directly gets the values it passed along
      let authorizeQuery = transaction?.authorizeQuery;
      let request = authorizeQuery ?? wctx;
      let redirect_uri = firstString(request.redirect_uri);
      let state = firstString(request.state);
      let nonce = firstString(request.nonce);

      let code = issueCode(simulationStore, { username, nonce, authorizeQuery });

      let { state: _, nonce: __, ...rest } = wctx;
      let qs = stringify({
        ...rest,
        code,
        ...(state && { state }),
        ...(nonce && { nonce }),
        // RFC 9207: the issuer, so that a client can tell which server answered
        iss: serviceURL(req),
      });

      let routerUrl = `${redirect_uri}?${qs}`;

      res.redirect(302, routerUrl);
    },

    ["/oauth/token"]: async function (req, res, next) {
      logger.log({ "/oauth/token": { body: req.body, query: req.query } });
      try {
        let iss = serviceURL(req);

        let responseClientID: string =
          firstString(req?.body?.client_id) ?? basicAuthClientID(req) ?? clientID;

        assert(!!responseClientID, "500::no clientID in options or request body");

        let tokens = await createTokens({
          simulationStore,
          body: req.body,
          iss,
          clientID: responseClientID,
          defaultAudience: audience,
          rulesDirectory,
          actionsRunner,
          request: {
            query: req.query,
            ip: req.ip,
            hostname: req.hostname,
            method: req.method,
            user_agent: req.get("user-agent"),
          },
          scope,
        });

        res.status(200).json({
          ...tokens,
          expires_in: tokens.expires_in,
          token_type: "Bearer",
        });
      } catch (error) {
        if (error instanceof AccessDeniedError) {
          res.status(403).json({ error: "access_denied", error_description: error.message });
        } else if (error instanceof InvalidGrantError) {
          // Auth0 answers 403 here, not RFC 6749's 400:
          // https://community.auth0.com/t/authorisation-code-flow-error-403/73029
          res.status(403).json({ error: "invalid_grant", error_description: error.message });
        } else if (error instanceof InvalidRequestError) {
          res.status(400).json({ error: "invalid_request", error_description: error.message });
        } else {
          next(error);
        }
      }
    },

    // RFC 7591 dynamic client registration, which Auth0 serves here. The client is kept in the store
    // for tests to look up, though /authorize and /oauth/token accept any client ID
    ["/oidc/register"]: function (req, res) {
      let metadata: Record<string, unknown> = req.body ?? {};
      let redirectUris = metadata.redirect_uris;
      if (
        !Array.isArray(redirectUris) ||
        redirectUris.length === 0 ||
        !redirectUris.every((uri) => typeof uri === "string")
      ) {
        res.status(400).json({
          error: "invalid_redirect_uri",
          error_description: "redirect_uris must list at least one URI",
        });
        return;
      }
      let authMethod = firstString(metadata.token_endpoint_auth_method) ?? "client_secret_basic";
      let client = {
        ...metadata,
        client_id: faker.string.alphanumeric(32),
        client_id_issued_at: epochTime(),
        token_endpoint_auth_method: authMethod,
        ...(authMethod !== "none" && {
          client_secret: faker.string.alphanumeric(64),
          client_secret_expires_at: 0,
        }),
      };
      let { store, schema, actions } = simulationStore;
      store.dispatch(actions.batchUpdater([schema.clients.add({ [client.client_id]: client })]));
      res.status(201).json(client);
    },

    ["/v2/logout"]: function (req, res) {
      req.session = null;

      let returnToUrl = req.query.returnTo ?? req.headers.referer;

      assert(typeof returnToUrl === "string", `no logical returnTo url`);

      res.redirect(returnToUrl);
    },

    ["/userinfo"]: function (req, res) {
      let token: string | null = null;
      if (req.headers.authorization) {
        let authorizationHeader = req.headers.authorization;
        token = authorizationHeader?.split(" ")?.[1];
      } else {
        token = req?.query?.access_token as string;
      }

      assert(!!token, "no authorization header or access_token");
      let { sub } = decodeToken(token);

      let user = personQuery((person) => {
        assert(!!person.id, `no email defined on person scenario`);

        return person.id === sub;
      });

      assert(!!user, "no user in /userinfo");

      let userinfo = {
        sub,
        name: user.name,
        given_name: user.name,
        family_name: user.name,
        email: user.email,
        email_verified: user.email_verified,
        locale: "en",
        hd: "okta.com",
      };

      res.status(200).json(userinfo);
    },

    ["/passwordless/start"]: function (req, res, next) {
      logger.log({ "/passwordless/start": { body: req.body } });

      try {
        const { client_id, connection, email, phone_number } = req.body;

        // Validate required fields
        if (!client_id) {
          res.status(400).json({ error: "client_id is required" });
          return;
        }

        if (!connection || (connection !== "email" && connection !== "sms")) {
          res.status(400).json({
            error: "connection must be 'email' or 'sms'",
          });
          return;
        }

        if (connection === "email" && !email) {
          res.status(400).json({
            error: "email is required when connection is 'email'",
          });
          return;
        }

        if (connection === "sms" && !phone_number) {
          res.status(400).json({
            error: "phone_number is required when connection is 'sms'",
          });
          return;
        }

        // Return appropriate response based on connection type
        if (connection === "email") {
          res.status(200).json({
            _id: "000000000000000000000000",
            email: email,
            email_verified: false,
          });
        } else {
          res.status(200).json({
            _id: "000000000000000000000000",
            phone_number: phone_number,
            phone_verified: false,
          });
        }
      } catch (error) {
        next(error);
      }
    },
  };
};
