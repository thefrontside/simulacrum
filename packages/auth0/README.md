# Auth0 simulator

Read about this simulator on our blog: [Simplified Local Development and Testing with Auth0
Simulation](https://frontside.com/blog/2022-01-13-auth0-simulator/).

## Table of Contents

- [Auth0 simulator](#auth0-simulator)
  - [Table of Contents](#table-of-contents)
  - [Quick Start](#quick-start)
    - [Using Default User](#using-default-user)
    - [Code](#code)
    - [Example](#example)
  - [Configuration](#configuration)
    - [CLI Flags](#cli-flags)
    - [JSON Config Files](#json-config-files)
    - [Environment Variables](#environment-variables)
    - [Programmatic Options](#programmatic-options)
    - [Options](#options)
    - [Actions](#actions)
    - [Rules](#rules)
  - [Endpoints](#endpoints)

Please read the [main README](../../README.md) for more background on simulacrum.

The auth0 simulator has been initially written to mimic the responses of a real auth0 server that is
called from auth0 client libraries like
[auth0/react](https://auth0.com/docs/quickstart/spa/react/01-login) and
[auth0-spa-js](https://github.com/auth0/auth0-spa-js) that use the OpenID [authorization code
flow](https://developer.okta.com/docs/concepts/oauth-openid/).

If this does not meet your needs then please create a GitHub issue to start a conversation about
adding new OpenID flows.

## Quick Start

This quick start assumes you have your own app with Auth0.

> [!IMPORTANT]
> The Auth0 clients expect the server to be served as `https`, and will throw an error if it is
> served as `http`. Currently, we rely on a certificate available in the home directory. On first
> run, you will see instructions on how to set up this certificate through `mkcert`.

### Using Default User

You may start a server directly from the command line.

```bash
npx @simulacrum/auth0-simulator  # this will start a simulation server at https://localhost:4400
```

Given no further input, it will use the default values as below. This will point your app at the
simulation instead of the Auth0 endpoint.

```json
{
  "domain": "https://localhost:4400",
  "clientID": "00000000000000000000000000000000",
  "audience": "https://thefrontside.auth0.com/api/v1/"
}
```

You now have a running auth0 server!

### Code

You may import and run the simulation server in a script.

```js
import { simulation } from "@simulacrum/auth0-simulator";

const app = simulation();
app.listen(4400, () => console.log(`auth0 simulation server started at https://localhost:4400`));
```

By passing an `initialState`, you may control the initial users in the store, and optionally its OAuth [`clients`](#oauth-clients-mcp).

```js
const app = simulation({
  initialState: {
    users: [
      {
        id: "auth0|alice",
        name: "Alice",
        email: "alice@example.com",
        password: "12345",
        user_metadata: { theme: "dark" },
        app_metadata: { roles: ["admin"] },
        logins_count: 3, // optional, defaults to 0
      },
    ],
  },
});
```

### Example

The folks at Auth0 maintain many samples such as
[github.com/auth0-samples/auth0-react-samples](https://github.com/auth0-samples/auth0-react-samples).
Follow the instructions to run the sample, set the configuration in `auth_config.json` to match the
defaults as noted above, and run the Auth0 simulation server with `npx auth0-simulator`.

## Configuration

The Auth0 Simulator uses [@bomb.sh/router](https://github.com/bombshell-dev/router) to parse
configuration from CLI flags, environment variables, JSON config files, and programmatic options.
Configuration sources are resolved in this order: CLI flags, environment variables, JSON config,
then built-in defaults.

### CLI Flags

When running from the command line, you can pass configuration as flags:

```bash
npx @simulacrum/auth0-simulator --port 5000 --audience https://myapp.com/api
```

Run with `--help` to see all available flags:

```bash
npx @simulacrum/auth0-simulator --help
```

### JSON Config Files

You can stage configuration through a JSON file with `-c` and then override values with CLI flags:

```bash
npx @simulacrum/auth0-simulator -c auth0-simulator.json --port 5000
```

The simulator searches the current directory and its parents for
`auth0Simulator.config.json`. Use `-c` / `--config` or the `CONFIG` environment variable to load a
JSON config from any other path.

If you need a different configuration format, load it with your preferred parser and pass the
parsed values to the exported `getCLIConfig` helper. It validates the config and still handles the
simulator's CLI flags and environment variables. For example, after installing the `yaml` package:

```js
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { getCLIConfig, simulation } from "@simulacrum/auth0-simulator";

const result = getCLIConfig({
  args: process.argv.slice(2),
  envs: [{ name: "environment", value: process.env }],
  values: [
    {
      name: "auth0.yaml",
      value: parse(readFileSync("auth0.yaml", "utf8")),
    },
  ],
});

if (result.type !== "config") {
  console.error(result.text);
  if (result.type === "error") process.exitCode = 1;
} else {
  const app = simulation({ config: result.value });
  await app.listen();
}
```

The parsed config is the lowest-precedence source; environment variables and CLI flags can override
it. You can also use `simulation({ config })` directly when your own configuration system already
produces a final `Auth0Configuration` object.

### Environment Variables

Configuration can also be set via environment variables. Field names are mapped to
`UPPER_SNAKE_CASE`:

```bash
PORT=5000 AUDIENCE=https://myapp.com/api npx @simulacrum/auth0-simulator
```

### Programmatic Options

When using the simulator as a library, pass options directly:

```js
import { simulation } from "@simulacrum/auth0-simulator";

const app = simulation({
  options: {
    port: 5000,
    audience: "https://myapp.com/api",
  },
});
```

The library takes `config` which can be used when another configuration system has already produced a final
`Auth0Configuration` object. This is useful if you want to parse config in another format. A supplied `config`
is used as-is and is not normalized again.

### Options

The `options` field supports the [auth0 configuration
fields](https://auth0.com/docs/quickstart/spa/vanillajs#configure-auth0). The option fields should
match the fields in the client application that is calling the auth0 server.

| Option           | CLI Flag            | Env Var           | Description                      |
| ---------------- | ------------------- | ----------------- | -------------------------------- |
| `port`           | `--port`, `-p`      | `PORT`            | Port to listen on                |
| `domain`         | `--domain`          | `DOMAIN`          | Server domain                    |
| `audience`       | `--audience`        | `AUDIENCE`        | Auth0 audience                   |
| `clientID`       | `--client-id`       | `CLIENT_ID`       | Auth0 client ID                  |
| `scope`          | `--scope`           | `SCOPE`           | Auth0 scope                      |
| `clientSecret`   | `--client-secret`   | `CLIENT_SECRET`   | Client secret                    |
| `rulesDirectory` | `--rules-directory` | `RULES_DIRECTORY` | Directory containing auth0 rules |
| `connection`     | `--connection`      | `CONNECTION`      | Auth0 connection                 |
| `disableSignup`  | `--disable-signup`  | `DISABLE_SIGNUP`  | Refuse public signups            |
| `protocol`       | `--protocol`        | `PROTOCOL`        | Server protocol (https/http)     |
| `delayResponses` | `--delay-responses` | `DELAY_RESPONSES` | Response delay in milliseconds   |

The `scope` also accepts an array of objects containing `clientID`, `scope` and optionally
`audience` to enable dynamic scopes from a single simulator (programmatic usage only). This should
allow multiple clients to all use the same simulator. Additionally, setting the `clientID:
"default"` will enable a default fallback scope so every client does not need to be included.

An optional [`actions` field](#actions) lists [Auth0
Actions](https://auth0.com/docs/customize/actions) to run after login (programmatic options or a
JSON config file only), more on this [below](#actions).

Set `disableSignup: true` to turn off [signup](#signup), like Auth0's "Disable Sign Ups" connection
setting.

An optional [`rulesDirectory` field](#rules) can specify a directory of [auth0
rules](https://auth0.com/docs/rules) code files, more on this [below](#rules).

### Actions

Post-login [Actions](https://auth0.com/docs/customize/actions/explore-triggers/post-login) run in the order given by the `actions` option, like the bindings of Auth0's post-login trigger. Each entry has either a `file` (relative to the current working directory) or the `code` itself, and optionally the action's `secrets`:

```js
const app = simulation({
  options: {
    actions: [
      { file: "auth0/actions/post-login.js", secrets: { NAMESPACE: "https://example.com" } },
    ],
  },
});
```

An action is the same CommonJS source you deploy to Auth0, exporting `onExecutePostLogin`:

```js
exports.onExecutePostLogin = async (event, api) => {
  let { organisation_id } = event.user.app_metadata;
  api.accessToken.setCustomClaim(`${event.secrets.NAMESPACE}/organisation_id`, organisation_id);
};
```

An action is always evaluated as CommonJS, whatever the `type` of the package it sits in, so it runs the same whether your project is ESM or CommonJS. Its `require` resolves from the action's file, for Node built-ins and npm dependencies. Requiring another of your own files follows Node's rules, so in a `"type": "module"` package give a CommonJS helper the `.cjs` extension. (In Auth0 an action can only require its npm dependencies.)

Actions run on every login and refresh token exchange through `/oauth/token`, after any [rules](#rules). The simulator provides this subset of the post-login trigger:

- `event`: `user` (including `user_metadata` and `app_metadata`), `secrets`, `stats.logins_count`, `client.client_id`, `connection`, `transaction.protocol`, `transaction.requested_scopes`, `resource_server.identifier`, `authorization.roles` (always empty) and `request` (`ip`, `hostname`, `method`, `user_agent` and `query`).
- `api.idToken.setCustomClaim` and `api.accessToken.setCustomClaim`. As in Auth0, the claims it restricts (the OIDC and OAuth claims such as `iss`, `sub`, `aud`, `azp` and `gty`, and its own such as `org_id` and `permissions`) are ignored.
- `api.user.setUserMetadata` and `api.user.setAppMetadata`. Setting a key to `null` removes it. Later actions see the change, and the user is updated once all actions have run.
- `api.access.deny`, which answers `/oauth/token` with a `403` `access_denied`.
- `api.cache`, kept for the life of the simulation.

Metadata is never added to the tokens unless an action sets it as a claim. An error thrown by an action ends the flow, as `api.access.deny` does, and `/oauth/token` responds with that error. As in Auth0, the actions together have 20 seconds to finish, after which the flow ends with a `Script execution time exceeded` error. Actions run in the simulator's own process, so the limit ends a wait but not synchronous code: an action stuck in a loop that never yields blocks the simulator, as it would any Node process.

Unlike Auth0, actions run when `/oauth/token` issues the tokens rather than during `/authorize`. So in the authorization code flow, a denied login fails at the code exchange rather than redirecting with an error. `event.request.query` is still the original `/authorize` query, as in Auth0, so custom `ext-*` parameters reach the action, but the rest of `event.request` describes the `/oauth/token` request.

### Rules

Auth0 is retiring Rules on 18 November 2026, so prefer [Actions](#actions) for anything new.

It is possible to run [auth0 rules](https://auth0.com/docs/rules) if the compiled code files are on
disk and all located in the same directory.

Set the `rulesDirectory` of the [options field](#options) to a path relative to your current working
directory.

For example, a [sample rules directory](./test/rules) is in the auth0 package for testing.

If we want to run these rules files then we would add the `rulesDirectory` field to the [options
object](#options).

## Endpoints

The following endpoints have been assigned handlers:

- `/authorize`
- `/login`
- `/u/login`
- `/usernamepassword/login`
- `/dbconnections/signup`
- `/login/callback`
- `/oauth/token`
- `/v2/logout`
- `/.well-known/jwks.json`
- `/.well-known/openid-configuration`
- `/.well-known/oauth-authorization-server`
- `/oidc/register`
- `/lo/reset` (password-change ticket page)

### Login flow

As on Auth0's own login page, `/authorize` opens a login transaction and sends the login page its id as `state`, keeping the client's `state` and `nonce` with the authorization request. `/usernamepassword/login` records who logged in on that transaction, and `/login/callback` answers the authorization request with an opaque `code` and the client's own `state`. `/oauth/token` exchanges the code for the user, the client's `nonce` (if it sent one) and the `/authorize` query. A code can be exchanged only once, as in [Auth0](https://support.auth0.com/center/s/article/auth0-oauth-2-0-authorization-code-expiry-time-and-one-time-use-controls). A code that was already exchanged or that the simulator didn't issue gets `403` `invalid_grant` with `Invalid authorization code`, the response [reported for Auth0](https://community.auth0.com/t/authorisation-code-flow-error-403/73029) (RFC 6749 says `400`). A caller that drives `/usernamepassword/login` and `/login/callback` itself, without `/authorize`, can name any `state`, and the callback redirects to the `redirect_uri`, `state` and `nonce` it passes along. A login without a `state` gets the `403` `Invalid state` that [Auth0 sends](https://github.com/auth0/auth0-spa-js/issues/350).

### Signup

`/authorize` passes `screen_hint` and `login_hint` on to `/login`, as Universal Login does. With `screen_hint=signup` the page is a signup form, and `login_hint` prefills the email on either form. The signup form posts to `/dbconnections/signup` (what auth0.js `signup()` calls), which adds an unverified `auth0|<id>` user to the store and then logs them in, so the [actions](#actions) see the new user on their first login. An email that is already taken gets Auth0's `400` `invalid_signup`, with a description that says why (Auth0's own is just "Invalid sign up"). Pre-user-registration actions are not run. With the `disableSignup` [option](#options), `/login` always renders the login form and `/dbconnections/signup` answers `400` `operation_not_allowed`.

### OAuth clients (MCP)

OAuth clients that don't use OIDC can sign in too, such as an [MCP](https://modelcontextprotocol.io/specification/draft/basic/authorization) client signing into an MCP server that trusts the simulator. They discover it through `/.well-known/oauth-authorization-server` (RFC 8414), whose metadata advertises PKCE (`S256` and `plain`), client ID metadata documents and dynamic client registration at `/oidc/register` (RFC 7591), as Auth0 does. Any client ID is accepted, a metadata document URL included, so the document isn't fetched. Registered clients are kept in the store's `clients` table, which `initialState.clients` can fill with known ones (each needs a `client_id`), and which a test can read through `extendRouter`'s `simulationStore`. A `resource` (RFC 8707) sets the access token's `aud`, as `audience` does; the code exchange and refreshes keep the audience of the authorization request, and the token request can name another. When the authorization request carried a `code_challenge`, `/oauth/token` checks the `code_verifier`, and `/authorize` refuses a `code_challenge_method` other than `S256` or `plain` with `invalid_request` (RFC 7636 §4.4.1). As in Auth0, a mismatch gets `403` `invalid_grant` and the code can't be tried again, while a missing `code_verifier` gets `400` `invalid_request`. A refresh token whose user isn't in the store, such as one from before a restart, gets Auth0's `403` `invalid_grant`, so the client starts a new login. The callback and a `web_message` response carry `iss` (RFC 9207), and access tokens carry `azp`. Redirect URIs and scopes are not checked.

### Management API

A subset of the [Auth0 Management API](https://auth0.com/docs/api/management/v2) is served under `/api/v2`, backed by the same store the login flow reads, so a user created here can log in and a metadata update reaches the next login's [actions](#actions). Actions can call it too, at the simulator's own URL. Requests need a bearer token signed by the simulator from a `client_credentials` grant on `/oauth/token` with the audience `https://<simulator host>/api/v2/`. Scopes are not checked.

- `POST /api/v2/users` — `409` if the email is taken. The id is `auth0|<user_id>` (generated when omitted), `email_verified` defaults to `false`, and `password` is required, as it is for an Auth0 database connection.
- `GET /api/v2/users/:id`
- `PATCH /api/v2/users/:id` — `user_metadata` and `app_metadata` are merged at the top level, a `null` value removes the key, and an empty object clears it, as in Auth0.
- `DELETE /api/v2/users/:id`
- `GET /api/v2/users-by-email?email=`
- `POST /api/v2/tickets/password-change` — accepts `user_id` (or `email`), `result_url`, `ttl_sec` and `mark_email_as_verified`. The returned ticket URL opens a page on `/lo/reset` that sets the password and, if given, redirects to `result_url`.

Errors use Auth0's `{ statusCode, error, message, errorCode }` shape.
