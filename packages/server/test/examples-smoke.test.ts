import { describe, it } from "node:test";
import assert from "node:assert";
import { run, until } from "effection";
import { waitFor, waitForOperation } from "./utils.ts";

import { services as basicServices } from "../example/simulation-graph.ts";
import { services as concurrencyServices } from "../example/concurrency-layers.ts";
import { services as processServices } from "../example/process-graph.ts";
import { dashboardSimulation } from "../example/services/dashboard/simulator.ts";

describe("example as service rig", { concurrency: 1 }, () => {
  it("basic example imports and runs", async () => {
    await run(function* () {
      let provided = yield* basicServices();

      // wait until all declared services have registered a port
      yield* waitFor(() => {
        return ["A", "B"].every((name) => typeof provided?.status?.get(name)?.port === "number");
      }, 5000);

      if (!provided.status) {
        throw new Error(`expected service status to be available after services started`);
      }

      const ps: number[] = [];
      for (const name of Object.keys(provided.services)) {
        const port = provided.status.get(name)?.port;
        if (typeof port === "number") ps.push(port);
      }

      assert(ps.length > 0, "expected at least one service port to be registered");
      assert.ok(ps[0], "service A should have a port registered");
      assert.ok(ps[1], "service B should have a port registered");

      // check each tapped port for healthy status while graph is running
      for (const p of ps) {
        yield* waitForOperation(function* () {
          const status = yield* until(fetch("http://localhost:" + p + "/status"));
          return status.ok;
        }, 2000);
      }

      for (const [sender, peer] of [
        ["A", "G"],
        ["D", "L"],
      ]) {
        assert.deepStrictEqual(provided.ports[peer], [0]);
        const peerPort = provided.status.get(peer)?.port;
        assert.ok(peerPort);
        yield* waitForOperation(function* () {
          const response = yield* until(fetch(`http://127.0.0.1:${peerPort}/_simulation/state`));
          const { state } = (yield* until(response.json())) as {
            state: { events: Record<string, { direction: string; peer: string }> };
          };
          return Object.values(state.events).some(
            (event) => event.direction === "in" && event.peer === sender,
          );
        }, 15000);
      }
    });
  });

  it("concurrency example imports and runs", async () => {
    await run(function* () {
      let provided = yield* concurrencyServices();

      // wait until child simulation services have registered a port
      yield* waitFor(() => {
        return ["fast", "slow"].every(
          (name) => typeof provided?.status?.get(name)?.port === "number",
        );
      }, 5000);

      if (!provided.status) {
        throw new Error(`expected service status to be available after services started`);
      }

      const ps: number[] = [];
      for (const name of Object.keys(provided.services)) {
        const port = provided.status.get(name)?.port;
        if (typeof port === "number") ps.push(port);
      }

      assert(ps.length > 0, "expected at least one service port to be registered");
      assert.ok(ps[0], "service fast should have a port registered");
      assert.ok(ps[1], "service slow should have a port registered");

      // check each tapped port for healthy status while graph is running
      for (const p of ps) {
        yield* waitForOperation(function* () {
          const status = yield* until(fetch("http://localhost:" + p + "/status"));
          return status.ok;
        }, 2000);
      }
    });
  });

  it("retains the latest 200 dashboard events recorded in the same millisecond", async (t) => {
    const simulator = await dashboardSimulation("receiver")().listen(0);
    t.after(() => simulator.ensureClose());
    const origin = `http://127.0.0.1:${simulator.port}`;
    const timestamp = Date.now();
    const clock = t.mock.method(Date, "now", () => timestamp);
    try {
      for (let index = 0; index < 202; index += 1) {
        const response = await fetch(`${origin}/api/receive`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ from: `sender-${index}` }),
        });
        assert.strictEqual(response.status, 202);
        await response.json();
      }
    } finally {
      clock.mock.restore();
    }

    const response = await fetch(`${origin}/_simulation/state`);
    const { state } = (await response.json()) as {
      state: { received: number; events: Record<string, { peer: string; timestamp: number }> };
    };
    const events = Object.values(state.events);
    assert.strictEqual(state.received, 202);
    assert.deepStrictEqual(
      events.map((event) => event.peer),
      Array.from({ length: 200 }, (_, index) => `sender-${index + 2}`),
    );
    assert(events.every((event) => event.timestamp === timestamp));
  });

  it("process example imports and runs", async () => {
    await run(function* () {
      let provided = yield* processServices();

      yield* waitFor(() => {
        return ["A", "B"].every((name) => provided?.status?.has(name));
      }, 5000);

      for (const port of [3301, 3302]) {
        yield* waitForOperation(function* () {
          const status = yield* until(fetch(`http://localhost:${port}/status`));
          return status.ok;
        }, 5000);
      }
    });
  });
});
