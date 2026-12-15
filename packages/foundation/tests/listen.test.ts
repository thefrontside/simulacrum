import { once } from "node:events";
import { createServer } from "node:net";
import { expect, it, vi } from "vitest";
import { createFoundationSimulationServer } from "../src/index.ts";

it("only calls the listening callback for the successful bind", async () => {
  const host = "127.0.0.1";
  const occupied = createServer().listen({ host, port: 0 });
  await once(occupied, "listening");

  try {
    const address = occupied.address();
    if (!address || typeof address === "string") {
      throw new Error("expected a TCP listening address");
    }
    const simulator = createFoundationSimulationServer({})();
    const invalid = vi.fn();
    const taken = vi.fn();
    const ready = vi.fn();

    await expect(simulator.listen({ host, port: -1 }, invalid)).rejects.toMatchObject({
      code: "ERR_SOCKET_BAD_PORT",
    });
    await expect(simulator.listen({ host, port: address.port }, taken)).rejects.toMatchObject({
      code: "EADDRINUSE",
    });

    const listening = await simulator.listen({ host, port: 0 }, ready);
    try {
      expect(invalid).not.toHaveBeenCalled();
      expect(taken).not.toHaveBeenCalled();
      expect(ready).toHaveBeenCalledTimes(1);
      expect(ready.mock.contexts[0]).toBe(listening.server);
    } finally {
      await listening.ensureClose();
    }
  } finally {
    const closed = once(occupied, "close");
    occupied.close();
    await closed;
  }
});
