import { once } from "node:events";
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
    expect(response.headers.get("location")).toBe("/");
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

  it("stops the store diagnostics task on disconnect and on simulator shutdown", async () => {
    const { port, simulationStore, ensureClose } = await createFoundationSimulationServer({
      port: 0,
    })().listen(0);
    const run = vi.spyOn(simulationStore.store, "run");
    const firstStopped = vi.fn();
    const secondStopped = vi.fn();

    const url = `ws://127.0.0.1:${port}/_simulation/events`;
    try {
      const first = new WebSocket(url);
      await once(first, "message");
      expect(run).toHaveBeenCalledTimes(1);
      void Promise.resolve(run.mock.results[0]?.value).then(firstStopped, firstStopped);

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

  it("lets an application WebSocket handler serve its own path", async ({ onTestFinished }) => {
    const application = new WebSocketServer({ server: server.server, path: "/application-events" });
    onTestFinished(() => {
      for (const socket of application.clients) socket.terminate();
      application.close();
    });
    application.on("connection", (socket) => socket.send("application event"));

    const client = new WebSocket(`${origin.replace(/^http/, "ws")}/application-events`);
    try {
      const [data] = await once(client, "message");
      expect(data.toString()).toBe("application event");
    } finally {
      client.close();
    }
  });
});
