import type { Request, Response, RequestHandler } from "express";
import type { Auth0Configuration, QueryParams } from "../types.ts";
import type { ExtendedSimulationStore } from "../store/index.ts";
import { openTransaction } from "../auth/login-transactions.ts";
import { stringify } from "querystring";

export const createLoginRedirectHandler = (
  options: Auth0Configuration,
  simulationStore: ExtendedSimulationStore,
): RequestHandler =>
  function loginRedirect(req: Request, res: Response) {
    let {
      client_id,
      audience,
      redirect_uri,
      scope,
      nonce,
      response_mode,
      code_challenge,
      code_challenge_method,
      auth0Client,
      response_type,
      screen_hint,
      login_hint,
    } = req.query as QueryParams;

    // the login page carries the transaction as its state; the client's own is kept with it
    let state = openTransaction(simulationStore, req.query as Record<string, unknown>);

    res.status(302).redirect(
      `/login?${stringify({
        state,
        redirect_uri,
        client: client_id || options.clientID,
        protocol: "oauth2",
        scope,
        response_type,
        response_mode,
        ...(nonce && { nonce }),
        code_challenge,
        code_challenge_method,
        auth0Client,
        audience: audience || options.audience,
        ...(screen_hint && { screen_hint }),
        ...(login_hint && { login_hint }),
      })}`,
    );
  };
