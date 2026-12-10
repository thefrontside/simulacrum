import {
  type Operation,
  type Stream,
  resource,
  spawn,
  withResolvers,
  each,
  createContext,
} from "effection";
import { ProcessApi } from "@effectionx/process";

import { useAttributes } from "./logging.ts";
import { type ServiceUpdate, useWatcher } from "./watch.ts";
import { logger } from "./logging.ts";
import { useControlPlane } from "./control-plane.ts";
import { getOperationMetadata } from "./operation-metadata.ts";
import type { ServiceInfo, ServiceStatusRecord } from "./service-status.ts";
export type { ServiceInfo } from "./service-status.ts";
import { selectServices, startupOrderDependencies } from "./select-services.ts";
import { consumeGraphLauncher } from "./launch-metadata.ts";
import { GraphLauncher } from "./service-graph-context.ts";

/**
 * Context key for the Simulacrum gateway listening port.
 *
 * When `useServiceGraph` starts the optional simulacrum gateway (via the
 * `globalData` option) it sets this context value to the listening port so
 * operations in the graph (including `useSimulation`) can discover and fetch the `/data` payload.
 */
export const SimulacrumEndpoint = createContext<number>("SimulacrumEndpoint");

export type ServiceDefinition<S, T = unknown> = {
  operation: Operation<T>;
  // folders/files to watch for changes which should cause a restart
  watch?: string[];
  // debounce in milliseconds to coalesce rapid changes for this service
  watchDebounce?: number;
  dependsOn?: { startup?: readonly S[]; waitFor?: readonly S[]; restart?: readonly S[] };
  options?: {
    // Keep an options object for future expansion or hooks; currently unused when operation is present
  };
};

type ServiceMap = Record<string, ServiceDefinition<string, any>>;

export type ServiceGraph<S extends ServiceMap> = {
  services: S;
  serviceUpdates: Stream<ServiceUpdate, unknown> | undefined;
  serviceChanges: Stream<ServiceUpdate, unknown> | undefined;
  status: Map<string, ServiceStatus>;
};

export type ServiceGraphStatus = {
  cwd: string;
  services: Record<string, ServiceInfo>;
};

export type ServiceStatus = Pick<
  ServiceStatusRecord,
  "startup" | "running" | "state" | "port" | "pid" | "command" | "launcher" | "lastExit"
>;

export type ServiceGraphRunOptions = {
  watch?: boolean;
  watchDebounce?: number;
  controlPort?: number | undefined;
  exclude?: string[] | undefined;
  requestStop?: (() => void) | undefined;
  requestRestart?: ((service?: string) => void) | undefined;
};

export type ServiceGraphOptions = {
  globalData?: Record<string, unknown>;
  watch?: boolean;
  watchDebounce?: number;
  controlPort?: number;
};

export type ServiceGraphRunner<S extends ServiceMap> = ((
  subset?: Array<keyof S>,
  runOptions?: ServiceGraphRunOptions,
) => Operation<ServiceGraph<S>>) & {
  options?: ServiceGraphOptions | undefined;
};

export type ServiceGraphFor<R extends ServiceGraphRunner<any>> =
  R extends ServiceGraphRunner<infer S> ? ServiceGraph<S> : never;

/**
 * Start a graph of services with dependency ordering and optional file
 * watching/restart behavior.
 *
 * Each service is defined as a `ServiceDefinition` that includes an
 * `operation: Operation<T>` which should return once the service is ready. The
 * returned runner function yields the graph resource directly for Effection
 * callers.
 *
 * @param services - a map of service names to definitions
 * @param options - optional graph configuration such as `globalData`, watching, and `controlPort`
 * @returns a runner function returning the graph operation
 */
export function useServiceGraph<S extends ServiceMap>(
  services: S,
  options?: ServiceGraphOptions,
): ServiceGraphRunner<S> {
  const runner: ServiceGraphRunner<S> = (
    subset?: Array<keyof S>,
    runOptions?: ServiceGraphRunOptions,
  ) => {
    return resource<ServiceGraph<S>>(function* (provide) {
      yield* GraphLauncher.set(consumeGraphLauncher());

      const effectiveRunOptions = {
        watch: runOptions?.watch ?? options?.watch,
        watchDebounce: runOptions?.watchDebounce ?? options?.watchDebounce,
        controlPort: runOptions?.controlPort ?? options?.controlPort,
        exclude: runOptions?.exclude,
        requestStop: runOptions?.requestStop,
      };

      // label the root of the service graph operation
      yield* useAttributes({
        name: "serviceGraph",
        totalServices: String(Object.keys(services).length),
      });
      const selection = selectServices(services, subset, effectiveRunOptions.exclude);
      const effectiveServices = selection.services;
      if (selection.filtered) {
        yield* useAttributes({
          name: "serviceGraph",
          requestedServices: Array.from(selection.requested ?? []).join(", "),
          excludedServices: Array.from(selection.excluded).join(", "),
          includedServices: Array.from(selection.selected).join(", "),
        });
        yield* logger.stdout(
          `simulation starting with services: ${Array.from(selection.selected).join(", ")}`,
        );
      }

      const status = new Map<string, ServiceStatus>();
      const resolvedStartup = new Set<string>();

      let restartRequested = withResolvers<string | undefined>("wait for a restart request");
      function requestRestart(service?: string) {
        if (service !== undefined && !(service in effectiveServices)) {
          throw new Error(`unknown service '${service}'`);
        }

        const current = restartRequested;
        restartRequested = withResolvers<string | undefined>("wait for a restart request");
        current.resolve(service);
      }

      const controlPlane = yield* useControlPlane({
        data: options?.globalData ?? {},
        port: effectiveRunOptions.controlPort,
        services: Object.keys(effectiveServices),
        requestStop: effectiveRunOptions.requestStop,
        requestRestart,
      });
      yield* useAttributes({
        name: "serviceGraph",
        dataServicePort: String(controlPlane.port),
      });

      const controlServiceStatus = controlPlane.getServiceStatus("simulacrum");
      if (!controlServiceStatus) throw new Error("missing simulacrum service status");
      status.set("simulacrum", controlServiceStatus);
      controlServiceStatus.startup.resolve();

      // set the SimulacrumEndpoint in this operation scope so children started
      // in this graph can access the port via context
      yield* SimulacrumEndpoint.set(controlPlane.port);

      // start up a watcher only when the CLI or caller explicitly asks for it
      // or when at least one of the services has a `watch` configuration. by
      // default we avoid spinning up chokidar when not needed since it holds an
      // active file descriptor and has been observed to keep the process alive
      // even after the root scope has been cancelled.
      const shouldWatch =
        effectiveRunOptions.watch === true ||
        Object.values(effectiveServices).some((d) => Array.isArray(d.watch));

      const watcher = shouldWatch
        ? yield* useWatcher(
            effectiveServices,
            effectiveRunOptions.watchDebounce
              ? { watchDebounce: effectiveRunOptions.watchDebounce }
              : undefined,
          )
        : undefined;

      for (const name of Object.keys(effectiveServices)) {
        const def = effectiveServices[name];
        const serviceStatus = controlPlane.getServiceStatus(name);
        if (!serviceStatus) throw new Error(`missing status for service '${name}'`);
        status.set(name, serviceStatus);
        if (def.watch && watcher) {
          watcher.add(name, def.watch);
        }
      }

      function* bumpService(service: string) {
        yield* useAttributes({
          name: "watcher",
          reason: `restarting service ${service}`,
        });
        const task = status.get(service);
        if (!task) throw new Error(`missing status for service ${service}`);

        const metadata = getOperationMetadata(effectiveServices[service].operation);
        if (metadata?.watchSafe === false) {
          yield* logger.stderr(
            `warning: watched service '${service}' uses ${metadata.operationName ?? "an operation"} which may not reload module cache on restart. Skipping restart for this service.`,
          );
          return;
        }

        // log so it is clear in the inspector output when a restart is triggered
        yield* logger.stdout(`restarting service ${service}`);
        controlPlane.setServiceInfo(service, { state: "stopping" });
        controlPlane.setServiceInfo(service, { requestedSignal: "SIGTERM" });
        // Keep pending waiters attached until a startup completes.
        if (resolvedStartup.delete(service)) {
          task.startup = withResolvers<void>();
        }

        // Let the operation clean up before clearing its control-plane record.
        task.running.resolve();
      }

      if (watcher) {
        yield* spawn(function* () {
          yield* useAttributes({
            name: "watcher",
            reason: "startup",
          });
          // restart propagation to dependents is handled by useWatcher
          for (let restartService of yield* each(watcher.serviceChanges)) {
            yield* bumpService(restartService.service);
            yield* each.next();
          }
        });
      }

      yield* spawn(function* () {
        while (true) {
          const service = yield* restartRequested.operation;
          if (service === undefined) {
            for (const name of Object.keys(effectiveServices)) {
              yield* bumpService(name);
            }
          } else {
            yield* bumpService(service);
          }
        }
      });

      // small helper to await a service's dependencies
      function* waitDeps(name: string, restartCount: number): Operation<void> {
        const deps =
          restartCount === 0
            ? startupOrderDependencies(effectiveServices[name], selection.selected)
            : (effectiveServices[name].dependsOn?.restart ?? []);
        yield* useAttributes({
          name: `service ${name}`,
          depCount: String(deps.length),
        });
        for (const dep of deps) {
          const r = status.get(dep);
          if (!r) throw new Error(`missing readiness resolver for dependency '${dep}'`);
          yield* r.startup.operation;
        }
      }

      function* withRestarts(service: string) {
        // start at -1 so the first run is "restarted 0 times"
        let restartCount = -1;
        yield* useAttributes({
          name: `service ${service}`,
          dependencies: JSON.stringify(effectiveServices[service].dependsOn ?? {}),
        });
        while (true) {
          yield* useAttributes({
            name: `service ${service}`,
            status: `restarted ${++restartCount} times`,
          });
          yield* waitDeps(service, restartCount);
          controlPlane.setServiceInfo(service, { state: "starting" });

          const def = effectiveServices[service];
          const task = status.get(service);
          if (!task) throw new Error(`missing status for service '${service}'`);

          // each run gets its own running resolver so we can cancel it on demand
          task.running = withResolvers<void>();

          // run the service in a scoped child operation so it can be cleanly
          // cancelled when a file change triggers a restart
          const serviceTask = yield* spawn(function* () {
            yield* ProcessApi.around({
              *exec(args, next) {
                const [command, options] = args;
                return yield* controlPlane.trackProcess(
                  service,
                  command,
                  options,
                  next(...args),
                  false,
                );
              },
              *daemon(args, next) {
                const [command, options] = args;
                return yield* controlPlane.trackProcess(
                  service,
                  command,
                  options,
                  next(...args),
                  true,
                );
              },
            });

            // capture any returned listening info (e.g., from useSimulation)
            const maybeProvided = yield* def.operation;
            if (maybeProvided && typeof maybeProvided === "object") {
              if ("port" in maybeProvided && typeof maybeProvided.port === "number") {
                yield* useAttributes({
                  name: `service ${service}`,
                  port: String(maybeProvided.port),
                });
                controlPlane.setServiceInfo(service, { port: maybeProvided.port });
              }
              if ("pid" in maybeProvided && typeof maybeProvided.pid === "number") {
                yield* useAttributes({
                  name: `service ${service}`,
                  pid: String(maybeProvided.pid),
                });
                controlPlane.setServiceInfo(service, { pid: maybeProvided.pid });
              }
              if ("command" in maybeProvided) {
                controlPlane.setServiceInfo(service, {
                  command: maybeProvided.command,
                });
              }
            }

            if (task.state === "stopping") return;

            if (task.state !== "failed") {
              controlPlane.setServiceInfo(service, { state: "ready" });
            }
            resolvedStartup.add(service);
            task.startup.resolve();
            // wait until the watcher asks for this service to be restarted
            yield* task.running.operation;
          });
          try {
            yield* serviceTask;
          } catch (error) {
            controlPlane.setServiceInfo(service, { state: "failed" });
            throw error;
          }
          controlPlane.clearServiceInfo(service, "waiting");
        }
      }

      try {
        for (let service of Object.keys(effectiveServices)) {
          yield* spawn(function* () {
            yield* useAttributes({
              name: `service ${service}`,
            });
            yield* logger.debug(`service graph: spawning service ${service}`);
            yield* withRestarts(service);
          });
        }

        // Only resolve the graph after each requested service has completed its
        // initial startup so promise callers can use returned ports and other
        // runtime metadata immediately.
        for (let service of Object.keys(effectiveServices)) {
          const started = status.get(service);
          if (!started) throw new Error(`missing startup state for service '${service}'`);
          yield* started.startup.operation;
        }

        yield* provide({
          services,
          serviceUpdates: watcher?.serviceUpdates,
          serviceChanges: watcher?.serviceChanges,
          status,
        });
      } finally {
        yield* logger.debug("shutting down service graph");
      }
    });
  };

  runner.options = options;
  return runner;
}
