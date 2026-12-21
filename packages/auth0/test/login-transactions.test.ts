import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { decodeJwt } from "jose";
import Keygrip from "keygrip";
import { encode } from "base64-url";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";

let port = 4425;
let auth0Url = `https://localhost:${port}`;
let redirectUri = "http://localhost:3000/callback";
let person = { id: "auth0|tx", name: "Tex", email: "tex@example.com", password: "pw" };

let sessionCookie = (data: Record<string, unknown>) => {
  let cookie = Buffer.from(JSON.stringify(data)).toString("base64");
  return `session=${cookie};session.sig=${Keygrip(["shhh"]).sign(`session=${cookie}`)};`;
};

// /authorize, then the login page's calls with the state it was given, as auth0.js makes them
let login = async (authorize: Record<string, string>) => {
  let authorizeRes = await fetch(
    `${auth0Url}/authorize?${new URLSearchParams({
      client_id: "client",
      redirect_uri: redirectUri,
      response_type: "code",
      ...authorize,
    })}`,
    { redirect: "manual" },
  );
  let loginPage = new URL(authorizeRes.headers.get("location")!, auth0Url);
  let fields = Object.fromEntries(loginPage.searchParams);
  await fetch(`${auth0Url}/usernamepassword/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...fields, username: person.email, password: person.password }),
  });
  let callback = await fetch(`${auth0Url}/login/callback`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ wctx: JSON.stringify(fields) }),
  });
  return { loginPage, callback: new URL(callback.headers.get("location")!) };
};

let token = (body: Record<string, string>) =>
  fetch(`${auth0Url}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: "client", ...body }),
  });

describe("login transactions", () => {
  let server: FoundationSimulatorListening<unknown>;

  beforeAll(async () => {
    server = await simulation({ initialState: { users: [person] } }).listen(port);
  });

  afterAll(async () => {
    await server.ensureClose();
  });

  it("gives the login page its own state and answers the client's", async () => {
    let { loginPage, callback } = await login({ state: "client-state", nonce: "client-nonce" });

    expect(loginPage.searchParams.get("state")).not.toBe("client-state");
    expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
    expect(callback.searchParams.get("state")).toBe("client-state");
  });

  it("exchanges the code for the client's nonce", async () => {
    let { callback } = await login({ state: "s", nonce: "client-nonce" });
    let res = await token({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
    });

    expect(res.status).toBe(200);
    let { id_token } = (await res.json()) as Record<string, string>;
    expect(decodeJwt(id_token)).toMatchObject({ sub: person.id, nonce: "client-nonce" });
  });

  it("exchanges a code only once", async () => {
    let { callback } = await login({ state: "s", nonce: "n" });
    let code = callback.searchParams.get("code")!;

    let first = await token({ grant_type: "authorization_code", code });
    let second = await token({ grant_type: "authorization_code", code });

    expect(first.status).toBe(200);
    expect(second.status).toBe(403);
    expect(await second.json()).toEqual({
      error: "invalid_grant",
      error_description: "Invalid authorization code",
    });
  });

  it("refuses a code named after an object property", async () => {
    let res = await token({ grant_type: "authorization_code", code: "toString" });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "invalid_grant",
      error_description: "Invalid authorization code",
    });
  });

  it("refuses a login without a state", async () => {
    let res = await fetch(`${auth0Url}/usernamepassword/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: person.email, password: person.password }),
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      statusCode: 403,
      description: "Invalid state",
      name: "AnomalyDetected",
      code: "access_denied",
    });
  });

  it("logs in without a nonce", async () => {
    let { loginPage, callback } = await login({ state: "s" });
    let res = await token({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
    });

    expect(loginPage.searchParams.has("nonce")).toBe(false);
    expect(callback.searchParams.has("nonce")).toBe(false);
    expect(res.status).toBe(200);
    let { id_token } = (await res.json()) as Record<string, string>;
    expect(decodeJwt(id_token).nonce).toBeUndefined();
  });

  it("refuses a callback for a state no one logged in to", async () => {
    let res = await fetch(`${auth0Url}/login/callback`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        wctx: JSON.stringify({ state: "unknown", redirect_uri: redirectUri }),
      }),
    });

    expect(res.status).toBe(400);
  });

  it("refreshes a token from a login without a nonce", async () => {
    let { refresh_token } = (await (
      await token({ grant_type: "password", username: person.email, password: person.password })
    ).json()) as Record<string, string>;

    let res = await token({ grant_type: "refresh_token", refresh_token });

    expect(res.status).toBe(200);
  });

  it.each([
    ["for a user the store doesn't have", encode(JSON.stringify({ user: { id: "auth0|gone" } }))],
    ["the simulator didn't issue", "made-up"],
  ])("refuses a refresh token %s", async (_, refresh_token) => {
    let res = await token({ grant_type: "refresh_token", refresh_token });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "invalid_grant",
      error_description: "Unknown or invalid refresh token.",
    });
  });

  it("requires a refresh token to refresh", async () => {
    let res = await token({ grant_type: "refresh_token" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_request",
      error_description: "Missing required parameter: refresh_token",
    });
  });

  it("issues a code a silent login can exchange", async () => {
    let res = await fetch(
      `${auth0Url}/authorize?${new URLSearchParams({
        client_id: "client",
        redirect_uri: redirectUri,
        response_mode: "web_message",
        state: "s",
        nonce: "n",
      })}`,
      { headers: { cookie: sessionCookie({ username: person.email }) } },
    );
    let html = await res.text();
    let code = /"code":"([^"]+)"/.exec(html)?.[1] ?? "";

    let exchange = await token({ grant_type: "authorization_code", code });

    // RFC 9207: every authorization response names the issuer, as discovery advertises
    expect(html).toContain(`"iss":"${auth0Url}/"`);
    expect(exchange.status).toBe(200);
    let { id_token } = (await exchange.json()) as Record<string, string>;
    expect(decodeJwt(id_token)).toMatchObject({ sub: person.id, nonce: "n" });
  });
});
