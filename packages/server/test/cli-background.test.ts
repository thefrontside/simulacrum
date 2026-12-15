import { it } from "node:test";
import assert from "node:assert";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run } from "effection";
import { ctrlc } from "ctrlc-windows";
import { DEFAULT_CONTROL_PORT } from "../src/cli.ts";
import { waitForFetchClosed } from "./utils.ts";

type StatusPayload = {
  pid?: number;
  services?: Record<string, { state?: string; port?: number; pid?: number }>;
};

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

async function waitForExit(child: ReturnType<typeof spawn>) {
  let stdout = "";
  let stderr = "";

  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );

  return { ...result, stdout, stderr };
}

async function ensureDefaultControlPortAvailable() {
  try {
    await fetch(`http://127.0.0.1:${DEFAULT_CONTROL_PORT}/stop`, { method: "POST" });
    await run(function* () {
      yield* waitForFetchClosed(`http://127.0.0.1:${DEFAULT_CONTROL_PORT}/health`, 5000);
    });
  } catch (ignore) {
    // no existing background graph on the default control port
  }
}

async function waitForHealth(controlPort: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${controlPort}/health`);
      if (response.ok) return;
    } catch (ignore) {
      // keep polling until the graph is ready or the deadline expires
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for graph on port ${controlPort}`);
}

async function waitForPidExit(pid: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for process ${pid} to exit`);
}

async function waitForStatus(controlPort: number, ready: (status: StatusPayload) => boolean) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${controlPort}/status`);
    const status = (await response.json()) as StatusPayload;
    if (ready(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for graph status on port ${controlPort}`);
}

function waitForTrackedChildPids(child: ReturnType<typeof spawn>): Promise<[number, number]> {
  return new Promise((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/tracked-child-pids:(\d+),(\d+)/);
      if (match) {
        child.stdout?.off("data", onData);
        child.off("exit", onExit);
        resolve([Number(match[1]), Number(match[2])]);
      }
    };
    const onExit = () => {
      child.stdout?.off("data", onData);
      reject(new Error(`graph exited before reporting child PIDs: ${output}`));
    };
    child.stdout?.on("data", onData);
    child.once("exit", onExit);
  });
}

it("can background a graph and stop it through the CLI using the control port", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));

  const background = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort)],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const startResult = await waitForExit(background);
  assert.strictEqual(startResult.code, 0, startResult.stderr || startResult.stdout);
  assert.match(startResult.stdout, /custom launcher: background/);

  const healthRes = await fetch(`http://127.0.0.1:${controlPort}/health`);
  assert.strictEqual(healthRes.status, 200);
  assert.deepStrictEqual(await healthRes.json(), { ok: true, port: controlPort });

  const dataRes = await fetch(`http://127.0.0.1:${controlPort}/data/background`);
  assert.strictEqual(dataRes.status, 200);
  assert.deepStrictEqual(await dataRes.json(), true);

  const statusJson = (await waitForStatus(
    controlPort,
    (status) => typeof status.services?.simulacrum?.port === "number",
  )) as {
    cwd: string;
    services: Record<
      string,
      {
        state?: string;
        port?: number;
        pid?: number;
        launcher?: { executable: string; arguments: string[] };
      }
    >;
  };
  assert.strictEqual(
    statusJson.cwd.replace(/\/$/, ""),
    fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, ""),
  );
  assert.strictEqual(statusJson.services.simulacrum?.port, controlPort);
  assert.strictEqual(statusJson.services.simulacrum?.state, "ready");
  assert.strictEqual(statusJson.services.simulacrum?.launcher?.executable, process.execPath);
  assert.ok(statusJson.services.simulacrum?.launcher?.arguments.includes("start"));

  const stop = spawn(process.execPath, [fixture, "--stop", "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stopResult = await waitForExit(stop);
  assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);

  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
  });
});

it("does not report a background graph ready until its services are ready", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/reaper-graph.ts", import.meta.url));
  const background = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort)],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const result = await waitForExit(background);
  assert.strictEqual(result.code, 0, result.stderr || result.stdout);

  const status = await fetch(`http://127.0.0.1:${controlPort}/status`);
  const json = (await status.json()) as {
    services: Record<string, { state?: string; port?: number }>;
  };
  assert.strictEqual(json.services.child?.state, "ready");
  assert.strictEqual(typeof json.services.child?.port, "number");

  const response = await fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" });
  assert.strictEqual(response.status, 202);
  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
  });
});

it("gracefully stops a background graph when the startup wait expires", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/reaper-graph.ts", import.meta.url));
  const background = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort), "--startup-timeout", "2000"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, SIMULACRUM_TEST_STARTUP_DELAY_MS: "5000" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let childPid: number | undefined;
  let graphPid: number | undefined;
  let graphStopped = false;
  try {
    await waitForHealth(controlPort);
    const initialStatus = await waitForStatus(
      controlPort,
      (value) => typeof value.services?.child?.pid === "number",
    );
    childPid = initialStatus.services?.child?.pid;
    graphPid = initialStatus.services?.simulacrum?.pid;
    assert.ok(typeof graphPid === "number");
    assert.ok(typeof childPid === "number");

    const result = await waitForExit(background);
    assert.strictEqual(result.code, 1);
    assert.match(result.stderr, /did not become ready/);
    await waitForPidExit(childPid);
    await run(function* () {
      yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
    });
    graphStopped = true;
  } finally {
    if (background.exitCode === null) background.kill("SIGKILL");
    if (!graphStopped && graphPid !== undefined) {
      try {
        process.kill(graphPid, "SIGKILL");
      } catch {
        // The graph may already have exited.
      }
    }
    if (childPid !== undefined) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // The graph may already have reaped the child.
      }
    }
  }
});

it("can stop a foreground graph through its control port", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const graph = spawn(process.execPath, [fixture, "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(controlPort);
    const response = await fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" });
    assert.strictEqual(response.status, 202);
    const result = await waitForExit(graph);
    assert.strictEqual(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /custom launcher: foreground/);
  } finally {
    if (!graph.killed) graph.kill("SIGKILL");
  }
});

it("forwards foreground launcher termination to the managed graph", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const graph = spawn(process.execPath, [fixture, "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(controlPort);
    const status = await waitForStatus(
      controlPort,
      (value) => typeof value.services?.simulacrum?.pid === "number",
    );
    const managedPid = status.services?.simulacrum?.pid;
    assert.ok(typeof managedPid === "number");

    const graphExit = waitForExit(graph);
    graph.kill("SIGTERM");
    const result = await graphExit;
    assert.strictEqual(result.code, 143, result.stderr || result.stdout);
    await waitForPidExit(managedPid);
    await run(function* () {
      yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
    });
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
  }
});

for (const state of ["starting", "ready"]) {
  it(`gracefully shuts down a foreground graph on Ctrl+C while the service is ${state}`, async () => {
    const controlPort = await getAvailablePort();
    const fixture = fileURLToPath(new URL("./fixtures/reaper-graph.ts", import.meta.url));
    const windows = process.platform === "win32";
    const graph = spawn(process.execPath, [fixture, "--control-port", String(controlPort)], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      detached: !windows,
      env: {
        ...process.env,
        SIMULACRUM_TEST_STARTUP_DELAY_MS: state === "starting" ? "60000" : "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      await waitForHealth(controlPort);
      const status = await waitForStatus(
        controlPort,
        (value) =>
          value.services?.child?.state === state && typeof value.services.child.pid === "number",
      );
      const childPid = status.services?.child?.pid;
      const managedPid = status.services?.simulacrum?.pid;
      assert.ok(typeof childPid === "number");
      assert.ok(typeof managedPid === "number");

      const graphExit = waitForExit(graph);
      assert.ok(typeof graph.pid === "number");
      let processGroupError: unknown;
      if (windows) {
        ctrlc(graph.pid);
      } else {
        try {
          // A graph in its own group can be addressed by its negative PID.
          process.kill(-managedPid, 0);
        } catch (error) {
          processGroupError = error;
        }
        // Deliver the same process-group signal a terminal sends on Ctrl+C.
        process.kill(-graph.pid, "SIGINT");
      }
      const result = await graphExit;
      assert.strictEqual(result.code, 130, result.stderr || result.stdout);
      await waitForPidExit(managedPid);
      await waitForPidExit(childPid);
      await run(function* () {
        yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
      });
      assert.ifError(processGroupError);
    } finally {
      if (graph.exitCode === null) graph.kill("SIGKILL");
    }
  });
}

it("stops a graph started directly while its service is still starting", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/reaper-graph.ts", import.meta.url));
  const graph = spawn(process.execPath, [fixture, "start", "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, SIMULACRUM_TEST_STARTUP_DELAY_MS: "60000" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(controlPort);
    const status = await waitForStatus(
      controlPort,
      (payload) =>
        payload.services?.child?.state === "starting" &&
        typeof payload.services.child.pid === "number",
    );
    assert.strictEqual(status.services?.simulacrum?.pid, graph.pid);
    const childPid = status.services?.child?.pid;
    assert.ok(typeof childPid === "number");

    const graphExit = waitForExit(graph);
    const response = await fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" });
    assert.strictEqual(response.status, 202);
    await waitForPidExit(childPid);
    const result = await graphExit;
    assert.strictEqual(result.code, 0, result.stderr || result.stdout);
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
  }
});

it("shuts down the enclosing main when simulationCLIOp receives a stop request", async () => {
  const controlPort = await getAvailablePort();
  const script = `
    import { main } from "effection";
    import { simulationCLIOp } from "./src/cli.ts";
    import { services } from "./test/fixtures/background-graph.ts";

    await main(function* () {
      yield* simulationCLIOp(services);
      console.error("main continued after the stop request");
    });
  `;
  const graph = spawn(
    process.execPath,
    ["-", "start", "--debug", "--control-port", String(controlPort)],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const graphExit = waitForExit(graph);
  graph.stdin.end(script);

  try {
    await waitForHealth(controlPort);
    const response = await fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" });
    assert.strictEqual(response.status, 202);
    const result = await graphExit;
    assert.strictEqual(result.code, 0, result.stderr || result.stdout);
    assert.doesNotMatch(result.stderr, /main continued after the stop request/);
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
  }
});

it("allocates ports only once when starting the graph directly", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const graph = spawn(
    process.execPath,
    [fixture, "start", `fixture-allocated-control-port=${controlPort}`],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const graphExit = waitForExit(graph);

  try {
    await waitForHealth(controlPort);
    const response = await fetch(`http://127.0.0.1:${controlPort}/stop`, { method: "POST" });
    assert.strictEqual(response.status, 202);
    const result = await graphExit;
    assert.strictEqual(result.code, 0, result.stderr || result.stdout);
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
  }
});

it("reaps child simulators when a graph is hard-killed", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/reaper-graph.ts", import.meta.url));
  const graph = spawn(process.execPath, [fixture, "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await waitForHealth(controlPort);
    const json = (await waitForStatus(
      controlPort,
      (status) =>
        typeof status.services?.child?.pid === "number" &&
        typeof status.services?.child?.port !== "number",
    )) as {
      services: Record<string, { state?: string; pid?: number }>;
    };
    const rootPid = json.services.simulacrum?.pid;
    const pid = json.services.child?.pid;
    assert.ok(typeof rootPid === "number");
    assert.ok(typeof pid === "number");
    assert.strictEqual(json.services.child?.state, "starting");

    const graphExit = waitForExit(graph);
    process.kill(rootPid, "SIGKILL");
    await waitForPidExit(rootPid);
    await waitForPidExit(pid);
    await graphExit;
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
  }
});

it("keeps reaper watches for multiple processes in one service", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/multi-process-graph.ts", import.meta.url));
  const reported = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], {
    detached: true,
    stdio: "ignore",
  });
  assert.ok(typeof reported.pid === "number");
  const graph = spawn(process.execPath, [fixture, "start", "--control-port", String(controlPort)], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, SIMULACRUM_TEST_REPORTED_PID: String(reported.pid) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const trackedPids = waitForTrackedChildPids(graph);

  try {
    await waitForHealth(controlPort);
    const [firstPid, secondPid] = await trackedPids;
    const status = await waitForStatus(
      controlPort,
      (value) =>
        value.services?.worker?.pid === secondPid && value.services?.reported?.pid === reported.pid,
    );
    assert.strictEqual(status.services?.worker?.pid, secondPid);
    assert.strictEqual(status.services?.reported?.pid, reported.pid);

    const graphExit = waitForExit(graph);
    graph.kill("SIGKILL");
    await graphExit;
    await waitForPidExit(firstPid);
    await waitForPidExit(secondPid);
    assert.doesNotThrow(() => process.kill(reported.pid!, 0));
  } finally {
    if (graph.exitCode === null) graph.kill("SIGKILL");
    if (reported.exitCode === null && reported.signalCode === null) {
      reported.kill("SIGKILL");
    }
  }
});

it("defaults background and stop commands to the default control port", async () => {
  await ensureDefaultControlPortAvailable();

  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));

  const background = spawn(process.execPath, [fixture, "--background"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const startResult = await waitForExit(background);
  assert.strictEqual(startResult.code, 0, startResult.stderr || startResult.stdout);

  const healthRes = await fetch(`http://127.0.0.1:${DEFAULT_CONTROL_PORT}/health`);
  assert.strictEqual(healthRes.status, 200);
  assert.deepStrictEqual(await healthRes.json(), { ok: true, port: DEFAULT_CONTROL_PORT });

  const stop = spawn(process.execPath, [fixture, "--stop"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stopResult = await waitForExit(stop);
  assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);

  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${DEFAULT_CONTROL_PORT}/health`, 5000);
  });
});

it("uses the graph-configured control port when no CLI port is supplied", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const packageCwd = fileURLToPath(new URL("..", import.meta.url));
  const env = {
    ...process.env,
    SIMULACRUM_TEST_GRAPH_CONTROL_PORT: String(controlPort),
  };
  let stopped = false;

  try {
    const background = spawn(process.execPath, [fixture, "--background"], {
      cwd: packageCwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const startResult = await waitForExit(background);
    assert.strictEqual(startResult.code, 0, startResult.stderr || startResult.stdout);
    await waitForHealth(controlPort);

    const stop = spawn(process.execPath, [fixture, "--stop"], {
      cwd: packageCwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stopResult = await waitForExit(stop);
    assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);
    stopped = true;

    await run(function* () {
      yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
    });
  } finally {
    if (!stopped) {
      try {
        const stop = spawn(process.execPath, [fixture, "--stop"], {
          cwd: packageCwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        await waitForExit(stop);
      } catch {
        // The graph may not have reached startup before the test failed.
      }
    }
  }
});

it("errors before starting a foreground graph when a background graph is already running on the default control port", async () => {
  await ensureDefaultControlPortAvailable();

  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const packageCwd = fileURLToPath(new URL("..", import.meta.url));

  const background = spawn(process.execPath, [fixture, "--background"], {
    cwd: packageCwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const backgroundResult = await waitForExit(background);
  assert.strictEqual(backgroundResult.code, 0, backgroundResult.stderr || backgroundResult.stdout);

  const foreground = spawn(process.execPath, [fixture], {
    cwd: packageCwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const foregroundResult = await waitForExit(foreground);
  assert.notStrictEqual(foregroundResult.code, 0);
  assert.match(
    foregroundResult.stderr,
    /a background graph is already running on http:\/\/127\.0\.0\.1:43034/,
  );
  assert.match(
    foregroundResult.stderr,
    new RegExp(packageCwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );

  const stop = spawn(process.execPath, [fixture, "--stop"], {
    cwd: packageCwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stopResult = await waitForExit(stop);
  assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);

  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${DEFAULT_CONTROL_PORT}/health`, 5000);
  });
});

it("errors when backgrounding a graph that is already running and reports its cwd", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const packageCwd = fileURLToPath(new URL("..", import.meta.url));

  const background = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort)],
    {
      cwd: packageCwd,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const startResult = await waitForExit(background);
  assert.strictEqual(startResult.code, 0, startResult.stderr || startResult.stdout);

  const duplicate = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort)],
    {
      cwd: packageCwd,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const duplicateResult = await waitForExit(duplicate);
  assert.notStrictEqual(duplicateResult.code, 0);
  assert.match(
    duplicateResult.stderr,
    /a background graph is already running on http:\/\/127\.0\.0\.1:/,
  );
  assert.match(
    duplicateResult.stderr,
    new RegExp(packageCwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );

  const stop = spawn(process.execPath, [fixture, "--stop", "--control-port", String(controlPort)], {
    cwd: packageCwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stopResult = await waitForExit(stop);
  assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);

  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
  });
});

it("can restart a backgrounded graph through the CLI", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const packageCwd = fileURLToPath(new URL("..", import.meta.url));

  const background = spawn(
    process.execPath,
    [fixture, "--background", "--control-port", String(controlPort)],
    {
      cwd: packageCwd,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const startResult = await waitForExit(background);
  assert.strictEqual(startResult.code, 0, startResult.stderr || startResult.stdout);

  const restart = spawn(
    process.execPath,
    [fixture, "--restart", "--control-port", String(controlPort)],
    {
      cwd: packageCwd,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  const restartResult = await waitForExit(restart);
  assert.strictEqual(restartResult.code, 0, restartResult.stderr || restartResult.stdout);

  const healthRes = await fetch(`http://127.0.0.1:${controlPort}/health`);
  assert.strictEqual(healthRes.status, 200);
  assert.deepStrictEqual(await healthRes.json(), { ok: true, port: controlPort });

  const stop = spawn(process.execPath, [fixture, "--stop", "--control-port", String(controlPort)], {
    cwd: packageCwd,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const stopResult = await waitForExit(stop);
  assert.strictEqual(stopResult.code, 0, stopResult.stderr || stopResult.stdout);

  await run(function* () {
    yield* waitForFetchClosed(`http://127.0.0.1:${controlPort}/health`, 5000);
  });
});

it("uses the allocated control port to start, query, restart, and stop a background graph", async () => {
  const controlPort = await getAvailablePort();
  const fixture = fileURLToPath(new URL("./fixtures/background-graph.ts", import.meta.url));
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const url = `http://127.0.0.1:${controlPort}`;

  async function cli(flag: string) {
    const result = await waitForExit(
      spawn(process.execPath, [fixture, flag, `fixture-allocated-control-port=${controlPort}`], {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    assert.strictEqual(result.code, 0, result.stderr || result.stdout);
    return result.stdout;
  }

  try {
    await cli("--background");
    const status = await cli("--status");
    assert(status.includes(`simulacrum: ready; port ${controlPort}`), status);
    await cli("--restart");
    await cli("--stop");
    await run(function* () {
      yield* waitForFetchClosed(`${url}/health`, 5000);
    });
  } finally {
    await fetch(`${url}/stop`, { method: "POST" }).catch(() => {});
  }
});
