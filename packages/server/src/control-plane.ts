import {
  action,
  call,
  ensure,
  race,
  resource,
  sleep,
  spawn,
  until,
  type Operation,
  type Subscription,
  type WithResolvers,
  useScope,
  withResolvers,
} from "effection";
import type { ExecOptions, Process } from "@effectionx/process";
import type { ExitStatus } from "@effectionx/process";
import { on } from "@effectionx/node/events";
import { useAttributes } from "./logging.ts";
import { createServer } from "node:http";
import { logger } from "./logging.ts";
import type { Server, ServerResponse } from "node:http";
import express, { type RequestHandler } from "express";
import { WebSocketServer, WebSocket } from "ws";
import { type ProcessReaperClient, useProcessReaper } from "./reaper.ts";
import {
  ServiceStatusRecord,
  type ServiceInfo,
  type ServiceInfoUpdate,
  type ServiceState,
} from "./service-status.ts";
import { GraphLauncher } from "./service-graph-context.ts";
import type { ServiceGraphStatus } from "./service-graph.ts";
import { createDashboard } from "./dashboard.ts";

export type { ServiceInfo, ServiceState } from "./service-status.ts";
export type ControlPlaneServiceInfo = ServiceInfo;

export type ControlPlaneOptions = {
  data?: Record<string, unknown>;
  port?: number | undefined;
  dashboard?: string | URL | undefined;
  services?: readonly string[];
  dependencies?: ServiceGraphStatus["dependencies"];
  requestStop?: (() => void) | undefined;
  requestRestart?: ((service?: string) => void) | undefined;
};

export type ControlPlane = {
  port: number;
  getServiceStatus: (name: string) => ServiceStatusRecord | undefined;
  getServiceInfo: (name: string) => ServiceInfo | undefined;
  setServiceInfo: (name: string, info: ServiceInfoUpdate) => void;
  clearServiceInfo: (name: string, state?: ServiceState) => void;
  trackProcess: <T extends Process>(
    name: string,
    command: string,
    options: ExecOptions,
    process: Operation<T>,
    failOnExit: boolean,
  ) => Operation<T>;
};

function* nextEvent<T extends unknown[]>(subscription: Subscription<T, never>): Operation<T> {
  const next = yield* subscription.next();
  if (next.done) throw new Error("event stream closed unexpectedly");
  return next.value;
}

function* listen(server: Server, port: number | undefined): Operation<void> {
  const listening = yield* on<[]>(server, "listening");
  const errors = yield* on<[Error]>(server, "error");
  server.listen(port ?? 0, "127.0.0.1");

  yield* race([
    nextEvent(listening),
    call(function* () {
      const [error] = yield* nextEvent(errors);
      throw error;
    }),
  ]);
}

function* close(server: Server): Operation<void> {
  yield* action<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
    return () => {};
  }, "close control plane");
}

type ControlPlaneServerOptions = {
  data: Record<string, unknown>;
  port: number | undefined;
  dashboard: RequestHandler | undefined;
  dependencies: ServiceGraphStatus["dependencies"];
  services: Map<string, ServiceStatusRecord>;
  requestStop?: (() => void) | undefined;
  requestRestart?: ((service?: string) => void) | undefined;
};

type TrackedProcess = {
  failOnExit: boolean;
  release(): void;
};

const READINESS_REQUEST_TIMEOUT = 30_000;
const controlPlaneRoutes = new Set([
  "data",
  "events",
  "health",
  "ready",
  "restart",
  "status",
  "stop",
]);

function useControlPlaneServer(
  options: ControlPlaneServerOptions,
): Operation<{ port: number; notifyServiceChange: () => void }> {
  return resource(function* (provide) {
    const scope = yield* useScope();
    let port = 0;
    const readinessWaiters = new Map<
      ServerResponse,
      { done: WithResolvers<void>; onClose: () => void }
    >();
    const webSockets = new WebSocketServer({ noServer: true });

    function currentStatus() {
      return {
        cwd: process.cwd(),
        dependencies: options.dependencies,
        services: Object.fromEntries(
          Array.from(options.services, ([name, status]) => [name, status.snapshot()]),
        ),
      };
    }

    function sendSnapshot(socket: WebSocket) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({ type: "snapshot", data: options.data, status: currentStatus() }),
        );
      }
    }

    function respondToReadyWaiter(
      res: ServerResponse,
      statusCode: number,
      body: Record<string, unknown>,
    ) {
      const waiter = readinessWaiters.get(res);
      if (!waiter) return;
      readinessWaiters.delete(res);
      res.off("close", waiter.onClose);
      waiter.done.resolve();
      if (res.destroyed) return;
      const response = JSON.stringify(body);
      res.writeHead(statusCode, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(response)),
      });
      res.end(response);
    }

    function currentReadiness(): { statusCode: number; body: Record<string, unknown> } | undefined {
      const failed = Array.from(options.services.entries()).find(
        ([, status]) => status.state === "failed" || status.state === "stopping",
      );
      if (failed) {
        return {
          statusCode: 503,
          body: { ready: false, service: failed[0], state: failed[1].state },
        };
      }
      if (Array.from(options.services.values()).every((status) => status.state === "ready")) {
        return { statusCode: 200, body: { ready: true, port } };
      }
      return undefined;
    }

    function notifyServiceChange() {
      for (const socket of webSockets.clients) sendSnapshot(socket);
      const readiness = currentReadiness();
      if (!readiness) return;
      for (const res of readinessWaiters.keys()) {
        respondToReadyWaiter(res, readiness.statusCode, readiness.body);
      }
    }

    function waitForReadiness(res: ServerResponse) {
      const readiness = currentReadiness();
      if (readiness) {
        const body = JSON.stringify(readiness.body);
        res.writeHead(readiness.statusCode, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        });
        res.end(body);
        return;
      }

      const onClose = () => {
        const waiter = readinessWaiters.get(res);
        if (waiter) waiter.done.resolve();
        readinessWaiters.delete(res);
      };
      const waiter = { done: withResolvers<void>(), onClose };
      readinessWaiters.set(res, waiter);
      res.once("close", onClose);

      const task = scope.run(function* () {
        const timedOut = yield* race([
          call(function* () {
            yield* sleep(READINESS_REQUEST_TIMEOUT);
            return true;
          }),
          call(function* () {
            yield* waiter.done.operation;
            return false;
          }),
        ]);
        if (timedOut) {
          respondToReadyWaiter(res, 504, { ready: false, reason: "readiness timed out" });
        }
      });
      void task.catch((error) => console.error("control plane readiness wait failed:", error));
    }

    const app = express().disable("x-powered-by");
    app.use((req, res, next) => {
      try {
        const url = new URL(req.url ?? "", `http://127.0.0.1`);
        const pathname = url.pathname;

        if (
          req.method === "GET" &&
          (pathname === "/data" || (pathname === "/" && !options.dashboard))
        ) {
          const body = JSON.stringify(options.data);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }

        if (req.method === "GET" && pathname.startsWith("/data/")) {
          const key = decodeURIComponent(pathname.replace(/^\/data\//, ""));
          if (!key) {
            res.writeHead(400);
            res.end();
            return;
          }

          const value = options.data[key];
          if (value === undefined) {
            res.writeHead(404, { "content-type": "text/plain" });
            res.end("not found");
            return;
          }

          const body = JSON.stringify(value);
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }

        if (req.method === "GET" && pathname === "/health") {
          const body = JSON.stringify({ ok: true, port });
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }

        if (req.method === "GET" && pathname === "/ready") {
          waitForReadiness(res);
          return;
        }

        if (req.method === "GET" && pathname === "/status") {
          const body = JSON.stringify(currentStatus());
          res.writeHead(200, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }

        if (req.method === "POST" && pathname === "/stop") {
          if (!options.requestStop) {
            res.writeHead(501, { "content-type": "text/plain" });
            res.end("stop not configured");
            return;
          }

          const body = JSON.stringify({ ok: true, stopping: true });
          res.writeHead(202, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          queueMicrotask(() => options.requestStop?.());
          return;
        }

        if (req.method === "POST" && pathname === "/restart") {
          if (!options.requestRestart) {
            res.writeHead(501, { "content-type": "text/plain" });
            res.end("restart not configured");
            return;
          }

          const service = url.searchParams.get("service") ?? undefined;
          try {
            options.requestRestart(service);
          } catch (error) {
            res.writeHead(400, { "content-type": "text/plain" });
            res.end(String(error));
            return;
          }

          const body = JSON.stringify({ ok: true, restarting: true, service });
          res.writeHead(202, {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          });
          res.end(body);
          return;
        }
      } catch (error) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end(String(error));
        return;
      }
      next();
    });
    if (options.dashboard) app.use(options.dashboard);
    app.use((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });

    const server = createServer(app);
    server.on("upgrade", (request, socket, head) => {
      let pathname: string;
      try {
        pathname = new URL(request.url ?? "", "http://127.0.0.1").pathname;
      } catch {
        socket.destroy();
        return;
      }

      if (pathname !== "/events") {
        socket.destroy();
        return;
      }

      const origin = request.headers.origin;
      if (origin) {
        try {
          const originHost = new URL(origin).hostname;
          const requestHost = request.headers.host
            ? new URL(`http://${request.headers.host}`).hostname
            : undefined;
          const isLoopback = (host: string | undefined) =>
            host === "localhost" || host === "127.0.0.1" || host === "[::1]";
          if (originHost !== requestHost && !(isLoopback(originHost) && isLoopback(requestHost))) {
            socket.destroy();
            return;
          }
        } catch {
          socket.destroy();
          return;
        }
      }

      webSockets.handleUpgrade(request, socket, head, (client) => {
        webSockets.emit("connection", client, request);
        sendSnapshot(client);
      });
    });

    webSockets.on("connection", (socket) => {
      socket.on("message", (message) => {
        try {
          if ((JSON.parse(message.toString()) as { type?: string }).type === "refresh") {
            sendSnapshot(socket);
          }
        } catch {
          // Ignore malformed diagnostic messages.
        }
      });
    });

    yield* listen(server, options.port);
    yield* ensure(function* () {
      for (const socket of webSockets.clients) socket.terminate();
      webSockets.close();
      for (const res of readinessWaiters.keys()) {
        respondToReadyWaiter(res, 503, { ready: false, reason: "control plane is stopping" });
      }
      if (server.listening) yield* close(server);
      yield* logger.debug(`control plane stopped on port ${port}`);
    });

    const address = server.address();
    port = typeof address === "object" && address !== null && "port" in address ? address.port : 0;
    yield* logger.debug(`control plane started on port ${port}`);
    yield* useAttributes({ name: "controlPlane", port });
    yield* provide({ port, notifyServiceChange });
  });
}

/**
 * Start the local HTTP control plane and its process registry.
 *
 * This is intended for local testing and to supply a small amount of
 * configuration or initialization data to child simulations via the
 * "simulacrum" gateway. The operation yields its control-plane API once listening.
 *
 * @param options - Arbitrary JSON-serializable data to serve at `/data`, plus control settings
 * @returns an operation that provides the control-plane API
 */
export function useControlPlane(options: ControlPlaneOptions = {}): Operation<ControlPlane> {
  return resource(function* (provide) {
    const data = options.data ?? {};
    const dashboard =
      options.dashboard === undefined
        ? undefined
        : yield* until(createDashboard(options.dashboard, controlPlaneRoutes));
    const reaper: ProcessReaperClient = yield* useProcessReaper();
    const launcher = yield* GraphLauncher.get();
    const services = new Map<string, ServiceStatusRecord>(
      (options.services ?? []).map((name) => [name, new ServiceStatusRecord()]),
    );
    const trackedProcesses = new Map<number, TrackedProcess>();
    services.set(
      "simulacrum",
      new ServiceStatusRecord({
        pid: process.pid,
        command: {
          executable: process.execPath,
          arguments: [...process.execArgv, ...process.argv.slice(1)],
        },
        launcher,
      }),
    );
    yield* useAttributes({ name: "controlPlane", keys: Object.keys(data).join(", ") });
    // start up the http metadata and data service
    const { port, notifyServiceChange } = yield* useControlPlaneServer({
      data,
      port: options.port,
      dashboard,
      dependencies: options.dependencies ?? {},
      services,
      requestStop: options.requestStop,
      requestRestart: options.requestRestart,
    });

    function setServiceInfo(name: string, info: ServiceInfoUpdate) {
      const current = services.get(name) ?? new ServiceStatusRecord();
      current.update(info);
      services.set(name, current);
      notifyServiceChange();
    }

    function clearServiceInfo(name: string, state?: ServiceState) {
      const previous = services.get(name) ?? new ServiceStatusRecord();
      previous.clear(state);
      services.set(name, previous);
      notifyServiceChange();
    }

    // daemon calls exec and we track both, so we need to ensure we only track each PID once.
    // If we encounter a PID that is already being tracked, we only "upgrade" it and do not
    // register it again. Ideally we only get daemon, but this protects against someone using
    // exec directly and handling the status messages on a confusing manner.
    function watchProcess(pid: number, failOnExit: boolean) {
      const existing = trackedProcesses.get(pid);
      if (existing) {
        existing.failOnExit ||= failOnExit;
        return undefined;
      }

      let active = true;
      const tracking: TrackedProcess = {
        failOnExit,
        release() {
          if (!active) return;
          active = false;
          if (trackedProcesses.get(pid) !== tracking) return;
          trackedProcesses.delete(pid);
          reaper.remove(pid);
        },
      };
      trackedProcesses.set(pid, tracking);
      reaper.add(pid);
      return tracking;
    }

    function* trackProcess<T extends Process>(
      name: string,
      command: string,
      options: ExecOptions,
      operation: Operation<T>,
      failOnExit: boolean,
    ): Operation<T> {
      let release: ((state?: ServiceState, exit?: ExitStatus) => void) | undefined;

      // This outer ensure runs after the wrapped process resource cleans up.
      yield* ensure(() => {
        const current = services.get(name);
        release?.(failOnExit && current?.state !== "stopping" ? "failed" : undefined);
      });

      const process = yield* operation;
      const tracking = watchProcess(process.pid, failOnExit);
      if (!tracking) return process;
      setServiceInfo(name, {
        pid: process.pid,
        command: {
          executable: command,
          arguments: options.arguments ?? [],
          ...(options.shell === undefined ? {} : { shell: options.shell }),
        },
      });
      let active = true;
      release = (state?: ServiceState, exit?: ExitStatus) => {
        if (!active) return;
        active = false;
        tracking.release();
        const current = services.get(name);
        const requestedSignal = current?.snapshot().requestedSignal;
        if (current?.pid === process.pid) {
          clearServiceInfo(name, state);
        } else if (state !== undefined) {
          setServiceInfo(name, { state });
        }
        if (exit) {
          setServiceInfo(name, {
            lastExit: {
              ...(requestedSignal ? { requestedSignal } : {}),
              ...(exit.code == null ? {} : { code: exit.code }),
              ...(exit.signal == null ? {} : { signal: exit.signal }),
            },
            requestedSignal: undefined,
          });
        }
      };
      yield* spawn(function* () {
        const exit = yield* process.join();
        const current = services.get(name);
        const failed = tracking.failOnExit && current?.state !== "stopping";
        release(failed ? "failed" : undefined, exit);
      });

      return process;
    }

    setServiceInfo("simulacrum", { port, state: "ready" });

    yield* provide({
      port,
      getServiceStatus: (name) => services.get(name),
      getServiceInfo: (name) => services.get(name)?.snapshot(),
      setServiceInfo,
      clearServiceInfo,
      trackProcess,
    });
  });
}
