import {
  createFoundationSimulationServer,
  type FoundationSimulator,
} from "@simulacrum/foundation-simulator";
import type { Router } from "express";
import { setTimeout } from "node:timers/promises";

export function simulation(startDelay = 10): (initData?: unknown) => FoundationSimulator<object> {
  return (initData?: unknown) =>
    withStartupDelay(
      createFoundationSimulationServer({
        port: 0,
        extendRouter: (router) => addExampleRoutes(router, initData),
      })(),
      startDelay,
    );
}

export function addExampleRoutes(router: Router, initData: unknown) {
  router.get("/status", (_req, res) => {
    res.status(200).send("ok");
  });
  router.get("/init-data", (_req, res) => {
    res.status(200).json({ data: initData ?? null });
  });
}

export function withStartupDelay<T>(
  simulator: FoundationSimulator<T>,
  startDelay: number,
): FoundationSimulator<T> {
  if (startDelay <= 0) return simulator;

  return {
    async listen(...args) {
      await setTimeout(startDelay);
      return simulator.listen(...args);
    },
  };
}
