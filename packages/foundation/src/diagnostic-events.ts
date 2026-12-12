import type { Server } from "node:http";
import { createSignal, each, ensure, run, sleep } from "starfx";
import { WebSocket, WebSocketServer } from "ws";

const SNAPSHOT_INTERVAL_MS = 100;

export function attachDiagnosticEvents(
  server: Server,
  subscribe: (onChange: () => void) => () => void,
  getSnapshot: () => unknown,
) {
  const webSockets = new WebSocketServer({ noServer: true, clientTracking: false });
  const clients = new Map<WebSocket, (payload: string | undefined) => void>();
  let broadcastTask: ReturnType<typeof run<void>> | undefined;

  function serializeSnapshot() {
    try {
      return JSON.stringify(getSnapshot());
    } catch {
      return undefined;
    }
  }

  function* broadcastSnapshots() {
    const changes = createSignal<void>();
    let scheduled = false;
    yield* ensure(
      subscribe(() => {
        if (scheduled) return;
        scheduled = true;
        changes.send();
      }),
    );

    for (const _ of yield* each(changes)) {
      yield* sleep(SNAPSHOT_INTERVAL_MS);
      const payload = serializeSnapshot();
      for (const send of clients.values()) send(payload);
      scheduled = false;
      yield* each.next();
    }
  }

  function stopBroadcast() {
    void broadcastTask?.halt();
    broadcastTask = undefined;
  }

  server.on("upgrade", (request, socket, head) => {
    const pathname = URL.parse(request.url ?? "", "http://localhost")?.pathname;
    if (pathname !== "/_simulation/events") {
      if (server.listenerCount("upgrade") === 1) socket.destroy();
      return;
    }

    const { origin, host } = request.headers;
    if (origin) {
      const originHost = URL.parse(origin)?.hostname;
      const requestHost = host ? URL.parse(`http://${host}`)?.hostname : undefined;
      const isLoopback = (hostname: string | undefined) =>
        hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
      if (
        !originHost ||
        (originHost !== requestHost && !(isLoopback(originHost) && isLoopback(requestHost)))
      ) {
        socket.destroy();
        return;
      }
    }

    webSockets.handleUpgrade(request, socket, head, onConnection);
  });

  function onConnection(socket: WebSocket) {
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
    broadcastTask ??= run(broadcastSnapshots);
    socket.on("close", () => {
      clients.delete(socket);
      if (clients.size === 0) stopBroadcast();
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

  return () => {
    stopBroadcast();
    for (const socket of clients.keys()) socket.terminate();
  };
}
