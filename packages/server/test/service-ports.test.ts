import { it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { run } from "effection";
import {
  ServicePorts,
  createServiceTestRig,
  useService,
  useServiceGraph,
  useSimulation,
} from "../src/index.ts";
import type { GraphPorts } from "../src/service-ports.ts";
import { simulation } from "./fixtures/simple-sim.ts";

it("recomputes ports from the full graph and makes them available to selected services", async () => {
  const expectedPorts = { "notifications-kafka": [5021, 5022], api: [7007] };
  function* inspectPorts() {
    assert.deepEqual(yield* ServicePorts.get(), [5021, 5022]);
  }

  const runner = useServiceGraph(
    {
      "notifications-kafka": {
        ports: [5020, 5021],
        operation: { [Symbol.iterator]: inspectPorts },
      },
      api: { ports: [7006], operation: { *[Symbol.iterator]() {} } },
    },
    {
      allocatePorts({ cwd, services }, options: { offset?: number } = {}) {
        assert.equal(cwd, process.cwd());
        assert.deepEqual(services, { "notifications-kafka": [5020, 5021], api: [7006] });
        return Object.fromEntries(
          Object.entries(services).map(([name, ports]) => [
            name,
            ports.map((port) => port + (options.offset ?? 1)),
          ]),
        );
      },
    },
  );

  const assigned: GraphPorts = runner.allocatePorts({ offset: 100 });
  assert.deepEqual(assigned, {
    "notifications-kafka": [5120, 5121],
    api: [7106],
  });
  assert.deepEqual(runner.allocatePorts(), expectedPorts);
  const rig = createServiceTestRig(runner, {
    subset: ["notifications-kafka"],
    createWith({ graph }) {
      return {
        ports: graph.ports,
        serviceState: graph.status.get("notifications-kafka")?.state,
      };
    },
  })();
  try {
    const { with: info } = await rig.start();
    assert.deepEqual(info.ports, expectedPorts);
    assert.equal(info.serviceState, "ready");
  } finally {
    await rig.halt();
  }
  assert.deepEqual(runner.allocatePorts(), expectedPorts);
});

it("waits for async port allocation and validates the result", async () => {
  const failure = new Error("allocator unavailable");
  let available = false;
  let started = false;
  const runner = useServiceGraph(
    {
      api: {
        ports: [7000],
        operation: {
          *[Symbol.iterator]() {
            assert.deepEqual(yield* ServicePorts.get(), [7007]);
            started = true;
          },
        },
      },
    },
    {
      async allocatePorts({ services }, offset = 7) {
        await Promise.resolve();
        if (!available) throw failure;
        return { api: [services.api[0] + offset] };
      },
    },
  );

  async function start() {
    await run(function* () {
      yield* runner();
    });
  }

  await assert.rejects(start(), (error) => error === failure);
  assert.equal(started, false);
  available = true;

  const assigned: Promise<GraphPorts> = runner.allocatePorts(8);
  assert.deepEqual(await assigned, { api: [7008] });
  await assert.rejects(runner.allocatePorts(-7001), /invalid allocated port/);
  await start();
  assert.equal(started, true);
});

it("allocates the configured control port and allows a runner override", async () => {
  const graph = useServiceGraph(
    {},
    {
      controlPort: 1,
      allocatePorts({ services }) {
        assert.deepEqual(services.simulacrum, [1]);
        return { simulacrum: [0] };
      },
    },
  );
  assert.deepEqual(graph.allocatePorts(), { simulacrum: [0] });

  const allocatedPort = await run(function* () {
    const running = yield* graph();
    const port = running.status.get("simulacrum")?.port;
    assert(port && port !== 1);
    return port;
  });

  await run(function* () {
    const running = yield* graph(undefined, { controlPort: allocatedPort });
    assert.equal(running.status.get("simulacrum")?.port, allocatedPort);
  });
});

it("lets a service pass allocated ports explicitly as process arguments", async () => {
  function* launch() {
    const [port] = yield* ServicePorts.expect();
    yield* useService("api", process.execPath, {
      processOptions: {
        shell: false,
        env: { EXAMPLE: "preserved" },
        arguments: [
          "-e",
          "console.log(JSON.stringify([process.argv[1], process.env.EXAMPLE, process.env.API_PORT ?? null])); setInterval(() => {}, 1000);",
          String(port),
        ],
      },
      wellnessCheck: {
        timeout: 2000,
        *operation(stdio) {
          const lines = yield* stdio;
          const line = yield* lines.next();
          assert.equal(line.value?.trim(), JSON.stringify(["7007", "preserved", null]));
          return { ok: true, value: undefined };
        },
      },
    });
  }

  const runner = useServiceGraph({
    api: {
      ports: [7007, 7008],
      operation: { [Symbol.iterator]: launch },
    },
  });

  await run(function* () {
    yield* runner();
  });
});

it("binds the declared primary port in both simulation modes and reports collisions", async () => {
  const reserved = createServer().listen(0);
  await once(reserved, "listening");
  const address = reserved.address();
  assert(address && typeof address === "object");
  const { port } = address;
  const inline = useServiceGraph({
    api: { ports: [port], operation: useSimulation("inline", () => simulation(0)) },
  });
  try {
    await assert.rejects(
      run(function* () {
        yield* inline();
      }),
      { code: "EADDRINUSE" },
    );
  } finally {
    reserved.close();
    await once(reserved, "close");
  }

  const child = useServiceGraph({
    api: {
      ports: [port],
      operation: useSimulation("child", "./test/fixtures/init-data-sim.ts"),
    },
  });
  assert.deepEqual(child.allocatePorts(), { api: [port] });
  for (const graph of [inline, child]) {
    await run(function* () {
      const running = yield* graph();
      assert.equal(running.status.get("api")?.port, port);
    });
  }
});
