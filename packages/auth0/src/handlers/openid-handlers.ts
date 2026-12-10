import type { Request, RequestHandler } from "express";
import { JWKS } from "../auth/constants.ts";
import { removeTrailingSlash } from "./url.ts";

type Routes = "/jwks.json" | "/openid-configuration" | "/oauth-authorization-server";

export type OpenIdRoutes = `${`/.well-known`}${Routes}`;

export interface OpenIdConfiguration {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
  jwks_uri: string;
  registration_endpoint: string;
  scopes_supported: string[];
  response_types_supported: string[];
  response_modes_supported: string[];
  grant_types_supported: string[];
  subject_types_supported: string[];
  id_token_signing_alg_values_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  code_challenge_methods_supported: string[];
  client_id_metadata_document_supported: boolean;
  authorization_response_iss_parameter_supported: boolean;
}

export const openIdConfiguration = (serviceURL: string): OpenIdConfiguration => {
  let url = removeTrailingSlash(serviceURL);
  return {
    issuer: `${url}/`,
    authorization_endpoint: [url, "authorize"].join("/"),
    token_endpoint: [url, "oauth", "token"].join("/"),
    userinfo_endpoint: [url, "userinfo"].join("/"),
    jwks_uri: [url, ".well-known", "jwks.json"].join("/"),
    registration_endpoint: [url, "oidc", "register"].join("/"),
    scopes_supported: ["openid", "profile", "email", "offline_access"],
    response_types_supported: ["code"],
    response_modes_supported: ["query", "web_message"],
    grant_types_supported: [
      "authorization_code",
      "refresh_token",
      "client_credentials",
      "password",
      "http://auth0.com/oauth/grant-type/passwordless/otp",
    ],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    code_challenge_methods_supported: ["S256", "plain"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
};

export const createOpenIdHandlers = (
  serviceURL: (request: Request) => string,
): Record<OpenIdRoutes, RequestHandler> => {
  return {
    ["/.well-known/jwks.json"]: function (_, res) {
      res.status(200).json(JWKS);
    },

    ["/.well-known/openid-configuration"]: function (req, res) {
      res.status(200).json(openIdConfiguration(serviceURL(req)));
    },

    // RFC 8414, which OAuth clients such as MCP's try before the OIDC document
    ["/.well-known/oauth-authorization-server"]: function (req, res) {
      res.status(200).json(openIdConfiguration(serviceURL(req)));
    },
  };
};
