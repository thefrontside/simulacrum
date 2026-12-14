import {
  createFoundationSimulationServer,
  type AnyState,
  type FoundationSimulator,
} from "@simulacrum/foundation-simulator";
import { sleep, until, useAbortSignal } from "effection";
import type { ServiceGraphStatus } from "../../../src/service-graph.ts";
import { addExampleRoutes, withStartupDelay } from "../gen-sim-factory.ts";

const MAX_EVENTS = 200;

type DashboardEvent = {
  timestamp: number;
  direction: "in" | "out";
  peer: string | number | undefined;
  payload: unknown;
};

export function dashboardSimulation(
  name: string,
  {
    startDelay = 0,
    peer,
    sendIntervalMs = 2500,
  }: {
    startDelay?: number;
    peer?: { name: string; controlPort?: number } | undefined;
    sendIntervalMs?: number;
  } = {},
): (initData?: unknown) => FoundationSimulator<object> {
  return (initData?: unknown) => {
    let nextEventId = 0;
    function recordEvent(event: DashboardEvent) {
      return (state: AnyState) => {
        const events: Record<number, DashboardEvent> = state.events;
        const id = ++nextEventId;
        events[id] = event;
        if (id > MAX_EVENTS) delete events[id - MAX_EVENTS];
      };
    }

    // useSimulation passes the control-plane port to module-path factories' child process.
    const controlPortIndex = process.argv.indexOf("--simulacrum-port", 2);
    const controlPort =
      peer?.controlPort ??
      (controlPortIndex === -1 ? undefined : Number(process.argv[controlPortIndex + 1]));
    const factory = createFoundationSimulationServer({
      port: 0,
      extendStore: {
        schema: ({ slice }) => ({
          sent: slice.num(),
          received: slice.num(),
          events: slice.table<DashboardEvent>(),
        }),
      },
      extendRouter(router, simulationStore) {
        addExampleRoutes(router, initData);
        router.post("/api/receive", (req, res) => {
          simulationStore.store.dispatch(
            simulationStore.actions.batchUpdater([
              simulationStore.schema.received.increment(),
              recordEvent({
                timestamp: Date.now(),
                direction: "in",
                peer: req.body?.from,
                payload: req.body,
              }),
            ]),
          );
          res.status(202).json({ received: true, simulator: name });
        });
      },
    })();

    const simulator = withStartupDelay(factory, startDelay);
    if (!peer || !controlPort) return simulator;

    return {
      async listen(...args) {
        const listening = await simulator.listen(...args);
        const { schema, store } = listening.simulationStore;
        // below is just a cheeky way to get some data so the dashboard example
        // has something to display
        const heartbeat = store.run(function* sendPeerMessages() {
          const signal = yield* useAbortSignal();
          let sequence = 0;
          while (true) {
            yield* sleep(sendIntervalMs);
            let peerPort: number | undefined;
            try {
              const status = yield* until(
                fetch(`http://127.0.0.1:${controlPort}/status`, { signal }).then(
                  (response) => response.json() as Promise<ServiceGraphStatus>,
                ),
              );
              const service = status.services[peer.name];
              if (service?.state === "ready") peerPort = service.port;
            } catch {
              // Try again on the next heartbeat if the control plane is unavailable.
            }
            if (!peerPort) continue;

            sequence += 1;
            const timestamp = Date.now();
            const payload = {
              from: name,
              sequence,
              sentAt: new Date(timestamp).toISOString(),
            };
            // State updates and peer traffic are visible to simulator observers.
            yield* schema.update([
              schema.sent.increment(),
              recordEvent({ timestamp, direction: "out", peer: peerPort, payload }),
            ]);
            try {
              yield* until(
                fetch(`http://127.0.0.1:${peerPort}/api/receive`, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(payload),
                  signal,
                }),
              );
            } catch {
              // Keep observing; the next heartbeat retries after the peer recovers.
            }
          }
        });

        return {
          ...listening,
          async ensureClose() {
            try {
              await heartbeat.halt();
            } finally {
              await listening.ensureClose();
            }
          },
        };
      },
    };
  };
}
