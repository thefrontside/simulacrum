import type { Server } from "node:http";
import { API_ACTION_PREFIX, sleep, takeLeading, type AnyState, type FxStore } from "starfx";
import { WebSocket, WebSocketServer } from "ws";

const SNAPSHOT_INTERVAL_MS = 100;

export function attachDiagnosticEvents(
  server: Server,
  store: Pick<FxStore<AnyState>, "run">,
  getSnapshot: () => unknown,
) {
  const webSockets = new WebSocketServer({ noServer: true, clientTracking: false });
  const clients = new Map<WebSocket, (payload: string | undefined) => void>();
  let broadcast: { task: ReturnType<typeof store.run<void>>; stopping?: Promise<void> } | undefined;

  function serializeSnapshot() {
    try {
      return JSON.stringify(getSnapshot());
    } catch {
      return undefined;
    }
  }

  function* broadcastSnapshots() {
    // StarFX dispatches this action on the same store after applying an update.
    yield* takeLeading(`${API_ACTION_PREFIX}store`, function* sendLatestSnapshot() {
      yield* sleep(SNAPSHOT_INTERVAL_MS);
      if (clients.size === 0) return;
      const payload = serializeSnapshot();
      for (const send of clients.values()) send(payload);
    });
  }

  function stopBroadcast() {
    if (!broadcast) return;
    return (broadcast.stopping ??= Promise.resolve(broadcast.task.halt()).finally(() => {
      broadcast = clients.size > 0 ? { task: store.run(broadcastSnapshots) } : undefined;
    }));
  }

  server.on("upgrade", (request, socket, head) => {
    const pathname = URL.parse(request.url ?? "", "http://localhost")?.pathname;
    if (pathname !== "/_simulation/events") {
      if (server.listenerCount("upgrade") === 1) socket.destroy();
      return;
    }

    // Development dashboards may connect from any origin.
    webSockets.handleUpgrade(request, socket, head, onConnection);
  });

  function onConnection(socket: WebSocket) {
    socket.on("error", () => socket.terminate());
    let sending = false;
    let pending: string | undefined;

    function send(payload: string | undefined) {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (payload === undefined) {
        socket.close(1011, "could not serialize simulation state");
        return;
      }
      if (sending) {
        // A slow client only needs the latest snapshot once its current send finishes.
        pending = payload;
        return;
      }
      sending = true;
      socket.send(payload, (error) => {
        sending = false;
        const next = pending;
        pending = undefined;
        if (!error && next !== undefined) send(next);
      });
    }

    clients.set(socket, send);
    broadcast ??= { task: store.run(broadcastSnapshots) };
    socket.on("close", () => {
      if (clients.delete(socket) && clients.size === 0) {
        void stopBroadcast()?.catch((error) =>
          console.error("Could not stop diagnostics broadcast:", error),
        );
      }
    });
    socket.on("message", (message) => {
      try {
        if ((JSON.parse(message.toString()) as { type?: string }).type === "refresh") {
          send(serializeSnapshot());
        }
      } catch {
        // Ignore malformed diagnostic messages.
      }
    });
    send(serializeSnapshot());
  }

  return async () => {
    for (const socket of clients.keys()) socket.terminate();
    clients.clear();
    await stopBroadcast();
  };
}
