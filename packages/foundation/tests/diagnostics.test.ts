import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createFoundationSimulationServer } from "../src/index.ts";

describe("foundation diagnostics", () => {
  let server: { port: number | undefined; ensureClose: () => Promise<void> };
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

  it("exposes full state, routes, and request logs as JSON", async () => {
    await fetch(`${origin}/hello`);
    const response = await fetch(`${origin}/_simulation/state`);
    const diagnostics = (await response.json()) as {
      state: Record<string, unknown>;
      routes: Array<{ url: string }>;
      logs: Array<{ message: string }>;
    };

    expect(response.status).toBe(200);
    expect(diagnostics.routes.some((route) => route.url === "/hello")).toBe(true);
    expect(diagnostics.logs.some((log) => log.message === "GET /hello")).toBe(true);
    expect(diagnostics.state).toHaveProperty("simulationRoutes");
    expect(diagnostics.state).toHaveProperty("simulationLogs");
  });

  it("retains only the most recent 500 request logs", async () => {
    for (let index = 0; index < 510; index += 1) {
      await fetch(`${origin}/missing?request=${index}`);
    }

    const response = await fetch(`${origin}/_simulation/state`);
    const diagnostics = (await response.json()) as {
      logs: Array<{ message: string; meta?: { query?: Record<string, unknown> } }>;
      state: { simulationLogs: Record<string, unknown> };
    };

    expect(diagnostics.logs.length).toBeLessThanOrEqual(500);
    expect(Object.keys(diagnostics.state.simulationLogs).length).toBeLessThanOrEqual(500);
    expect(diagnostics.logs.at(-1)?.message).toBe("GET /_simulation/state");
  });

  it("pushes live request logs and state over the diagnostics WebSocket", async () => {
    const socket = new WebSocket(`${origin.replace(/^http/, "ws")}/_simulation/events`);
    try {
      const initialMessage = new Promise<{ type: string }>((resolve) => {
        socket.once("message", (data) => resolve(JSON.parse(data.toString()) as { type: string }));
      });
      await new Promise<void>((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });

      const initial = await initialMessage;
      expect(initial.type).toBe("snapshot");

      const pushed = new Promise<{ logs: Array<{ message: string }> }>((resolve, reject) => {
        const onMessage = (data: Buffer) => {
          const snapshot = JSON.parse(data.toString()) as {
            logs: Array<{ message: string }>;
          };
          if (snapshot.logs.some((log) => log.message === "GET /pushed")) {
            socket.off("message", onMessage);
            resolve(snapshot);
          }
        };
        socket.on("message", onMessage);
        socket.once("close", (code, reason) =>
          reject(new Error(`diagnostics socket closed (${code}): ${reason.toString()}`)),
        );
      });
      await fetch(`${origin}/pushed`);
      const snapshot = await pushed;
      expect(snapshot.logs.some((log) => log.message === "GET /pushed")).toBe(true);
    } finally {
      socket.close();
    }
  });
});
