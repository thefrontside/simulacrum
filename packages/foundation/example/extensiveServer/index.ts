import { createFoundationSimulationServer, type FoundationSimulator } from "../../src/index.ts";
import { z } from "zod";
import { openapi } from "./openapi.ts";
import { extendStore, type ExtendedSimulationStore } from "./store.ts";
import { extendRouter } from "./extend-api.ts";

export function simulation(): FoundationSimulator<ExtendedSimulationStore> {
  return createFoundationSimulationServer({
    port: 9999,
    serveJsonFiles: `${import.meta.dirname}/jsonFiles`,
    routeContracts: {
      "get:/extended-route": {
        responses: {
          "200": {
            description: "The current dog count",
            schema: z.object({ dogs: z.number().int().nonnegative() }),
            example: { dogs: 3 },
          },
        },
      },
    },
    openapi,
    extendStore,
    extendRouter,
  })();
}
