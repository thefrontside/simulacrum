#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { simulationCLI } from "../../src/cli.ts";
import { useServiceGraph } from "../../src/service-graph.ts";

const allocationFlag = "fixture-allocated-control-port=";
const allocatedControlPort = process.argv
  .find((arg) => arg.startsWith(allocationFlag))
  ?.slice(allocationFlag.length);
let allocations = 0;

export const services = useServiceGraph(
  {},
  {
    globalData: { background: true },
    ...(process.env.SIMULACRUM_TEST_GRAPH_CONTROL_PORT
      ? { controlPort: Number(process.env.SIMULACRUM_TEST_GRAPH_CONTROL_PORT) }
      : {}),
    ...(allocatedControlPort === undefined
      ? {}
      : {
          controlPort: 0,
          async allocatePorts() {
            if (++allocations > 1) throw new Error("the allocator ran twice in one process");
            return { simulacrum: [Number(allocatedControlPort)] };
          },
        }),
  },
);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  simulationCLI(services, {
    launchGraph(request, launchDefault) {
      process.stdout.write(`custom launcher: ${request.mode}\n`);
      return launchDefault(request);
    },
  });
}
