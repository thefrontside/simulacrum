import { spawn as spawnProcess, type ChildProcess } from "node:child_process";
import { ctrlc } from "ctrlc-windows";
import { GRAPH_LAUNCHER_ENV, type ProcessCommand } from "./launch-metadata.ts";

const windows = process.platform === "win32";
const terminateSignal = windows ? "SIGINT" : "SIGTERM";

export type GraphLaunchRequest = {
  command: string;
  args: string[];
  mode: "foreground" | "background";
  cwd: string;
  env: NodeJS.ProcessEnv;
  detached: boolean;
  stdio: "inherit" | "ignore";
};

export type GraphLaunchHook = (
  request: GraphLaunchRequest,
  launchDefault: (request: GraphLaunchRequest) => ChildProcess,
) => ChildProcess;

export function launchGraphProcess(
  mode: GraphLaunchRequest["mode"],
  controlPort: number,
  launchGraph?: GraphLaunchHook,
): ChildProcess {
  const args = process.argv.slice(1);
  const childArgs: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--background") continue;
    if (arg === "--startup-timeout") {
      index++;
      continue;
    }
    if (arg.startsWith("--startup-timeout=")) continue;
    childArgs.push(arg);
  }
  childArgs.splice(1, 0, "start");
  if (!childArgs.some((arg) => arg === "--control-port" || arg.startsWith("--control-port="))) {
    childArgs.push("--control-port", String(controlPort));
  }

  const request: GraphLaunchRequest = {
    command: process.execPath,
    args: [...process.execArgv, ...childArgs],
    mode,
    cwd: process.cwd(),
    env: process.env,
    // Keep terminal interrupts in the launcher, which requests a graceful stop.
    detached: mode === "background" || !windows,
    stdio: mode === "background" ? "ignore" : "inherit",
  };

  const launchDefault = (next: GraphLaunchRequest) => {
    const env: NodeJS.ProcessEnv = {
      ...next.env,
      [GRAPH_LAUNCHER_ENV]: JSON.stringify({
        executable: next.command,
        arguments: next.args,
      } satisfies ProcessCommand),
    };

    return spawnProcess(next.command, next.args, {
      cwd: next.cwd,
      env,
      detached: next.detached,
      stdio: next.stdio,
    });
  };
  const child = launchGraph ? launchGraph(request, launchDefault) : launchDefault(request);
  if (mode === "background") child.unref();
  return child;
}

export function signalGraphProcess(child: ChildProcess, action: "terminate" | "kill"): void {
  if (child.pid === undefined) return;

  const signal = action === "kill" ? "SIGKILL" : terminateSignal;
  if (signal === "SIGINT") {
    try {
      ctrlc(child.pid);
      return;
    } catch {
      // Fall back to ChildProcess signaling if console Ctrl+C is unavailable.
    }
  } else if (!windows) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Custom launchers can start a child without a separate process group.
    }
  }
  child.kill(signal);
}
