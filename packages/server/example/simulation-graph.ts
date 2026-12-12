#!/usr/bin/env node
import { call } from "effection";
import { SimulacrumEndpoint, useServiceGraph } from "../src/service-graph.ts";
import { useSimulation } from "../src/simulation.ts";
import { simulationCLI } from "../src/cli.ts";
import { dashboardSimulation } from "./services/dashboard/simulator.ts";

const simulatorNames = [
  "A",
  "B",
  "C",
  ...Array.from({ length: 15 }, (_, index) => String.fromCharCode(68 + index)),
];
const primaryNames = simulatorNames.slice(0, 6);
const supportNames = simulatorNames.slice(6, 16);
const aggregateNames = simulatorNames.slice(16);
const primaryDependencies: Record<string, string[]> = {
  A: ["G", "H"],
  B: ["I"],
  C: ["J", "K"],
  D: ["L"],
  E: ["M", "N"],
  F: ["O", "P"],
};
const aggregateDependencies = [...primaryNames, ...supportNames];
const dependencies: Record<string, string[]> = {
  ...primaryDependencies,
  ...Object.fromEntries(aggregateNames.map((name) => [name, aggregateDependencies])),
};
const additionalSimulators = Object.fromEntries(
  simulatorNames.slice(3).map((name) => {
    const serviceDependencies = dependencies[name] ?? [];
    return [
      name,
      {
        ports: [0],
        ...(serviceDependencies.length ? { dependsOn: { startup: serviceDependencies } } : {}),
        operation: call(function* () {
          const controlPort = yield* SimulacrumEndpoint.get();
          const peerName = primaryDependencies[name]?.[0];
          const peer = peerName && controlPort ? { name: peerName, controlPort } : undefined;
          return yield* useSimulation(
            name,
            dashboardSimulation(name, { peer, sendIntervalMs: 10_000 }),
          );
        }),
      },
    ];
  }),
);

const servicesMap = {
  A: {
    ports: [0],
    dependsOn: { startup: primaryDependencies.A },
    operation: useSimulation("A", "./example/services/dashboard/a.ts"),
    watch: ["../foundation/src/**/*.ts", "./example/services/**/*.ts"],
  },
  B: {
    ports: [0],
    dependsOn: { startup: primaryDependencies.B },
    operation: useSimulation("B", "./example/services/dashboard/b.ts"),
    watch: ["../foundation/src/**/*.ts", "./example/services/**/*.ts"],
  },
  C: {
    ports: [0],
    dependsOn: { startup: primaryDependencies.C },
    operation: useSimulation("C", "./example/services/dashboard/c.ts"),
    watch: ["../foundation/src/**/*.ts", "./example/services/**/*.ts"],
  },
  D: { ...additionalSimulators.D },
  E: { ...additionalSimulators.E },
  F: { ...additionalSimulators.F },
  ...Object.fromEntries(
    [...supportNames, ...aggregateNames].map((name) => [name, additionalSimulators[name]]),
  ),
};

export const services = useServiceGraph(servicesMap, {
  globalData: { exampleKey: "exampleValue" },
  dashboard: new URL("./dashboard/", import.meta.url),
});

import { fileURLToPath } from "node:url";
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  simulationCLI(services);
}
