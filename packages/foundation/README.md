# `@simulacrum/foundation-simulator`

This simulator gives some base level functionality which is likely to be used in every simulator. It is built with the expectation to be extended and meet your needs for any custom simulators as well. If you need assistance in building a simulator for your needs, please reach out to [Frontside for this or any other consulting services](https://frontside.com/).

Use this base with an OpenAPI specification or other API contract enforcement mechanisms to quickly wire up test data that feels real. Implement APIs that feel real _including_ the handling features such as webhooks, WebSockets, GraphQL, and/or Authentication/Authorization. See the other simulators in these repos as additional examples on how you may implement a simulator.

## Quick Start

Get started with some JSON file, and incrementally build up as needs arise. Start with:

```shell
npm install -D @simulacrum/foundation-simulator
```

Then drop this in a file, e.g. `start.js`:

```js
import { startFoundationSimulationServer } from "@simulacrum/foundation-simulator";

await startFoundationSimulationServer({
  port: 9090,
  serveJsonFiles: `${import.meta.dirname}/jsonFiles`,
});
```

And then run it with Node, et. al.:

```shell
node ./start.js
```

> [!TIP]
> The `node` CLI now has a `--watch` or `--watch-path` arg. Want your simulator to automatically restart? Run it something like this `node --watch-path=./simulator ./simulator/start.js` (adjust for your folder paths).

Want to write in TypeScript? We recommend using `tsx` and running by:

```shell
node --import tsx ./start.ts
```

## Extending The Simulator Data

This is a base simulator which wires together a few libraries to create a foundation where we may incrementally improve and make the simulating an endpoint more dynamic. It uses the following libraries which you may also refer to their docs as required.

- [express](https://expressjs.com/) for API route handling
- local route-scoped reference resolution for OpenAPI `$ref` references
- [Zod](https://zod.dev/) for request and response validation derived from the supplied OpenAPI specification
- [Faker](https://fakerjs.dev/) with OpenAPI schema constraints for generating responses for unimplemented operations
- [starfx](https://starfx.bower.sh/) for handling the simulation state and side-effects (such as firing off webhooks and inter-simulation communication)
  - [effection](https://frontside.com/effection) used internally in starfx to handle events, side-effects and communication through structured concurrency

The foundation dashboard at `/_simulation` lists routes and recent requests. Foundation also serves it at `/` by default. The machine-readable route inventory is available at `/_simulation/info` by default. Each route includes a detail URL under `/_simulation/<METHOD>/<route-path>` with its I/O contract when available. OpenAPI operation details link to the source document under `/_simulation/specs/<id>`. API responses advertise the inventory with a `Link` header using `rel="describedby"`; the header is exposed to browser clients through CORS.

When several handlers register the same method and path, the inventory keeps one entry and includes a `fallbackCount`. The detail URL shows the first registration at the top level and includes a `fallbacks` array with later registrations and their available contracts in dispatch order. A later registration can respond if preceding handlers call `next()`.

`GET /_simulation/state` returns `{ type: "snapshot", state }` with the full store state, including `state.simulationRoutes` and `state.simulationLogs`. The `/_simulation/events` WebSocket sends the same snapshot on connect and coalesces subsequent state changes into live updates. Custom pages and local tools can use these diagnostics endpoints directly.

OpenAPI 3.0, 3.1, and 3.2 documents can drive routing, request/response validation, and automatic mocks. Security requirements in the document are intentionally not enforced because exposing normally protected data is useful when simulating an API.

See the `./example` and `./tests` folders for integrated examples along with the API reference below. Additionally, other simulators within the monorepo and `@simulacrum` namespace are being built atop this foundation.

## API Reference

### CLI composition

For the common case, compose a command with `foundationCLI` and your simulator and let `runFoundationCLI`
handle parsing, help/version output, errors, and execution:

```ts
import { name } from "@simulacrum/foundation-simulator/router";
import { foundationCLI, runFoundationCLI } from "@simulacrum/foundation-simulator/cli";

const app = foundationCLI(name("my-simulator"));
await runFoundationCLI(app, async (options) => startSimulation(options));
```

`foundationCLI` takes the same start definition and router elements as `command()`. It adds the
common server options before caller-provided elements, so caller transforms can read `port`,
`protocol`, and `delayResponses`. Use `--delay-responses 250` for a delay around 250 ms or
`--delay-responses 100-300` for a range. `DELAY_RESPONSES` accepts the same values.

```ts
import {
  description,
  name,
  option,
  schema,
  version,
} from "@simulacrum/foundation-simulator/router";
import { foundationCLI, runFoundationCLI } from "@simulacrum/foundation-simulator/cli";
import { z } from "zod";

const app = foundationCLI(
  name("my-simulator"),
  description("Run my simulator."),
  version("1.0.0"),
  option(name("fixture"), schema(z.string().optional())),
);

await runFoundationCLI(app, async (options) => startSimulation(options));
```

`runFoundationCLI` reads `process.argv` and `process.env`. For custom input sources, call `@bomb.sh/router`'s
`parse` directly. See the Auth0 simulator for an example that adds a config-file checkpoint and
options on top of the shared options.

`runFoundationCLI` executes only the root route. Namespaced commands such as the example below
need a dispatcher that selects and runs child routes; use `runFoundationCLI` with an individual
simulator command instead.

Use the exported zod schema via `foundationConfigSchema.extend(...)` to include the shared fields in a custom config
schema. The CLI and config schema use the same field validators, and Router infers the command model.

### `port`

Pass a port number that may be used instead of the default, `9000`.

### `simulationInfoPage`

The path for the machine-readable simulator route inventory. It defaults to `/_simulation/info` when the dashboard is at `/`, or to `<simulationContextPage>/info` when a custom dashboard path is configured. API responses link to this path with a `Link` header.

### `simulationRoutesPage`

The base path for route details and source OpenAPI documents. It defaults to `/_simulation` when the dashboard is at `/`, or to the configured dashboard path otherwise. The inventory links each route to `<simulationRoutesPage>/<METHOD>/<route-path>`.

### `routeContracts`

Declare descriptive Zod I/O schemas for non-OpenAPI routes, keyed by `method:/express-route` (for example, `"get:/health"`). These are exposed through the route detail endpoint so frontend developers and tools can inspect the route's I/O. The route handler remains responsible for runtime validation; OpenAPI routes continue to use the configured OAS validators.

### `serveJsonFiles`

This takes a path pointing to a directory of JSON files. It is the quickest method to get started and will establish routes for each JSON file based on the directory and filename. The primary use case and API method is `GET` requests.

### `openapi`

The simulator supports OpenAPI 3.0.x, 3.1.x, and 3.2.x documents for routing, mock responses, request and response validation, and custom handlers. It checks the parts of the contract used by the simulator and does not validate the entire OpenAPI document.

Use separate `openapi` entries with their own `apiRoot` to serve multiple versions together. An array in one entry’s `document` merges fragments of a single specification. OpenAPI 3.0 uses `nullable` and boolean exclusive bounds. For 3.1 and 3.2, include `"null"` in the allowed types and use numeric exclusive bounds.

Use `as const satisfies OpenApiDocument` to check a TypeScript document while preserving literal types for handler inference.

OpenAPI 3.2 documents can use the following features.

- Declare `QUERY` with the `query` field. Use `additionalOperations` for methods such as `REPORT`. The simulator warns at startup and skips methods the current Node HTTP server cannot route.
- A parameter with `in: "querystring"` consumes the entire query string. For a parameter named `filters`, the handler receives the decoded value in `parsed.query.filters`. Declare one media type in `content`, such as `application/x-www-form-urlencoded` or `application/json`. For JSON, percent-encode the entire JSON value. Combining this parameter with individual query parameters fails at startup.
- `$self` sets the document base URI. Request bodies, responses, and parameters can reference `components.mediaTypes`. Load external documents before passing the specification to the simulator.
- Mocks support `dataValue` and `serializedValue`. For serialized JSON the simulator checks the decoded value and sends the original text.
- Use a custom Express handler for streaming responses. Automatic mocks return a diagnostic for streaming media types and `itemSchema`. Automatic validation warns and skips unsupported streaming content. Handlers can stream directly with `res.write()`.

Routes without a handler generate schema-valid mocks by default. Set `additionalOptions.responseForUnhandledRoutes: "examples"` on an OpenAPI entry to try documented examples first. The simulator checks media-type examples before examples and defaults from the schema. It uses only examples that pass validation when a schema example is available. In generated mode, it tries those examples if generation fails. A response with examples and no schema can still use its example. If neither source yields a valid response, the simulator returns a JSON error with the operation, response status, and failing schema paths.

Handler-backed routes can use `OpenApiHandler<Body, Status>` when returning `{ status, json }` so TypeScript checks the response body while the simulator still performs runtime validation. For a TypeScript OAS value declared with `as const`, `OpenApiHandlersFor<typeof document>` can infer local component references, nested containers, path-item and operation parameters, optional request bodies, response statuses, and response bodies. A cast remains available when the OAS schema is intentionally inaccurate. Runtime response validation applies to `res.json()`, schema-compatible `res.send()` calls, and one-shot `res.end(chunk)` calls. Streaming writes with `res.write()` are not buffered for validation.

```ts
import type { OpenApiHandler } from "@simulacrum/foundation-simulator";

type PetList = Array<{ id: number; name: string }>;

const getPets: OpenApiHandler<PetList, 200> = () => ({
  status: 200,
  json: [{ id: 1, name: "Garfield" }],
});
```

The static inference layer does not inspect YAML or JSON loaded with `JSON.parse`, resolve external files, or model every JSON Schema semantic. Runtime validation warns once when it encounters unsupported schema keywords and tolerates them by default. Set `additionalOptions.strictSchemas: true` to reject values for schemas containing unsupported keywords. `contentEncoding`, `contentMediaType`, and `contentSchema` are treated as non-asserting annotations. Unresolved `$ref`s always reject values. Runtime validation is for simulator contract checks, not a security boundary.

Format checks use built-in best-effort validators by default. If an API server accepts values differently from its declared format, configure `additionalOptions.formatValidators` on that OpenAPI spec. Each entry is keyed by format and either supplies a replacement `(value: string) => boolean` validator or uses `false` to disable that format check. This also lets you validate custom formats. Overrides replace, rather than supplement, the built-in format validator. `formatMinimum`, `formatMaximum`, and their exclusive variants continue to use the built-in date/time comparison behavior for supported formats; a custom validator does not replace those comparisons.

OpenAPI handlers receive the validated `parsed` request as their first argument. Import `ParsedRequestData` to annotate helpers shared across operations. The simulator coerces wire parameters according to their schemas. Invalid requests return 400. Handler responses that fail the selected response definition return 502. Validation issues appear in `err`. A status with no matching exact, range, or default response passes through. Undeclared query parameters return 400 unless the operation declares a free-form query schema. HEAD requests require a HEAD operation. CORS preflight and plain OPTIONS requests without an explicit OPTIONS operation return 204.

Set `additionalOptions.readOnlyInRequests` on an OpenAPI entry to control how request validation handles properties marked `readOnly: true`. The default, `"ignore"`, accepts these fields without validating their values and passes them through to the handler. `"reject"` returns 400 when a request includes one. In both modes, response validation requires read-only fields listed in the schema's `required` array.

The simulator instance also exposes `generateTypes({ outputPath })`. It writes the configured runtime document as a literal TypeScript module, so refs and containers remain available to the static helper types. To check the generated file automatically, set `additionalOptions.generateTypes.outputPath`. Once the listener is up, Foundation compares the fingerprint of the configured document with the generated file and regenerates a missing, stale, or incomplete file. Generation failures are logged so the simulator can keep serving.

### `extendRouter`

For custom routes and responses, this API uses `express` directly. It supports any API method that `express` supports: `GET`, `POST`, `DELETE`, etc.

### `extendStore`

To further customize the data and in-memory, immutable store, this API supports extending the internal `immer` store. This API relies on `starfx` heavily, and those docs may also serve as an appropriate reference.

The `openpi` and `extendRouter` APIs both include the `simulationStore` passed in as an arguement to provide an in-memory, mutable store.

### `delayResponses`

This API wraps each API and allows configuration to delay a response. The improves the "real" feel of the simulator that your frontend may load and react more closely to the deployed state.

We have implemented the following in simulators to set a default, but dynamically increase the delay in for testing specific cases.

```js
import { createFoundationSimulationServer } from "@simulacrum/foundation-simulator";

const slowResponse = process.env?.SLOW_RESPONSE
  ? process.env.SLOW_RESPONSE === "true"
    ? 800
    : parseInt(process.env.SLOW_RESPONSE, 10)
  : 0;

export const simulation = createFoundationSimulationServer({
  port: 9999,
  delayResponses: {
    minimum: 50 + slowResponse,
    maximum: 1000 + slowResponse * 5,
  },
});
```
