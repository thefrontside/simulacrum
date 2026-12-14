import { it } from "node:test";
import assert from "node:assert";
import { createServer } from "node:net";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resource, run, spawn, suspend, until } from "effection";
import { daemon, exec } from "@effectionx/process";
import { WebSocket } from "ws";
import { useServiceGraph } from "../src/service-graph.ts";
import { useSimulation } from "../src/simulation.ts";
import { useService } from "../src/service.ts";
import { waitFor, waitForOperation } from "./utils.ts";

async function getAvailablePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port =
        typeof address === "object" && address !== null && "port" in address ? address.port : 0;
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });
}

it("starts data service and serves configured data", async () => {
  await run(function* () {
    const runGraph = yield* useServiceGraph(
      {},
      {
        globalData: { a: 1, nested: { b: 2 } },
      },
    )();

    // wait deterministically for the simulacrum port to be registered
    yield* waitFor(() => typeof runGraph.status?.get("simulacrum")?.port === "number", 2000);
    const port = runGraph.status!.get("simulacrum")!.port!;

    assert.ok(typeof port === "number", "data service port should be registered on serviceStatus");

    const res = yield* until(fetch(`http://127.0.0.1:${port}/data`));
    const json = yield* until(res.json());
    assert.deepStrictEqual(json, { a: 1, nested: { b: 2 } });
  });
});

it("serves a dashboard and its assets without replacing the data endpoints", async () => {
  const dashboard = new URL("../example/dashboard/", import.meta.url);
  const expected = readFileSync(new URL("index.html", dashboard));
  const expectedScript = readFileSync(new URL("assets/status.js", dashboard), "utf8");
  const globalData = { mode: "test" };
  const allocatedPort = await getAvailablePort();

  await run(function* () {
    const runner = useServiceGraph({}, { globalData });
    const defaultGraph = yield* runner();
    const defaultPort = defaultGraph.status.get("simulacrum")?.port;
    const defaultPage = yield* until(fetch(`http://127.0.0.1:${defaultPort}/`));
    assert.deepStrictEqual(yield* until(defaultPage.json()), globalData);

    const customGraph = yield* useServiceGraph(
      {},
      { globalData, controlPort: 1, allocatePorts: () => ({ simulacrum: [allocatedPort] }) },
    )(undefined, { dashboard });
    const customPort = customGraph.status.get("simulacrum")?.port;
    assert.strictEqual(customPort, allocatedPort);
    const origin = `http://127.0.0.1:${customPort}`;
    const customPage = yield* until(fetch(`${origin}/`));
    assert.strictEqual(customPage.status, 200);
    assert.strictEqual(customPage.headers.get("content-type"), "text/html; charset=utf-8");
    assert.deepStrictEqual(Buffer.from(yield* until(customPage.arrayBuffer())), expected);

    const navigation = { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } };
    const deepLink = yield* until(fetch(`${origin}/some/nested/view?filter=ready`, navigation));
    assert.strictEqual(deepLink.status, 200);
    assert.strictEqual(deepLink.headers.get("content-type"), "text/html; charset=utf-8");
    assert.deepStrictEqual(Buffer.from(yield* until(deepLink.arrayBuffer())), expected);
    const samePathFromApiClient = yield* until(fetch(`${origin}/some/nested/view`));
    assert.strictEqual(samePathFromApiClient.status, 404);

    const head = yield* until(fetch(`${origin}/`, { method: "HEAD" }));
    assert.strictEqual(head.headers.get("content-length"), String(expected.length));
    assert.strictEqual(yield* until(head.text()), "");

    const script = yield* until(fetch(`${origin}/assets/status.js`));
    assert.strictEqual(script.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.strictEqual(yield* until(script.text()), expectedScript);
    const missingScript = yield* until(fetch(`${origin}/assets/unknown.js`, navigation));
    assert.strictEqual(missingScript.status, 404);
    const missingData = yield* until(fetch(`${origin}/data/unknown`, navigation));
    assert.strictEqual(missingData.status, 404);
    const eventsWithoutUpgrade = yield* until(fetch(`${origin}/events`, navigation));
    assert.strictEqual(eventsWithoutUpgrade.status, 404);

    const data = yield* until(fetch(`${origin}/data`));
    assert.deepStrictEqual(yield* until(data.json()), globalData);
    const status = yield* until(fetch(`${origin}/status`));
    assert.strictEqual(status.status, 200);
    const sibling = yield* until(fetch(`${origin}/simulation-graph.ts`));
    assert.strictEqual(sibling.status, 404);
  });
});

it("keeps control-plane routes ahead of static files", async (t) => {
  const fixture = mkdtempDisposableSync(join(tmpdir(), "simulacrum-dashboard-"));
  t.after(() => fixture.remove());
  const dashboard = join(fixture.path, "dashboard");
  mkdirSync(dashboard);
  writeFileSync(join(dashboard, "index.html"), "<h1>Dashboard</h1>");
  writeFileSync(join(dashboard, "status"), "static status");
  await run(function* () {
    const graph = yield* useServiceGraph({}, { dashboard })();
    const origin = `http://127.0.0.1:${graph.status.get("simulacrum")?.port}`;
    const status = yield* until(fetch(`${origin}/status`));
    assert.strictEqual(status.headers.get("content-type"), "application/json");
  });
});

it("streams control-plane snapshots to a cross-origin events WebSocket client", async () => {
  await run(function* () {
    const graph = yield* useServiceGraph(
      {
        root: {
          operation: resource<void>(function* (provide) {
            yield* provide(undefined);
            yield* suspend();
          }),
        },
        probe: {
          dependsOn: { startup: ["root"], waitFor: ["root"], restart: ["root"] },
          operation: resource<void>(function* (provide) {
            yield* provide(undefined);
            yield* suspend();
          }),
        },
      },
      { globalData: { mode: "test" } },
    )();
    const port = graph.status.get("simulacrum")?.port;
    assert.strictEqual(typeof port, "number");

    const socket = new WebSocket(`ws://127.0.0.1:${port}/events`, {
      origin: "https://example.com",
    });
    try {
      const initialMessage = new Promise<unknown>((resolve, reject) => {
        socket.once("message", (message) => resolve(JSON.parse(message.toString())));
        socket.once("error", reject);
      });
      const snapshot = (yield* until(initialMessage)) as {
        type: string;
        data: Record<string, unknown>;
        status: {
          services: Record<string, { state: string }>;
          dependencies: Record<string, unknown>;
        };
      };

      assert.strictEqual(snapshot.type, "snapshot");
      assert.deepStrictEqual(snapshot.data, { mode: "test" });
      assert.strictEqual(snapshot.status.services.simulacrum?.state, "ready");
      assert.strictEqual(snapshot.status.services.probe?.state, "ready");
      assert.deepStrictEqual(snapshot.status.dependencies.probe, {
        startup: ["root"],
        waitFor: ["root"],
        restart: ["root"],
      });

      const pushedUpdate = new Promise<{ status: { services: Record<string, { state: string }> } }>(
        (resolve) => {
          socket.on("message", (message) => {
            const update = JSON.parse(message.toString()) as {
              status: { services: Record<string, { state: string }> };
            };
            if (update.status.services.probe?.state !== "ready") resolve(update);
          });
        },
      );
      graph.status.get("probe")?.running.resolve();
      const update = yield* until(pushedUpdate);
      assert.notStrictEqual(update.status.services.probe?.state, "ready");

      const refreshMessage = new Promise<unknown>((resolve) => {
        socket.once("message", (message) => resolve(JSON.parse(message.toString())));
      });
      socket.send(JSON.stringify({ type: "refresh" }));
      assert.strictEqual(((yield* until(refreshMessage)) as { type: string }).type, "snapshot");
    } finally {
      socket.close();
    }
  });
});

it("fails readiness when a daemon exits during service startup", async () => {
  const controlPort = await getAvailablePort();

  await run(function* () {
    yield* spawn(function* () {
      yield* useServiceGraph(
        {
          worker: {
            operation: resource<void>(function* (provide) {
              const child = yield* daemon(process.execPath, {
                arguments: ["-e", "process.exit(1)"],
              });
              yield* child.join();
              yield* waitForOperation(function* () {
                const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
                const status = (yield* until(response.json())) as {
                  services: Record<string, { state?: string; pid?: number }>;
                };
                return (
                  status.services.worker?.state === "failed" &&
                  status.services.worker.pid === undefined
                );
              });
              yield* provide();
              yield* suspend();
            }),
          },
        },
        { controlPort },
      )();
      yield* suspend();
    });

    yield* waitForOperation(function* () {
      const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
      const status = (yield* until(response.json())) as {
        services: Record<string, { state?: string; pid?: number }>;
      };
      return status.services.worker?.state === "failed" && status.services.worker.pid === undefined;
    });

    const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/ready`));
    assert.strictEqual(response.status, 503);
    assert.deepStrictEqual(yield* until(response.json()), {
      ready: false,
      service: "worker",
      state: "failed",
    });
  });
});

it("allows finite exec helpers to exit during service startup", async () => {
  const controlPort = await getAvailablePort();

  await run(function* () {
    const graph = yield* useServiceGraph(
      {
        worker: {
          operation: resource<void>(function* (provide) {
            const child = yield* exec(process.execPath, {
              arguments: ["-e", "process.exit(0)"],
            });
            yield* child.join();
            yield* waitForOperation(function* () {
              const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
              const status = (yield* until(response.json())) as {
                services: Record<string, { state?: string; pid?: number }>;
              };
              return (
                status.services.worker?.state === "starting" &&
                status.services.worker.pid === undefined
              );
            });
            yield* provide();
            yield* suspend();
          }),
        },
      },
      { controlPort },
    )();

    assert.strictEqual(graph.status.get("worker")?.state, "ready");
    const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/ready`));
    assert.strictEqual(response.status, 200);
  });
});

it("serves individual keys and appropriate status codes", async () => {
  await run(function* () {
    const runGraph = yield* useServiceGraph(
      {},
      {
        globalData: { a: 1, nested: { b: 2 } },
      },
    )();

    yield* waitFor(() => typeof runGraph.status?.get("simulacrum")?.port === "number", 2000);
    const port = runGraph.status!.get("simulacrum")!.port!;

    assert.ok(typeof port === "number");

    // existing key
    const aRes = yield* until(fetch(`http://127.0.0.1:${port}/data/a`));
    assert.strictEqual(aRes.status, 200);
    const aJson = yield* until(aRes.json());
    assert.deepStrictEqual(aJson, 1);

    // nested key returns object
    const nestedRes = yield* until(fetch(`http://127.0.0.1:${port}/data/nested`));
    assert.strictEqual(nestedRes.status, 200);
    const nestedJson = yield* until(nestedRes.json());
    assert.deepStrictEqual(nestedJson, { b: 2 });

    // missing key returns 404
    const missRes = yield* until(fetch(`http://127.0.0.1:${port}/data/does-not-exist`));
    assert.strictEqual(missRes.status, 404);

    // empty key returns 400
    const emptyRes = yield* until(fetch(`http://127.0.0.1:${port}/data/`));
    assert.strictEqual(emptyRes.status, 400);
  });
});

it("binds the control service to a requested static port and exposes health/status", async () => {
  const controlPort = await getAvailablePort();

  await run(function* () {
    const runGraph = yield* useServiceGraph(
      {
        api: {
          operation: useSimulation("api", "./test/fixtures/init-data-sim.ts"),
        },
        notSelected: {
          operation: useSimulation("not-selected", "./test/fixtures/init-data-sim.ts"),
        },
      },
      {
        globalData: { featureFlag: true },
        controlPort,
      },
    )(["api"]);

    yield* waitFor(() => typeof runGraph.status?.get("api")?.port === "number", 3000);

    const healthRes = yield* until(fetch(`http://127.0.0.1:${controlPort}/health`));
    assert.strictEqual(healthRes.status, 200);
    assert.deepStrictEqual(yield* until(healthRes.json()), { ok: true, port: controlPort });

    const statusRes = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
    assert.strictEqual(statusRes.status, 200);
    const statusJson = (yield* until(statusRes.json())) as {
      services: Record<
        string,
        {
          state: string;
          port?: number;
          pid?: number;
          command?: { executable: string; arguments: string[] };
          lastExit?: { requestedSignal?: string; code?: number; signal?: string };
        }
      >;
    };

    assert.strictEqual(statusJson.services.simulacrum?.port, controlPort);
    assert.strictEqual(statusJson.services.simulacrum?.state, "ready");
    assert.strictEqual(statusJson.services.simulacrum?.pid, process.pid);
    assert.strictEqual(statusJson.services.simulacrum?.command?.executable, process.execPath);
    assert.strictEqual(statusJson.services.api?.port, runGraph.status.get("api")?.port);
    assert.strictEqual(statusJson.services.api?.state, "ready");
    assert.strictEqual(statusJson.services.api?.command?.executable, "node");
    assert.ok(statusJson.services.api?.command?.arguments[0]?.includes("run-simulation-child"));
    assert.strictEqual("notSelected" in statusJson.services, false);

    const dataRes = yield* until(fetch(`http://127.0.0.1:${controlPort}/data/featureFlag`));
    assert.strictEqual(dataRes.status, 200);
    assert.deepStrictEqual(yield* until(dataRes.json()), true);

    const apiPid = statusJson.services.api?.pid;
    assert.strictEqual(typeof apiPid, "number");
    process.kill(apiPid!, "SIGTERM");
    yield* waitForOperation(function* () {
      const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
      const status = (yield* until(response.json())) as typeof statusJson;
      const lastExit = status.services.api?.lastExit;
      return (
        status.services.api?.state === "failed" &&
        status.services.api?.pid === undefined &&
        status.services.api?.port === undefined &&
        (typeof lastExit?.code === "number" || typeof lastExit?.signal === "string")
      );
    });
  });
});

it("tracks useService processes under their graph service name", async () => {
  const controlPort = await getAvailablePort();

  await run(function* () {
    yield* useServiceGraph(
      {
        worker: {
          operation: useService("display-name", "node ./test/services/service-main.ts"),
        },
      },
      { controlPort },
    )();

    const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
    const status = (yield* until(response.json())) as {
      services: Record<
        string,
        { state: string; pid?: number; command?: { executable: string; arguments: string[] } }
      >;
    };
    assert.strictEqual(typeof status.services.worker?.pid, "number");
    assert.strictEqual(status.services.worker?.state, "ready");
    assert.deepStrictEqual(status.services.worker?.command, {
      executable: "node ./test/services/service-main.ts",
      arguments: [],
      shell: true,
    });
    assert.strictEqual("display-name" in status.services, false);
  });
});

it("fails a service when a non-current tracked daemon exits", async () => {
  const controlPort = await getAvailablePort();
  let firstDaemonPid: number | undefined;
  let exitFirstDaemon: (() => void) | undefined;
  let currentDaemonPid: number | undefined;

  await run(function* () {
    yield* useServiceGraph(
      {
        worker: {
          operation: resource<void>(function* (provide) {
            const exitOnInput =
              'process.stdin.once("data", () => process.exit(0)); setInterval(() => {}, 1000)';
            const firstDaemon = yield* daemon(process.execPath, {
              arguments: ["-e", exitOnInput, "first-daemon"],
            });
            firstDaemonPid = firstDaemon.pid;
            exitFirstDaemon = () => firstDaemon.stdin.send("exit");
            const currentDaemon = yield* daemon(process.execPath, {
              arguments: ["-e", exitOnInput, "current-daemon"],
            });
            currentDaemonPid = currentDaemon.pid;
            yield* provide();
            yield* suspend();
          }),
        },
      },
      { controlPort },
    )();

    assert.ok(typeof firstDaemonPid === "number");
    assert.ok(exitFirstDaemon);
    assert.ok(typeof currentDaemonPid === "number");
    assert.notStrictEqual(firstDaemonPid, currentDaemonPid);

    const readyResponse = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
    const readyStatus = (yield* until(readyResponse.json())) as {
      services: Record<string, { pid?: number; command?: { arguments: string[] } }>;
    };
    assert.strictEqual(readyStatus.services.worker?.pid, currentDaemonPid);
    assert.ok(readyStatus.services.worker?.command?.arguments.includes("current-daemon"));

    exitFirstDaemon();
    yield* waitForOperation(function* () {
      const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
      const status = (yield* until(response.json())) as {
        services: Record<
          string,
          {
            state?: string;
            pid?: number;
            command?: { arguments: string[] };
            lastExit?: { code?: number; signal?: string };
          }
        >;
      };
      return (
        status.services.worker?.state === "failed" &&
        status.services.worker.pid === currentDaemonPid &&
        status.services.worker.command?.arguments.includes("current-daemon") === true &&
        status.services.worker.lastExit?.code === 0
      );
    });
  });
});

it("observes a process exit while its service scope remains alive", async () => {
  const controlPort = await getAvailablePort();
  let operationAlive = false;
  let exitChild: (() => void) | undefined;

  await run(function* () {
    yield* useServiceGraph(
      {
        worker: {
          operation: resource<void>(function* (provide) {
            const child = yield* daemon(process.execPath, {
              arguments: [
                "-e",
                "process.stdin.once('data', () => process.exit(0)); setInterval(() => {}, 1000)",
              ],
            });
            exitChild = () => child.stdin.send("exit");
            operationAlive = true;
            try {
              yield* provide();
            } finally {
              operationAlive = false;
            }
          }),
        },
      },
      { controlPort },
    )();

    assert.strictEqual(operationAlive, true);
    assert.ok(exitChild);
    exitChild();

    yield* waitForOperation(function* () {
      const response = yield* until(fetch(`http://127.0.0.1:${controlPort}/status`));
      const status = (yield* until(response.json())) as {
        services: Record<string, { state?: string; pid?: number }>;
      };
      return status.services.worker?.state === "failed" && status.services.worker.pid === undefined;
    });

    assert.strictEqual(operationAlive, true);
  });

  assert.strictEqual(operationAlive, false);
});
