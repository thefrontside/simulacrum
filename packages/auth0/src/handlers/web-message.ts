import type { Request, RequestHandler } from "express";
import { assert } from "assert-ts";
import { firstString } from "./utils.ts";
import type { QueryParams } from "../types.ts";
import type { ExtendedSimulationStore } from "../store/index.ts";
import { issueCode } from "../auth/login-transactions.ts";
import { webMessage } from "../views/web-message.ts";

export const createWebMessageHandler = (
  simulationStore: ExtendedSimulationStore,
  serviceURL: (req: Request) => string,
): RequestHandler =>
  function (req, res) {
    assert(!!req?.session, "no session");

    let username = req.session.username;

    assert(!!username, `no username in authorise`);

    let { redirect_uri, state, nonce } = req.query as QueryParams;

    res.set("Content-Type", "text/html");

    let code = issueCode(simulationStore, {
      username,
      nonce: firstString(nonce),
      authorizeQuery: req.query as Record<string, unknown>,
    });

    // RFC 9207, as on the query callback
    let message = webMessage({ code, state, redirect_uri, nonce, iss: serviceURL(req) });

    res.status(200).send(Buffer.from(message));
  };
