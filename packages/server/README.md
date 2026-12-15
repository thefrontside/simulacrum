# @simulacrum/server

Define one graph of simulations and processes, then run that same graph from the CLI, your tests, or a local development harness.

`@simulacrum/server` is for the case where you want to describe a simulation system once and reuse it across:

- local developer workflows
- integration and end-to-end tests
- preview or test harness environments

https://github.com/thefrontside/simulacrum

## Getting Started

Start by defining a service graph once, then choose how to run it.

```ts service-graph.ts
#!/usr/bin/env node
import { useServiceGraph, simulationCLI, useSimulation, useService } from "@simulacrum/server";
import { simulation } from "./sim2.ts";

// define your "graph" that can be used through a CLI or as part of a test rig
export const services = useServiceGraph(
  {
    sim1: {
      operation: useSimulation("sim-run-as-child-process", "./sim1.ts"),
    },
    sim2: {
      operation: useSimulation("sim-run-in-same-process", simulation),
    },
    sim3: {
      operation: useService("arbitrary-child-process", "node ./sim3.ts"),
    },
  },
  { globalData: { hello: "world" } }, // passed readonly to each simulator
);

// this is a helper function which will give you a CLI around this service graph
//  if you are calling this file directly, e.g. `node service-graph.ts`
import { fileURLToPath } from "node:url";
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  simulationCLI(services);
}
```

Once you have that file, there are two common ways to use it.

### Run from the shell

```bash
# start a local service graph defined in ./service-graph.ts
node ./simulators/service-graph.ts

# start it in the background on a stable control port
node ./simulators/service-graph.ts --background --control-port 4310

# start it in the background using the default control port (43034)
node ./simulators/service-graph.ts --background

# stop a backgrounded graph later through the same control port
node ./simulators/service-graph.ts --stop --control-port 4310

# restart a backgrounded graph later through the same control port
node ./simulators/service-graph.ts --restart --control-port 4310

# restart a specific service in the graph
node ./simulators/service-graph.ts --restart-service api --control-port 4310

# stop a backgrounded graph on the default control port
node ./simulators/service-graph.ts --stop
```

> [!NOTE]
> More recent versions of `node` will handle TypeScript files directly. If using an older version of node or without the type-strip flag, you may try `tsx` as an alternative: `node --import tsx file.ts`. This is a separate package that you may be interested in using, but it not a hard requirement necessarily.

### Run from a test

If you are already working with `effection`, you may use the operation directly.

```ts
import { beforeEach, test } from "@effectionx/bdd";
import { until } from "effection";
import { useServiceTestRig, type ServiceTestRigFor } from "@simulacrum/server";
import { serviceGraph } from "./simulators/service-graph.ts";

const useRig = useServiceTestRig(serviceGraph, {
  subset: ["sim1"],
  createWith({ graph }) {
    const port = graph.status.get("sim1")?.port;
    return {
      api: {
        *fetchRoot() {
          return yield* until(fetch(`http://localhost:${port}`));
        },
      },
    };
  },
});

type Rig = ServiceTestRigFor<typeof useRig>;

let rig: Rig;
// note that this has an effection scope
beforeEach(function* () {
  rig = yield* useRig();

  // when the test completes, this will be shut down automatically as it is tied
  // to an effection scope through `@effectionx/bdd`
});

test("things", function* () {
  const response = yield* rig.with.api.fetchRoot();
  // use response here
});
```

If you are outside an `effection` scope, use the promise-flavored test rig.

```ts
import { beforeEach, afterEach } from "node:test";
import { createServiceTestRig, type ServiceTestRigFor } from "@simulacrum/server";
import { serviceGraph } from "./simulators/service-graph.ts";

const createRig = createServiceTestRig(serviceGraph, {
  subset: ["sim1"],
  createWith({ graph }) {
    const port = graph.status.get("sim1")?.port;
    return {
      api: {
        async fetchRoot() {
          return fetch(`http://localhost:${port}`);
        },
      },
    };
  },
});

let task: ReturnType<typeof createRig>;
let rig: ServiceTestRigFor<typeof createRig>;
beforeEach(async () => {
  task = createRig();
  // when the test completes, you need to manually shut down the graph such as in the `afterEach` below
  rig = await task.start();
});

afterEach(async () => {
  await task.halt();
});

test("things", async () => {
  const response = await rig.with.api.fetchRoot();
  // use response here
});
```

## Building a Service Graph

The core building blocks are:

- `useServiceGraph(...)` coordinates startup order, restart behavior, watcher integration, and graph lifecycle
- `useSimulation(...)` starts simulators either in-process or as child processes, see `@simulacrum/foundation-simulator` or simulators built upon it
- `useService(...)` starts arbitrary child processes and can wait for a wellness check before reporting ready

Define a service graph with a key and each service/simulator operation.

```ts
const services = useServiceGraph({
  api: {
    operation: useService("api", "node ./api.ts"),
  },
  auth: {
    operation: useSimulation("auth", "./auth-simulator.ts"),
  },
  app: {
    dependsOn: { startup: ["api", "auth"] as const },
    operation: useService("app", "node ./app.ts"),
  },
});
```

That gives you a single runner that can be used in multiple places without redefining your system and it's interaction.

Use `useSimulation(...)` when the thing you are running is a simulator built on `@simulacrum/foundation-simulator`. Use `useService(...)` when you want to spawn a regular external process. You may define any number of dev servers and service required for your workflow as separate items in the graph.

See `@simulacrum/foundation-simulator` for a basis to build simulators for your services, or packages such as `@simulacrum/auth0-simulator` and `@simulacrum/github-api-simulator` for concrete examples.

## API reference

### useServiceGraph(services, options?)

```ts
useServiceGraph(
  services: ServicesMap,
  options?: ServiceGraphOptions,
): ServiceGraphRunner<ServicesMap>
```

Creates a runner for a graph of services, simulators, and supporting processes.

###### Parameters

- `services` - a map of service definitions keyed by service name
- `options` - optional graph-level configuration

###### ServiceGraphOptions

All fields are optional.

| Field           | Type                                 | Behavior                                                                                                                                                              |
| --------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `globalData`    | `Record<string, unknown>`            | JSON-serializable data served at `/data` and passed to simulation factories as `initData`.                                                                            |
| `watch`         | `boolean`                            | Starts the file watcher when `true`. The watcher also starts when a selected service declares watch paths.                                                            |
| `watchDebounce` | `number`                             | Window in milliseconds for coalescing repeated file changes. Defaults to 250 ms.                                                                                      |
| `controlPort`   | `number`                             | Preferred listening port for the graph's HTTP control plane. Included in port allocation under `simulacrum`.                                                          |
| `allocatePorts` | Synchronous or asynchronous function | Receives `GraphPortInfo` and any optional caller arguments. Returns a table of port numbers by service name. See [ports and allocatePorts](#ports-and-allocateports). |
| `dashboard`     | `string \| URL`                      | Local directory containing `index.html` and static assets. See [Serving your own dashboard](#serving-your-own-dashboard).                                             |

###### Returns

- `ServiceGraphRunner<ServicesMap>` - a runner operation factory that starts the graph when invoked
- `runner.allocatePorts(...args)` - returns the assigned ports by service name, directly or as a promise according to the configured allocator
- `options`:
  - `simulationCLI` uses the allocated control port when no `--control-port` override is supplied.

Call the runner inside an `effection` scope to start the graph:

```ts
const runner = useServiceGraph(services, options);

main(function* () {
  const graph = yield* runner(["api"]); // subset is optional
});
```

The runner returned by `useServiceGraph(...)` is reusable and always returns an `Operation<ServiceGraph<ServicesMap>>`. If you need a promise-friendly lifecycle, wrap the graph in a test rig with `createServiceTestRig(...)`.

When you need to override runtime behavior at the call site, the runner also accepts a second argument:

```ts
type ServiceGraphRunOptions = {
  watch?: boolean;
  watchDebounce?: number;
  controlPort?: number;
  dashboard?: string | URL;
  exclude?: string[];
};

const graph = yield * runner(["api"], { controlPort: 4310 });
```

File watching: pass `options.watch = true` and `options.watchDebounce` to enable watching and restart propagation across dependents. This is enabled through the CLI helper.
Pass `runner(..., { controlPort })` to override the control port for a single run.
Exclude services: pass `runner(undefined, { exclude: ["worker"] })` or combine it with a subset to skip named services and automatically prune dependents that no longer have their startup requirements.

#### Serving your own dashboard

Point `dashboard` at a local directory containing `index.html`, such as your frontend's build output:

```ts
export const services = useServiceGraph(servicesMap, {
  dashboard: new URL("./dist/", import.meta.url),
});
```

The control plane serves `index.html` at `/` and files such as `assets/app.js` at their corresponding URLs. Built-in control-plane endpoints take precedence. For browser navigation to a client-side route with no matching file, the server returns `index.html` so direct links and refreshes work. Paths whose last segment has a file extension (such as `/reports/v1.2` or `/assets/missing.js`) return 404 if no file matches. Build the dashboard with its assets rooted at `/` so they load from deep links. Express follows symlinks in the dashboard directory, so the directory and its links should point only to files intended to be served. A string path is relative to the working directory unless absolute. You can also set `dashboard` in the runner options. Without `dashboard`, `/` currently returns the same JSON as `/data`.

The page can read `/data` for shared data and `/status` for the current service states, ports, and dependencies. The `/events` WebSocket sends `{ type: "snapshot", data, status }` on connect and after service status changes. Each Foundation simulator exposes its own store state, routes, and request logs at `/_simulation/state` or as live snapshots over `/_simulation/events` on its reported port. See [`example/dashboard`](example/dashboard/) for a page that uses the live graph.

Each item in the `ServicesMap` passed as the first argument to `useServiceGraph` is a `ServiceDefinition`.

```ts
type ServiceDefinition<T> = {
  operation: Operation<T>;
  ports?: readonly number[];
  watch?: string[];
  watchDebounce?: number;
  dependsOn?: {
    startup?: string[];
    waitFor?: string[];
    restart?: string[];
  };
};
```

##### `operation`

- In most cases, pass `useSimulation(args)` or `useService(args)`.
- Each service must provide an `operation: Operation<void>` or another long-lived `effection` operation that resolves when the service is ready.
- The operation may also return service metadata such as `{ port: number }` or `{ port: number; pid: number }` to surface runtime information in the graph's `status` map. We also track all PIDs launched through `@effectionx/process` so the graph can track their lifecycle and clean them up in failure situations.
- If you are defining your own custom operation, use `try { ... yield* suspend(); } finally { ... }` inside an `effection` operation or `resource()` to run cleanup logic when the service stops.

##### `ports` and `allocatePorts`

Declare each service's preferred ports as an ordered list of numbers. To run the same graph from multiple worktrees, for example, use `cwd` to assign each checkout a repeatable block of ports.

```ts
import { createHash } from "node:crypto";
import { useServiceGraph, useSimulation, type GraphPortInfo } from "@simulacrum/server";

function allocatePorts({ cwd, services }: GraphPortInfo) {
  const hash = createHash("sha256").update(cwd).digest().readUInt32BE(0);
  const blockSize = 32;
  let nextPort = 20_000 + (hash % 1_000) * blockSize;

  return Object.fromEntries(
    Object.entries(services).map(([name, ports]) => [name, ports.map(() => nextPort++)]),
  );
}

export const graph = useServiceGraph(
  {
    api: {
      ports: [5000, 5001],
      operation: useSimulation("api", "./api-simulator.ts"),
    },
    auth: {
      ports: [5002],
      operation: useSimulation("auth", "./auth-simulator.ts"),
    },
  },
  { controlPort: 43034, allocatePorts },
);
```

The hash selects one of 1,000 blocks starting at port 20,000. This graph uses four ports in a 32-port block, and the same checkout path and port declarations produce the same assignments each time. Setting `controlPort` adds the preferred port as `services.simulacrum[0]` in the allocator input. The graph uses the returned `simulacrum[0]` to bind the control plane.

This is useful such as when using Playwright which needs the port allocation for these services in the config. A Playwright config can import the graph and compute its URLs before the services start.

```ts
import { graph } from "./service-graph.ts";

const {
  api: apiPorts,
  simulacrum: [controlPort],
} = graph.allocatePorts();
const baseURL = `http://127.0.0.1:${apiPorts[0]}`;
const readyURL = `http://127.0.0.1:${controlPort}/ready`;
```

An allocator receives `{ cwd, services }` and can return the port table directly or return a promise. With an async allocator, use `const ports = await graph.allocatePorts()`. The allocator you pass should be pure to compute the same assignments from the same inputs so a separate process, such as Playwright, can find an existing graph. CLI commands such as `--status`, `--restart`, and `--stop` run in separate processes and recompute the control port. Keep `simulacrum[0]` stable and nonzero for the same checkout.

Custom Effection operations can read their assigned ports with `yield* ServicePorts.get()` and use them to configure processes they launch.

#### Test rigs

Use a test rig when you want to start the graph and then derive helper clients or other testing utilities from the running services.

```ts
useServiceTestRig(
  serviceGraph,
  options?: {
    subset?: string[];
    createWith?: ({ graph }) => With;
  },
): () => Operation<{ graph: ServiceGraph; with: With }>

createServiceTestRig(
  serviceGraph,
  options?: {
    subset?: string[];
    createWith?: ({ graph }) => With;
  },
): () => StartableTask<{ graph: ServiceGraph; with: With }>
```

- `useServiceTestRig(...)` is the `Operation`-flavored version for use inside an Effection scope.
- `createServiceTestRig(...)` is the `Promise`-flavored version for any non-Effection caller that still needs explicit shutdown.
- `createWith({ graph })` runs after the graph has started. Read `graph.ports` for the full table computed at startup, including secondary ports and ports for services outside the selected subset.
- Read `graph.status.get(serviceName)` for a started service's state, bound port, PID, and command when available. Use the bound port when a simulator allocates an ephemeral port with `0` or you need the effective control port after an override.
- `createWith(...)` returns the helper object directly. In practice that means you will usually put generator methods on the helpers for Effection usage and async methods on the helpers for promise usage.

```ts
const services = useServiceGraph({
  api: {
    operation: useSimulation("api", createApiSimulator),
  },
});

const createRig = createServiceTestRig(services, {
  createWith({ graph }) {
    const port = graph.status.get("api")?.port;
    return {
      api: createApiClient({ baseURL: `http://127.0.0.1:${port}` }),
    };
  },
});

const rig = await createRig().start();

await rig.with.api.getUsers();
```

##### `dependsOn`

```ts
dependsOn?: {
  startup?: string[];
  waitFor?: string[];
  restart?: string[];
}
```

- `startup` lists services that must start before this one.
- `waitFor` makes this service wait for any listed services that are selected for the same run to become ready. Subset selection and exclusion pruning still follow `startup`, and restarts follow `restart`. A dependency cycle among selected services through `startup` or `waitFor` is an error.
- `restart` lists services whose restart should trigger a restart of this service (useful when using the watcher).

##### `watch` Watching & restart propagation

```ts
watch?: string[];
```

To enable file‑watching: pass `{ watch: true }` to the `useServiceGraph` options and add `watch` paths to your `ServiceDefinition` objects. The watcher is only started when you explicitly request it (and when at least one service includes `watch` paths). The watcher computes transitive dependents (using `dependsOn.restart`) and emits restart updates so restarts propagate deterministically.

#### `globalData`: simulacrum gateway data shared across the graph

When you call `useServiceGraph(...)` you may pass an optional `globalData` object in the options. The runner starts an HTTP data service, the simulacrum gateway, that serves that object so tests and child simulations can discover configuration or shared fixtures.

- Endpoints: `GET /data` returns the full `globalData` JSON and `GET /data/<key>` returns a single key, or a `404`/`400` as appropriate.
- Runtime control endpoints: `GET /health` reports that the runtime service is up, `GET /status` returns the current known ports and pids for services in the graph, and `POST /stop` requests shutdown when the graph was started through the CLI control flow.
- Discovery: the gateway registers its listening port on the graph `status` map under the key `"simulacrum"`.
- Service integration: when starting child simulations via `useSimulation` or `simulationCLI`, the runner passes the gateway port to the child so it can fetch `globalData` during startup.

A stable control port lets CLI commands reconnect to a background graph. When you allocate the port dynamically, use the same port across invocations as described in [ports and allocatePorts](#ports-and-allocateports).

```ts
const runner = useServiceGraph(
  {
    child: { operation: useSimulation("child", "./child-main.ts") },
  },
  { globalData: { featureFlag: true } },
);

main(function* (): Operation<void> {
  const services = yield* runner();
  const simulacrumPort = services.status.get("simulacrum")?.port;
  const res = yield* until(fetch(`http://127.0.0.1:${simulacrumPort}/data`));
  const data = yield* until(res.json());
  console.log(data);
});
```

The gateway is intended for local development and tests only. Conceptually, it provides a small orchestration data service for the active graph.

### ServiceRunner & returned values

The runner returned by `useServiceGraph` is itself an operation. This allows it to be portable. Define it in one spot, then import it into any CLI, start scripts or test runners of your choosing at start it there. Optionally, it takes an argument, `subset`, to only start part of the graph, and runtime options such as `exclude` to skip specific services.

##### `subset`

When calling the runner you may pass a subset (e.g. `yield* runner(["serviceA"])`). Any required startup dependencies are included automatically. This is particularly useful when focusing on a specific feature or test case.

##### `exclude`

When calling the runner you may pass `exclude` in the second argument (e.g. `yield* runner(undefined, { exclude: ["serviceB"] })`). Excluded services are removed from the graph, and any dependent services that can no longer satisfy their startup dependencies are pruned automatically.

##### returned graph

The runner operation returns an object with the following shape:

- `services` — the original service definitions passed to `useServiceGraph`
- `status` — a `Map<string, ServiceStatus>` with runtime metadata for each service, including optional `port` and `pid` when the operation returns that information
- `serviceUpdates` — a `Stream` of watcher updates when watching is enabled, otherwise `undefined`
- `serviceChanges` — a `Stream` of watcher restart events when watching is enabled, otherwise `undefined`

If a service operation returns an object like `{ port: number }` or `{ port: number; pid: number }`, that information is recorded on `status` so tests can discover listening endpoints.

### Simulation & process helpers 🔧

This package provides a few helpers to run simulations and external processes in common patterns:

#### useSimulation(name, factoryOrModulePath, options?)

`useSimulation` is built upon two main code paths.

##### `useSimulation(name: string, modulePath: string): Operation<{ port: number; pid: number }>`

Starts a simulator in a fresh child process. This is the preferred form when you want reliable watch-driven restarts and a fresh module graph on each start.

###### Parameters

- `name` - human-readable name used in logs and graph status
- `modulePath` - path to the simulator module to execute in the child process

###### Returns

- `Operation<{ port: number; pid: number }>`

```ts
operation: useSimulation("service-key-for-logs", "./simulator/my-simulator.js");
```

##### `useSimulation(name: string, createFactory: (initData?: unknown) => FoundationSimulator): Operation<{ port: number }>`

Starts a simulator in the current process. This is the simplest form when you do not need subprocess isolation or module reload semantics. If you local development setup has issues with `child_process`, this is the alternative option.

###### Parameters

- `name` - human-readable name used in logs and graph status
- `createFactory` - a function that returns a `FoundationSimulator`

###### Returns

- `Operation<{ port: number }>`

```ts
operation: useSimulation("app", (initData) => {
  // do something with initData and/or pass it to your simulator through the closure
  return createFoundationSimulationServer({ port: 0 });
});
```

If `globalData` is set on the graph runner, `useSimulation` fetches it from the simulacrum gateway and passes it as `initData` to your factory or child module.

`useSimulation` records the simulator's bound port in the graph `status` map. Both forms accept `{ port }` to set the listening port when the service has no assigned graph port. Otherwise the simulator uses its own configured default.

> [!WARNING]
> Watching and code reload semantics are only fully supported when the simulator runs as a subprocess. Restarting an in-process simulator does not clear the module cache.

#### Running child-process simulations

When the second argument to `useSimulation` is a module path string, it runs the simulator in a fresh child process using `./bin/run-simulation-child.ts`. This mode isolates module cache and is the recommended form for watch-driven restarts.

The child-process flow looks like this:

1. `useSimulation` starts the wrapper `./bin/run-simulation-child.ts <modulePath>`.
2. If a simulacrum gateway is running, the wrapper also receives `--simulacrum-port` so the child can fetch `globalData`.
3. The child prints a first ready line like `{ "ready": true, "port": 12345 }` to stdout.
4. `useSimulation` reads that line, captures the port, and records it in the graph `status` map.
5. Non-JSON stdout is forwarded to logs as normal.
6. If the child exits before emitting the ready line, `useSimulation` rejects.

If you build the simulator with `@simulacrum/foundation-simulator`, this wiring is handled for you.

Example:

```ts
operation: useSimulation("service-key-for-logs", "./simulator/my-simulator.js");
```

> [!WARNING]
> TypeScript child modules require a runtime with built-in TypeScript support, such as Node.js 24 or newer. JavaScript modules work as-is.

#### About `@simulacrum/foundation-simulator`

Use `createFoundationSimulationServer()` to create a server that returns a `FoundationSimulator`, which is the shape expected by the factory form of `useSimulation`.

#### useService(name, cmd, options?)

```ts
useService(
  name: string,
  cmd: string,
  options?: {
    wellnessCheck?: {
      operation: (stdio: Stream<string, void>) => Operation<Result<void>>;
      timeout?: number;
      frequency?: number;
    };
  },
): Operation<void>
```

Starts an external process and optionally waits for a wellness check before reporting the service as ready.

###### Parameters

- `name` - human-readable name used in logs and graph status
- `cmd` - command to execute for the service process
- `options` - optional process readiness configuration

###### Returns

- `Operation<void>` - a long-lived operation that stays active until the service is stopped

`useService` forwards stdout and stderr to the package logger and keeps the operation alive until it goes out of scope.

The `options.wellnessCheck` object supports:

- `operation(stdio)` - an operation that inspects process output and returns an Effection `Result<void>` when the service should be considered ready
- `timeout` - maximum time to wait for the wellness check to succeed
- `frequency` - polling or retry frequency for the wellness check

#### simulationCLI(serviceGraph)

- `simulationCLI` wraps the runner in a small CLI loop and provides convenience flags: `--services`, `--watch`, `--watch-debounce`, `--startup-timeout`, `--background`, `--stop`, and `--control-port`.
- Use the CLI helper for local development workflows where you want to run your graph directly from a file (see `service-graph.ts` examples above).
- Foreground and background CLI modes launch a managed child process to provide robustness against various external process kills or failures. Foreground inherits terminal stdio and requests graceful shutdown through the control plane on Ctrl+C; `--background` detaches the child. `useServiceTestRig` / `createServiceTestRig` run the service graph in-process allowing the test runner to manage the service lifecycle.

```bash
# foreground
node ./service-graph.ts --services api,auth --watch

# background with a stable control port
node ./service-graph.ts --background --control-port 4310

# background with the default control port (43034)
node ./service-graph.ts --background

# later, stop that backgrounded graph
node ./service-graph.ts --stop --control-port 4310

# later, stop the graph on the default control port
node ./service-graph.ts --stop
```

- Foreground inherits stdio to print it to your terminal. On POSIX, the managed graph runs in its own process group so the launcher handles terminal Ctrl+C. The launcher requests `POST /stop` and waits for graceful shutdown before signaling the managed child as a fallback. `--background` runs a detached process and waits until all selected services report ready.
- `--stop` sends `POST /stop` to the runtime service on the requested control port. It works for both foreground and background graphs.
- An explicit `--control-port` overrides the allocated or configured port. With no configured `controlPort`, the CLI uses `43034` for managed launches and control commands. For dynamically allocated ports, see [ports and allocatePorts](#ports-and-allocateports).
- The `--background` mode polls the control plane's HTTP `GET /ready` endpoint internally. Each request waits up to 30 seconds, and the client retries after a 504 until its total startup wait expires.
- `--startup-timeout` sets the total background CLI wait in milliseconds and defaults to `120000`. `simulationCLI` also accepts `startupTimeout` in its options. If it expires, the CLI requests graceful graph shutdown, waits for the shared grace period, then escalates if needed before reporting the timeout.

The control plane's `/health` endpoint reports whether its HTTP server is running. `/status` returns an immediate service-state snapshot, including configured `startup`, `waitFor`, and `restart` dependencies and the command and arguments for services that launch a process. The `/events` WebSocket includes the same dependency map in its snapshots. When a tracked process exits, its service reports `lastExit` with the observed exit code and/or signal; graph-requested restarts may also include `requestedSignal`. The `simulacrum` service also reports the graph's `launcher` command; this can differ from its `command` when a wrapper such as `unshare` or `tini` is used, see below.

##### Custom graph launcher

Pass an optional second argument to `simulationCLI` to customize how the managed graph process is launched. Its `launchGraph` hook receives the launch request and a default launcher it can delegate to. For example, a team using only Linux could wrap the graph in a PID namespace and use `tini` as its init process:

```ts
import { simulationCLI } from "@simulacrum/server";

simulationCLI(services, {
  launchGraph(request, launch) {
    return launch({
      ...request,
      command: "unshare",
      args: [
        "--user",
        "--map-root-user",
        "--pid",
        "--fork",
        "--mount-proc",
        "--kill-child",
        "tini",
        "-g",
        "--",
        request.command,
        ...request.args,
      ],
    });
  },
});
```

This example requires `tini` to be on `PATH` and unprivileged user namespaces to be enabled. If user namespaces are disabled, use an appropriately privileged setup instead.

The same hook is then used in foreground and background modes. The request includes the mode, stdio policy, and detachment setting. The default launcher uses Node's child-process API in both modes. Custom launchers can delegate with a modified request or implement their own spawning behavior; foreground launchers should preserve stdio and forward SIGINT for graceful shutdown.

## Development

The `example` folder contains runnable examples demonstrating `useServiceGraph`. The `test` folder includes tests based on the Node test runner which pull from the `example` folder or create their own fixtures to test the APIs.
