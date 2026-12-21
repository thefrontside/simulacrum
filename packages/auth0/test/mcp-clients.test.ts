import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { createRemoteJWKSet, jwtVerify, decodeJwt } from "jose";
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
} from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";
import type { ExtendedSimulationStore } from "../src/store/index.ts";

// An MCP server protected by the simulator, signed into by the official MCP client SDK: discovery,
// client registration (CIMD or dynamic), PKCE, RFC 8707 resource indicators and refresh.

let auth0Port = 4420;
let auth0Url = `https://localhost:${auth0Port}`;
let mcpPort = 4421;
let mcpUrl = `http://localhost:${mcpPort}/mcp`;
let resourceMetadataUrl = `http://localhost:${mcpPort}/.well-known/oauth-protected-resource/mcp`;
let redirectUrl = "http://localhost:4422/callback";

let person = { id: "auth0|mcp-user", name: "Mia", email: "mia@example.com", password: "pw" };

let unauthorized = () =>
  Response.json(
    { error: "unauthorized" },
    {
      status: 401,
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl}"` },
    },
  );

let jwks = createRemoteJWKSet(new URL(`${auth0Url}/.well-known/jwks.json`));
let mcpHandler = createMcpHandler(
  ({ authInfo }) => {
    let server = new McpServer({ name: "test", version: "1.0.0" });
    server.registerTool("whoami", { description: "the signed-in user" }, async () => ({
      content: [{ type: "text", text: String(authInfo?.extra?.sub) }],
    }));
    return server;
  },
  { legacy: "stateless", responseMode: "json" },
);

let mcpServerFetch = async (req: Request): Promise<Response> => {
  let { pathname } = new URL(req.url);
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
    return Response.json({
      resource: mcpUrl,
      authorization_servers: [`${auth0Url}/`],
      bearer_methods_supported: ["header"],
    });
  }
  if (pathname !== "/mcp" || req.method !== "POST") return new Response(null, { status: 405 });

  let token = /^bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized();
  try {
    let { payload } = await jwtVerify(token, jwks, {
      issuer: `${auth0Url}/`,
      audience: mcpUrl,
      algorithms: ["RS256"],
    });
    return await mcpHandler.fetch(req, {
      authInfo: { token, clientId: String(payload.azp), scopes: [], extra: { sub: payload.sub } },
    });
  } catch {
    return unauthorized();
  }
};

let toFetchRequest = async (req: IncomingMessage) => {
  let headers = new Headers();
  for (let [key, value] of Object.entries(req.headers)) {
    for (let item of [value ?? []].flat()) headers.append(key, item);
  }
  let init: RequestInit = { method: req.method ?? "GET", headers };
  if (req.method !== "GET" && req.method !== "HEAD") init.body = await readBody(req);
  return new Request(`http://localhost:${mcpPort}${req.url}`, init);
};

let readBody = async (req: IncomingMessage) => {
  let chunks: Buffer[] = [];
  for await (let chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

let writeResponse = async (res: ServerResponse, response: Response) => {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
};

// Signs in on the simulator's hosted login as the login page's auth0.js would, returning the
// callback's query.
let completeHostedLogin = async (authorizationUrl: URL): Promise<URLSearchParams> => {
  let login = await fetch(authorizationUrl);
  expect(login.ok).toBe(true);
  let loginQuery = new URL(login.url).searchParams;
  let fields = {
    ...Object.fromEntries(loginQuery),
    connection: "Username-Password-Authentication",
    tenant: `localhost:${auth0Port}`,
  };
  let usernamePassword = await fetch(`${auth0Url}/usernamepassword/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...fields, username: person.email, password: person.password }),
  });
  expect(usernamePassword.ok).toBe(true);
  let wctx = /name="wctx" value="([^"]*)"/.exec(await usernamePassword.text())?.[1] ?? "";
  let callback = await fetch(`${auth0Url}/login/callback`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ wctx: wctx.replaceAll("&quot;", '"') }),
  });
  let location = new URL(callback.headers.get("location") ?? "");
  expect(`${location.origin}${location.pathname}`).toBe(redirectUrl);
  return location.searchParams;
};

class InMemoryProvider implements OAuthClientProvider {
  clientMetadataUrl?: string;
  private client?: Parameters<NonNullable<OAuthClientProvider["saveClientInformation"]>>[0];
  private savedTokens?: Parameters<OAuthClientProvider["saveTokens"]>[0];
  private verifier = "";
  private discovery?: Parameters<NonNullable<OAuthClientProvider["saveDiscoveryState"]>>[0];
  callback?: Promise<URLSearchParams>;

  constructor({ clientMetadataUrl }: { clientMetadataUrl?: string } = {}) {
    if (clientMetadataUrl) this.clientMetadataUrl = clientMetadataUrl;
  }
  get redirectUrl() {
    return redirectUrl;
  }
  get clientMetadata() {
    return {
      client_name: "simulacrum test client",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  clientInformation() {
    return this.client;
  }
  saveClientInformation(info: NonNullable<InMemoryProvider["client"]>) {
    this.client = info;
  }
  tokens() {
    return this.savedTokens;
  }
  saveTokens(tokens: NonNullable<InMemoryProvider["savedTokens"]>) {
    this.savedTokens = tokens;
  }
  redirectToAuthorization(authorizationUrl: URL) {
    this.callback = completeHostedLogin(authorizationUrl);
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
  saveDiscoveryState(state: NonNullable<InMemoryProvider["discovery"]>) {
    this.discovery = state;
  }
  discoveryState() {
    return this.discovery;
  }
  // stands in for an access token that has expired, leaving the refresh token
  expireAccessToken() {
    if (this.savedTokens) this.savedTokens = { ...this.savedTokens, access_token: "expired" };
  }
}

let connect = async (provider: InMemoryProvider) => {
  let client = new Client({ name: "simulacrum-test", version: "1.0.0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), { authProvider: provider }),
    );
    return client;
  } catch (error) {
    if (!(error instanceof UnauthorizedError) || !provider.callback) throw error;
  }
  let transport = new StreamableHTTPClientTransport(new URL(mcpUrl), { authProvider: provider });
  await transport.finishAuth(await provider.callback);
  await client.connect(transport);
  return client;
};

let whoami = async (client: Client) => {
  let result = await client.callTool({ name: "whoami", arguments: {} });
  return (result.content as { text: string }[])[0].text;
};

describe("MCP clients", () => {
  let auth0: FoundationSimulatorListening<unknown>;
  let mcp: Server;

  beforeAll(async () => {
    auth0 = await simulation({ initialState: { users: [person] } }).listen(auth0Port);
    mcp = createServer((req, res) => {
      toFetchRequest(req)
        .then(mcpServerFetch)
        .then((response) => writeResponse(res, response))
        .catch((error) => {
          res.statusCode = 500;
          res.end(String(error));
        });
    }).listen(mcpPort);
    await once(mcp, "listening");
  });

  afterAll(async () => {
    await auth0.ensureClose();
    mcp.close();
  });

  it("signs in with a client ID metadata document", async () => {
    let provider = new InMemoryProvider({
      clientMetadataUrl: "https://client.example/oauth/metadata.json",
    });
    let client = await connect(provider);

    expect(await whoami(client)).toBe(person.id);
    let { aud, azp } = decodeJwt(provider.tokens()?.access_token ?? "");
    expect(aud).toBe(mcpUrl);
    expect(azp).toBe("https://client.example/oauth/metadata.json");
    await client.close();
  });

  it("signs in with a dynamically registered client", async () => {
    let provider = new InMemoryProvider();
    let client = await connect(provider);

    expect(await whoami(client)).toBe(person.id);
    expect(provider.clientInformation()?.client_id).toBeTruthy();
    await client.close();
  });

  it("refreshes an expired access token for the same resource", async () => {
    let provider = new InMemoryProvider({
      clientMetadataUrl: "https://client.example/oauth/metadata.json",
    });
    let client = await connect(provider);
    expect(provider.tokens()?.refresh_token).toBeTruthy();
    let firstToken = provider.tokens()?.access_token;

    provider.expireAccessToken();

    expect(await whoami(client)).toBe(person.id);
    expect(provider.tokens()?.access_token).not.toBe(firstToken);
    expect(decodeJwt(provider.tokens()?.access_token ?? "").aud).toBe(mcpUrl);
    await client.close();
  });
});

describe("OAuth clients without OIDC", () => {
  let auth0: FoundationSimulatorListening<unknown>;
  let store: ExtendedSimulationStore;
  let seededClient = {
    client_id: "seeded-client",
    client_name: "Seeded",
    logo_uri: "https://x.example/l.png",
  };
  let verifier = "a-verifier-of-at-least-forty-three-characters-long";
  let challenge = createHash("sha256").update(verifier).digest("base64url");

  beforeAll(async () => {
    auth0 = await simulation({
      initialState: { users: [person], clients: [seededClient] },
      extend: { extendRouter: (_router, simulationStore) => void (store = simulationStore) },
    }).listen(auth0Port);
  });

  afterAll(async () => {
    await auth0.ensureClose();
  });

  let authorizationUrl = () =>
    new URL(
      `${auth0Url}/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: "https://client.example/oauth/metadata.json",
        redirect_uri: redirectUrl,
        state: "state",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: mcpUrl,
      })}`,
    );

  let findClient = (id: string) => store.schema.clients.selectById(store.store.getState(), { id });

  let exchange = (code: string, codeVerifier?: string) =>
    fetch(`${auth0Url}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: "https://client.example/oauth/metadata.json",
        code,
        ...(codeVerifier && { code_verifier: codeVerifier }),
        redirect_uri: redirectUrl,
      }),
    });

  it("returns the issuer and state on the callback", async () => {
    let callback = await completeHostedLogin(authorizationUrl());

    expect(callback.get("iss")).toBe(`${auth0Url}/`);
    expect(callback.get("state")).toBe("state");
  });

  it("issues a token for the resource of the authorization request", async () => {
    let callback = await completeHostedLogin(authorizationUrl());
    let res = await exchange(callback.get("code") ?? "", verifier);

    expect(res.status).toBe(200);
    let { access_token, id_token } = (await res.json()) as Record<string, string>;
    expect(decodeJwt(access_token).aud).toBe(mcpUrl);
    expect(decodeJwt(id_token).nonce).toBeUndefined();
  });

  it("refuses a code verifier that doesn't match the challenge", async () => {
    let callback = await completeHostedLogin(authorizationUrl());
    let res = await exchange(callback.get("code") ?? "", "another-verifier");

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "invalid_grant",
      error_description: "Failed to verify code verifier",
    });
  });

  it("requires a code verifier when the authorization request had a challenge", async () => {
    let callback = await completeHostedLogin(authorizationUrl());
    let res = await exchange(callback.get("code") ?? "");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "invalid_request",
      error_description: "Parameter 'code_verifier' is required",
    });
  });

  it("identifies a client_secret_basic client by its form-encoded id", async () => {
    let callback = await completeHostedLogin(authorizationUrl());
    let res = await fetch(`${auth0Url}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        // RFC 6749 §2.3.1: the id is form-encoded before Base64, so a space is "+"
        authorization: `Basic ${Buffer.from("my+client%2B1:secret").toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: callback.get("code") ?? "",
        code_verifier: verifier,
        redirect_uri: redirectUrl,
      }),
    });

    expect(res.status).toBe(200);
    let { access_token } = (await res.json()) as Record<string, string>;
    expect(decodeJwt(access_token).azp).toBe("my client+1");
  });

  it("refuses a code challenge method it doesn't support", async () => {
    let url = authorizationUrl();
    url.searchParams.set("code_challenge_method", "S265");

    let res = await fetch(url, { redirect: "manual" });

    expect(res.status).toBe(302);
    let location = new URL(res.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(redirectUrl);
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      error: "invalid_request",
      state: "state",
      iss: `${auth0Url}/`,
    });
  });

  it("refuses to register a client without redirect URIs", async () => {
    let res = await fetch(`${auth0Url}/oidc/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "no redirects" }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("registers a confidential client with a secret", async () => {
    let res = await fetch(`${auth0Url}/oidc/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUrl] }),
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      redirect_uris: [redirectUrl],
      token_endpoint_auth_method: "client_secret_basic",
      client_id: expect.any(String),
      client_secret: expect.any(String),
    });
  });

  it("keeps a registered client in the store", async () => {
    let res = await fetch(`${auth0Url}/oidc/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Registered", redirect_uris: [redirectUrl] }),
    });
    let registered = (await res.json()) as { client_id: string };

    expect(findClient(registered.client_id)).toEqual(registered);
  });

  it("starts with the clients of the initial state", () => {
    expect(findClient(seededClient.client_id)).toEqual(seededClient);
  });
});
