import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ActionContext } from "starfx";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  createFoundationSimulationServer,
  type FoundationSimulatorListening,
} from "../src/index.ts";
import type { SimulationLog, SimulationRoute } from "../src/store/schema.ts";

type DiagnosticsSnapshot = {
  type: "snapshot";
  state: {
    simulationLogs: Record<string, SimulationLog>;
    simulationRoutes: Record<string, SimulationRoute>;
  };
};

async function readWebSocketMessage(url: string) {
  const socket = new WebSocket(url);
  try {
    const [data] = await once(socket, "message");
    return data.toString();
  } finally {
    if (socket.readyState !== WebSocket.CLOSED) {
      const closed = once(socket, "close");
      socket.close();
      await closed;
    }
  }
}

describe("foundation diagnostics", () => {
  let server: FoundationSimulatorListening<unknown>;
  let origin: string;

  beforeAll(async () => {
    const simulator = createFoundationSimulationServer({
      port: 0,
      extendRouter(router) {
        router.get("/hello", (_req, res) => res.json({ hello: "world" }));
        router.get("/pushed", (_req, res) => res.json({ pushed: true }));
        router.get("/simulation", (_req, res) => res.json({ applicationRoute: true }));
      },
    });
    server = await simulator().listen(0);
    origin = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.ensureClose();
  });

  it("serves the status page at / and handles its form under /_simulation", async () => {
    const application = await fetch(`${origin}/simulation`);
    expect(await application.json()).toEqual({ applicationRoute: true });
    const helper = await fetch(`${origin}/`);
    expect(helper.status).toBe(200);
    expect(helper.headers.get("content-type")).toContain("text/html");
    expect(await helper.text()).toContain('action="/_simulation"');

    const response = await fetch(`${origin}/_simulation`, {
      method: "POST",
      body: new URLSearchParams(),
      redirect: "manual",
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/_simulation");
  });

  it("exposes routes and request logs once, inside the full state snapshot", async () => {
    const response = await fetch(`${origin}/_simulation/state`);
    const diagnostics = (await response.json()) as DiagnosticsSnapshot;

    expect(response.status).toBe(200);
    expect(Object.keys(diagnostics).sort()).toEqual(["state", "type"]);
    expect(diagnostics.type).toBe("snapshot");
    expect(diagnostics.state.simulationRoutes["get:/hello"]?.url).toBe("/hello");
    expect(Object.values(diagnostics.state.simulationLogs).at(-1)?.message).toBe(
      "GET /_simulation/state",
    );
  });

  it("does not retain raw upload bytes in request diagnostics", async ({ onTestFinished }) => {
    const simulator = await createFoundationSimulationServer({
      port: 0,
      extendRouter(router) {
        router.post("/upload", (req, res) => {
          res.json({ length: Buffer.isBuffer(req.body) ? req.body.length : 0 });
        });
      },
    })().listen(0);
    onTestFinished(() => simulator.ensureClose());

    const payload = new Uint8Array(1024);
    const upload = await fetch(`http://127.0.0.1:${simulator.port}/upload`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: payload,
    });
    expect(await upload.json()).toEqual({ length: payload.length });

    const response = await fetch(`http://127.0.0.1:${simulator.port}/_simulation/state`);
    const diagnostics = (await response.json()) as DiagnosticsSnapshot;
    const uploadLog = Object.values(diagnostics.state.simulationLogs).find((log) =>
      log.message.includes("POST /upload"),
    );
    expect(uploadLog).toBeDefined();
    expect(uploadLog?.meta).not.toHaveProperty("body");
  });

  it("links to root routes and preserves empty segments in both discovery views", async ({
    onTestFinished,
  }) => {
    const simulator = await createFoundationSimulationServer({
      extendRouter(router) {
        router.get(["/", "/items//details/"], (_req, res) => res.send("ok"));
      },
    })().listen(0);
    onTestFinished(() => simulator.ensureClose());
    const base = `http://127.0.0.1:${simulator.port}`;
    const dashboard = await (await fetch(`${base}/_simulation`)).text();
    expect(dashboard).toContain('<a href="/_simulation/info">Route inventory (JSON)</a>');
    expect(dashboard).toContain('<a href="/_simulation/state">State snapshot (JSON)</a>');
    const inventory = await (await fetch(`${base}/_simulation/info`)).json();
    for (const path of ["/", "/items//details/"]) {
      const detailUrl = `/_simulation/GET${path}`;
      expect(dashboard).toContain(`href="${detailUrl}"`);
      expect(inventory).toMatchObject({
        routes: expect.arrayContaining([expect.objectContaining({ path, detailUrl })]),
      });
      expect(await (await fetch(base + detailUrl)).json()).toMatchObject({ path });
    }
  });

  it("retains only the most recent 5,000 request logs", async ({ onTestFinished }) => {
    const { port, simulationStore, ensureClose } = await createFoundationSimulationServer({
      port: 0,
    })().listen(0);
    onTestFinished(() => ensureClose());

    const limit = 5_000;
    const oldestTimestamp = Date.now() - limit;
    const history = Object.fromEntries(
      Array.from({ length: limit }, (_, index) => {
        const timestamp = oldestTimestamp + index;
        return [timestamp, { timestamp, level: "info" as const, message: "GET /missing" }];
      }),
    );
    const { schema, store } = simulationStore;
    await store.run(function* () {
      yield* schema.update(schema.simulationLogs.set(history));
    });

    const response = await fetch(`http://127.0.0.1:${port}/_simulation/state`);
    const { state } = (await response.json()) as DiagnosticsSnapshot;

    expect(Object.keys(state.simulationLogs)).toHaveLength(limit);
    expect(state.simulationLogs[oldestTimestamp]).toBeUndefined();
    expect(state.simulationLogs[oldestTimestamp + 1]).toBeDefined();
    expect(Object.values(state.simulationLogs).at(-1)?.message).toBe("GET /_simulation/state");
  });

  it("coalesces request log and route count updates into one live snapshot", async () => {
    const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/_simulation/events`);
    try {
      const [initial] = await once(socket, "message");
      expect(JSON.parse(initial.toString()).type).toBe("snapshot");

      const pushed = once(socket, "message");
      await (await fetch(`${origin}/pushed`)).json();
      const [data] = await pushed;
      const snapshot = JSON.parse(data.toString()) as DiagnosticsSnapshot;
      expect(Object.values(snapshot.state.simulationLogs).at(-1)?.message).toBe("GET /pushed");
      expect(snapshot.state.simulationRoutes["get:/pushed"]?.calls).toBe(1);

      const refreshed = once(socket, "message");
      socket.send(JSON.stringify({ type: "refresh" }));
      const [current] = await refreshed;
      expect(current.toString()).toBe(data.toString());
    } finally {
      socket.close();
    }
  });

  it("accepts diagnostics connections from a different browser origin", async () => {
    const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/_simulation/events`, {
      origin: "https://example.com",
    });
    try {
      const [data] = await once(socket, "message");
      expect(JSON.parse(data.toString()).type).toBe("snapshot");
    } finally {
      socket.close();
    }
  });

  it("reuses one diagnostics subscription and stops the task on disconnect and shutdown", async () => {
    const { port, simulationStore, ensureClose } = await createFoundationSimulationServer({
      port: 0,
    })().listen(0);
    const { schema, store } = simulationStore;
    const scope = store.getScope();
    const subscribe = vi.spyOn(scope.expect(ActionContext), Symbol.iterator);
    const run = vi.spyOn(store, "run");
    const firstStopped = vi.fn();
    const secondStopped = vi.fn();

    const url = `ws://127.0.0.1:${port}/_simulation/events`;
    try {
      const first = new WebSocket(url);
      await once(first, "message");
      expect(run).toHaveBeenCalledTimes(1);
      void Promise.resolve(run.mock.results[0]?.value).then(firstStopped, firstStopped);

      for (const timestamp of [1, 2]) {
        const broadcast = once(first, "message");
        await scope.run(function* () {
          yield* schema.update(
            schema.simulationLogs.add({
              [timestamp]: { timestamp, level: "info", message: `Log ${timestamp}` },
            }),
          );
        });
        await broadcast;
      }
      expect(subscribe).toHaveBeenCalledTimes(1);

      const closed = once(first, "close");
      first.close();
      await closed;
      await vi.waitFor(() =>
        expect(firstStopped).toHaveBeenCalledWith(expect.objectContaining({ message: "halted" })),
      );

      const reconnected = new WebSocket(url);
      await once(reconnected, "message");
      expect(run).toHaveBeenCalledTimes(2);
      void Promise.resolve(run.mock.results[1]?.value).then(secondStopped, secondStopped);
    } finally {
      await ensureClose();
    }
    expect(secondStopped).toHaveBeenCalledWith(expect.objectContaining({ message: "halted" }));
  });

  it("serves diagnostics alongside an application WebSocket handler", async ({
    onTestFinished,
  }) => {
    const application = new WebSocketServer({ noServer: true });
    function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      if (request.url !== "/application-events") return;
      application.handleUpgrade(request, socket, head, (client) =>
        client.send("application event"),
      );
    }
    server.server.on("upgrade", upgrade);
    onTestFinished(() => {
      server.server.off("upgrade", upgrade);
      for (const socket of application.clients) socket.terminate();
      application.close();
    });

    const wsOrigin = origin.replace(/^http/, "ws");
    expect(await readWebSocketMessage(`${wsOrigin}/application-events`)).toBe("application event");
    const snapshot = await readWebSocketMessage(`${wsOrigin}/_simulation/events`);
    expect(JSON.parse(snapshot).type).toBe("snapshot");
  });

  it("keeps the /_simulation namespace local while proxying application WebSocket upgrades", async ({
    onTestFinished,
  }) => {
    const upstream = createServer((req, res) => res.writeHead(200).end(req.url));
    const application = new WebSocketServer({ server: upstream });
    application.on("connection", (socket, request) => socket.send(request.url ?? ""));
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    onTestFinished(async () => {
      for (const socket of application.clients) socket.terminate();
      application.close();
      const closed = once(upstream, "close");
      upstream.close();
      await closed;
    });

    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Expected an upstream TCP port");
    const simulator = await createFoundationSimulationServer({
      port: 0,
      proxyAndSave: `http://127.0.0.1:${address.port}`,
      simulationContextPage: "/control",
      openapi: [
        {
          document: {
            openapi: "3.1.0",
            info: { title: "Local spec", version: "1" },
            paths: { "/items": { get: { responses: { 200: { description: "OK" } } } } },
          },
          handlers: () => ({}),
        },
      ],
    })().listen(0);
    onTestFinished(() => simulator.ensureClose());

    const wsOrigin = `ws://127.0.0.1:${simulator.port}`;
    expect(await readWebSocketMessage(`${wsOrigin}/_simulation-app?mode=dev`)).toBe(
      "/_simulation-app?mode=dev",
    );

    const httpOrigin = `http://127.0.0.1:${simulator.port}`;
    const info = await fetch(`${httpOrigin}/_simulation/info`);
    expect(await info.json()).toMatchObject({
      version: 1,
      dashboard: "/_simulation",
      routes: [{ path: "/items", detailUrl: "/_simulation/GET/items" }],
    });
    const spec = await fetch(`${httpOrigin}/_simulation/specs/openapi-%31`);
    expect(await spec.json()).toMatchObject({ info: { title: "Local spec" } });
    const applicationInfo = await fetch(`${httpOrigin}/control/info`);
    expect(await applicationInfo.text()).toBe("/control/info");
    const applicationRoute = await fetch(`${httpOrigin}/control/routes/GET/unclaimed`);
    expect(await applicationRoute.text()).toBe("/control/routes/GET/unclaimed");
    const response = await fetch(`${httpOrigin}/_simulation/state`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ type: "snapshot", state: {} });

    const form = await fetch(`${httpOrigin}/_simulation`, {
      method: "POST",
      body: new URLSearchParams(),
      redirect: "manual",
    });
    expect(form.status).toBe(302);
    expect(form.headers.get("location")).toBe("/_simulation");
    expect(await (await fetch(`${httpOrigin}/control`)).text()).toContain(
      "Simulation Server Routes",
    );
    const customForm = await fetch(`${httpOrigin}/control`, {
      method: "POST",
      body: new URLSearchParams(),
      redirect: "manual",
    });
    expect(await customForm.text()).toBe("/control");

    const missing = await fetch(`${httpOrigin}/_simulation/missing`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not found" });

    const snapshot = await readWebSocketMessage(`${wsOrigin}/_simulation/events`);
    expect(JSON.parse(snapshot).type).toBe("snapshot");
    await expect(readWebSocketMessage(`${wsOrigin}/_simulation/missing`)).rejects.toThrow();
  });
});
