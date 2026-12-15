import { parseArgs } from "node:util";
import {
  main,
  call,
  ensure,
  exit,
  race,
  sleep,
  suspend,
  until,
  useAbortSignal,
  useScope,
  type Operation,
  type Subscription,
} from "effection";
import { timebox } from "@effectionx/timebox";
import type { ChildProcess } from "node:child_process";
import { on } from "@effectionx/node/events";
import { useAttributes } from "./logging.ts";
import type {
  ServiceDefinition,
  ServiceGraphRunOptions,
  ServiceGraphRunner,
  ServiceGraphStatus,
} from "./service-graph.ts";
import { Debugging, logger } from "./logging.ts";
import { launchGraphProcess, signalGraphProcess, type GraphLaunchHook } from "./graph-process.ts";
import { DEFAULT_PROCESS_SHUTDOWN_GRACE } from "./reaper.ts";
import { resolvePortAllocation, type GraphPorts } from "./service-ports.ts";
import { GraphStartupPorts } from "./service-graph-context.ts";

export type { GraphLaunchHook, GraphLaunchRequest } from "./graph-process.ts";

export const DEFAULT_CONTROL_PORT = 43034;
export const DEFAULT_STARTUP_TIMEOUT = 120_000;

export type SimulationCLIOptions = {
  launchGraph?: GraphLaunchHook;
  startupTimeout?: number;
};

function* nextEvent<T extends unknown[]>(subscription: Subscription<T, never>): Operation<T> {
  const next = yield* subscription.next();
  if (next.done) throw new Error("event stream closed unexpectedly");
  return next.value;
}

function parseServiceList(value: string | undefined): string[] | undefined {
  if (!value) {
    return undefined;
  }

  return value
    .split(",")
    .map((service) => service.trim())
    .filter(Boolean);
}

function parseControlPort(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`invalid control port '${value}'`);
  }
  return port;
}

function parseStartupTimeout(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;

  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 0) {
    throw new Error(`invalid startup timeout '${value}'`);
  }
  return timeout;
}

function* waitForControlService(controlPort: number, startupTimeout: number) {
  const result = yield* timebox(startupTimeout, function* () {
    const signal = yield* useAbortSignal();
    while (true) {
      let response: Response;
      try {
        response = yield* until(fetch(`http://127.0.0.1:${controlPort}/ready`, { signal }));
      } catch {
        if (signal.aborted) return;
        yield* sleep(25);
        continue;
      }

      if (response.status === 504) {
        yield* until(response.text());
        continue;
      }
      if (!response.ok) {
        const reason = yield* until(response.text());
        throw new Error(`background graph on port ${controlPort} did not become ready: ${reason}`);
      }
      return;
    }
  });

  if (result.timeout) {
    throw new Error(
      `background graph on port ${controlPort} did not become ready within ${startupTimeout}ms`,
    );
  }
}

function* requestGraphStop(controlPort: number): Operation<boolean> {
  try {
    const response = yield* until(
      fetch(`http://127.0.0.1:${controlPort}/stop`, {
        method: "POST",
        signal: AbortSignal.timeout(1_000),
      }),
    );
    return response.status === 202;
  } catch {
    return false;
  }
}

function* waitForChildExit(
  child: ChildProcess,
  exits: Subscription<[number | null, NodeJS.Signals | null], never>,
  timeout: number,
): Operation<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return yield* race([
    call(function* () {
      yield* nextEvent(exits);
      return true;
    }),
    call(function* () {
      yield* sleep(timeout);
      return false;
    }),
  ]);
}

function* stopManagedChild(child: ChildProcess, controlPort: number) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  const exits = yield* on<[number | null, NodeJS.Signals | null]>(child, "exit");
  const stopAccepted = yield* requestGraphStop(controlPort);
  if (stopAccepted && (yield* waitForChildExit(child, exits, DEFAULT_PROCESS_SHUTDOWN_GRACE))) {
    return;
  }

  signalGraphProcess(child, "terminate");
  if (yield* waitForChildExit(child, exits, DEFAULT_PROCESS_SHUTDOWN_GRACE)) return;

  if (child.exitCode === null && child.signalCode === null) {
    signalGraphProcess(child, "kill");
    if (child.exitCode === null && child.signalCode === null) yield* nextEvent(exits);
  }
}

function* waitForBackgroundGraph(controlPort: number, child: ChildProcess, startupTimeout: number) {
  const exits = yield* on<[number | null, NodeJS.Signals | null]>(child, "exit");
  const errors = yield* on<[Error]>(child, "error");
  let ready = false;

  yield* ensure(function* () {
    if (ready) return;
    try {
      yield* stopManagedChild(child, controlPort);
    } catch {
      // Preserve the startup failure while making a best-effort shutdown.
    }
  });

  yield* race([
    waitForControlService(controlPort, startupTimeout),
    call(function* () {
      const [code, signal] = yield* nextEvent(exits);
      throw new Error(
        `managed graph exited before becoming ready (code ${code}, signal ${signal})`,
      );
    }),
    call(function* () {
      const [error] = yield* nextEvent(errors);
      throw error;
    }),
  ]);
  ready = true;
}

function* waitForForegroundGraph(child: ChildProcess, controlPort: number) {
  const exits = yield* on<[number | null, NodeJS.Signals | null]>(child, "exit");
  const errors = yield* on<[Error]>(child, "error");

  yield* ensure(function* () {
    yield* stopManagedChild(child, controlPort);
  });

  const outcome = yield* race([
    call(function* () {
      const [code, signal] = yield* nextEvent(exits);
      return { type: "exit" as const, code, signal };
    }),
    call(function* () {
      const [error] = yield* nextEvent(errors);
      return { type: "error" as const, error };
    }),
  ]);

  if (outcome.type === "error") throw outcome.error;
  if (outcome.code !== 0) {
    throw new Error(`foreground graph exited (code ${outcome.code}, signal ${outcome.signal})`);
  }
}

function* hasControlService(controlPort: number) {
  try {
    const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/health`));
    return response.ok;
  } catch (ignore) {
    return false;
  }
}

function* getControlServiceStatus(controlPort: number) {
  try {
    const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
    if (!response.ok) {
      return undefined;
    }

    return (yield* until(response.json())) as ServiceGraphStatus;
  } catch (ignore) {
    return undefined;
  }
}

function* throwIfGraphAlreadyRunning(controlPort: number) {
  if (!(yield* hasControlService(controlPort))) {
    return;
  }

  const runningGraph = yield* getControlServiceStatus(controlPort);
  throw new Error(
    `a background graph is already running on http://127.0.0.1:${controlPort} from ${runningGraph?.cwd ?? "unknown working directory"}; use --stop to stop it first`,
  );
}

/**
 * CLI operation that parses args and runs a service graph runner.
 *
 * This operation accepts the runner returned by `useServiceGraph` and starts
 * the requested subset of services. It supports `--services` (comma
 * separated), `--watch` and `--watch-debounce` options for convenience when
 * iterating on local development.
 *
 * @param serviceGraph - runner factory returned by `useServiceGraph`
 */
export function* simulationCLIOp<S extends Record<string, ServiceDefinition<string, any>>>(
  serviceGraph: ServiceGraphRunner<S>,
  options: SimulationCLIOptions = {},
) {
  yield* ensure(() => logger.debug("simulationCLI finally"));

  const { values, positionals } = parseArgs({
    options: {
      services: { type: "string", short: "s" },
      "exclude-services": { type: "string" },
      debug: { type: "boolean", short: "d", default: false },
      help: { type: "boolean", short: "h" },
      watch: { type: "boolean" },
      "watch-debounce": { type: "string" },
      "startup-timeout": { type: "string" },
      background: { type: "boolean" },
      stop: { type: "boolean" },
      restart: { type: "boolean" },
      status: { type: "boolean" },
      "restart-service": { type: "string" },
      "control-port": { type: "string" },
    },
    allowPositionals: true,
    allowNegative: true,
    allowUnknown: true,
  });

  function* printUsage() {
    process.stdout.write(
      `Usage: cli [-s|--services serviceName] [--exclude-services serviceName] [--watch] [--watch-debounce ms] [--startup-timeout ms] [--background --control-port port] [--stop --control-port port] [--restart --restart-service serviceName]`,
    );
  }

  if (values.help) {
    return yield* printUsage();
  }

  if (values.restart && values.stop) {
    throw new Error("--restart and --stop cannot be used together");
  }

  if (values.restart && values.background) {
    throw new Error("--restart and --background cannot be used together");
  }

  const subset = parseServiceList(values.services as string | undefined);
  const excluded = parseServiceList(values["exclude-services"] as string | undefined);
  const requestedControlPort = parseControlPort(values["control-port"] as string | undefined);
  const startupTimeout =
    parseStartupTimeout(values["startup-timeout"] as string | undefined) ??
    options.startupTimeout ??
    DEFAULT_STARTUP_TIMEOUT;
  if (!Number.isSafeInteger(startupTimeout) || startupTimeout < 0) {
    throw new Error(`invalid startup timeout '${startupTimeout}'`);
  }
  const configuredControlPort = serviceGraph.options?.controlPort;
  let controlPort = requestedControlPort ?? configuredControlPort ?? DEFAULT_CONTROL_PORT;
  let allocatedPorts: GraphPorts | undefined;
  if (
    requestedControlPort === undefined &&
    configuredControlPort !== undefined &&
    serviceGraph.options?.allocatePorts
  ) {
    allocatedPorts = yield* resolvePortAllocation(serviceGraph.allocatePorts);
    controlPort = allocatedPorts.simulacrum?.[0] ?? controlPort;
  }
  yield* useAttributes({
    name: "cli",
    subset: subset ? subset.join(", ") : "",
    excludedServices: excluded ? excluded.join(", ") : "",
    watch: String(!!values.watch),
    watchDebounce: String(values["watch-debounce"] ?? ""),
    startupTimeout: String(startupTimeout),
    debug: String(!!values.debug),
    background: String(!!values.background),
    stop: String(!!values.stop),
    restart: String(!!values.restart),
    restartService: String(values["restart-service"] ?? ""),
    controlPort: String(controlPort ?? ""),
  });

  const runOptions: ServiceGraphRunOptions = {
    watch: !!values.watch,
    controlPort: configuredControlPort === undefined ? requestedControlPort : controlPort,
    exclude: excluded,
  };
  if (values["watch-debounce"]) {
    runOptions.watchDebounce = Number(values["watch-debounce"]);
  }

  yield* Debugging.set(values.debug);

  if (values.stop) {
    const response = yield* until(
      fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" }),
    );
    if (!response.ok) {
      throw new Error(`failed to stop background graph on port ${controlPort}: ${response.status}`);
    }
    return;
  }

  if (values.status) {
    const backgroundControlPort = controlPort ?? DEFAULT_CONTROL_PORT;
    const url = new URL(`http://127.0.0.1:${backgroundControlPort}/status`);
    const response = yield* until(fetch(url.toString(), { method: "GET" }));
    if (!response.ok) {
      throw new Error(
        `failed to fetch status of background graph on port ${backgroundControlPort}: ${response.status}`,
      );
    }
    const json = (yield* until(response.json())) as ServiceGraphStatus;
    if (typeof json === "object" && json && "cwd" in json) {
      console.log(
        `cwd: ${json.cwd}\nservices:\n${
          "services" in json
            ? Object.entries(json.services)
                .map(
                  ([name, info]) =>
                    `  ${name}: ${info.state ?? "unknown"}${info.port ? `; port ${info.port}` : ""}${info.pid ? `; pid ${info.pid}` : ""}${info.command ? `; command ${JSON.stringify(info.command)}` : ""}${info.launcher ? `; launcher ${JSON.stringify(info.launcher)}` : ""}${info.lastExit ? `; last exit ${JSON.stringify(info.lastExit)}` : ""}`,
                )
                .join("\n")
            : "no service info available"
        }`,
      );
    }
    return;
  }

  if (values.restart || values["restart-service"]) {
    const backgroundControlPort = controlPort ?? DEFAULT_CONTROL_PORT;
    const service = values["restart-service"] as string | undefined;
    const url = new URL(`http://127.0.0.1:${backgroundControlPort}/restart`);
    if (service) {
      url.searchParams.set("service", service);
    }
    const response = yield* until(fetch(url.toString(), { method: "POST" }));
    if (!response.ok) {
      const text = yield* until(response.text());
      throw new Error(
        `failed to restart background graph on port ${backgroundControlPort}:\n  ${text}`,
      );
    }
    const json = yield* until(response.json());
    if (typeof json === "object" && json && "ok" in json && json.ok) {
      console.log(
        `restart request accepted for service '${service ?? "all"}' on background graph at port ${backgroundControlPort}`,
      );
    }
    return;
  }

  if (positionals[0] !== "start") {
    const mode = values.background ? "background" : "foreground";
    yield* throwIfGraphAlreadyRunning(controlPort);

    const child = launchGraphProcess(mode, controlPort, options.launchGraph);
    if (mode === "background") {
      yield* waitForBackgroundGraph(controlPort, child, startupTimeout);
      yield* logger.stdout(`background graph ready on http://127.0.0.1:${controlPort}`);
    } else {
      yield* waitForForegroundGraph(child, controlPort);
    }
    return;
  }

  if (values.background) {
    throw new Error("use --background without the 'start' subcommand");
  }

  yield* throwIfGraphAlreadyRunning(controlPort);

  const scope = yield* useScope();
  const startupOptions = {
    ...runOptions,
    [GraphStartupPorts]: allocatedPorts,
    requestStop() {
      scope.run(() => exit(0));
    },
  };
  yield* serviceGraph(subset as Array<keyof S> | undefined, startupOptions);

  yield* suspend();
}

/**
 * Run a service graph runner inside an effection main loop suitable for use
 * as a Node CLI. Stop requests shut down `main` even during graph startup.
 *
 * @param serviceGraph - runner factory returned by `useServiceGraph`
 */
export async function simulationCLI<S extends Record<string, ServiceDefinition<string, any>>>(
  serviceGraph: ServiceGraphRunner<S>,
  options: SimulationCLIOptions = {},
) {
  try {
    return await main(() => simulationCLIOp(serviceGraph, options));
  } catch (err) {
    process.exitCode = 1;
    console.error("simulationCLI error:", err instanceof Error ? err.stack : err);
  }
}
