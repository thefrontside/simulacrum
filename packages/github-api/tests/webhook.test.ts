import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { simulation } from "../src/index.ts";

it.each(["built-in action", "custom task", "event subscription"])(
  "delivers a webhook from a %s",
  async (source) => {
    const deliveries: unknown[] = [];
    const receiver = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) {
        body += chunk;
      }

      deliveries.push({
        method: request.method,
        url: request.url,
        event: request.headers["x-github-event"],
        deliveryId: request.headers["x-github-delivery"],
        contentType: request.headers["content-type"],
        body,
      });
      response.writeHead(204).end();
    });

    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const address = receiver.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");

    try {
      const app = simulation({
        webhooks: {
          app: {
            endpoint: `http://127.0.0.1:${address.port}/webhooks/github?test=1`,
            events: ["ping", "ping"],
          },
          ...(source === "event subscription"
            ? {
                second: {
                  endpoint: `http://127.0.0.1:${address.port}/second`,
                  events: ["ping"],
                },
                unrelated: {
                  endpoint: `http://127.0.0.1:${address.port}/unrelated`,
                  events: ["push"],
                },
              }
            : {}),
        },
        ...(source === "custom task"
          ? {
              extend: {
                extendStore: {
                  tasks: ({ sendWebhookOn }) => ({
                    tasks: [
                      sendWebhookOn("ping", ({ payload }) => ({
                        destination: "app",
                        event: "ping",
                        payload,
                      })),
                    ],
                    actions: {},
                  }),
                },
              },
            }
          : {}),
      });
      const server = await app.listen(0);
      try {
        const { store, actions } = server.simulationStore;
        const payload = { zen: "Keep it logically awesome." };
        const delivery = { destination: "app", event: "ping", payload };
        expect(() => actions.sendWebhook({ ...delivery, destination: "missing" })).toThrow(
          'Unknown GitHub webhook destination "missing"',
        );
        if (source === "event subscription") {
          store.dispatch(actions.emitWebhook({ event: "issues", payload }));
          store.dispatch(actions.emitWebhook({ event: "ping", payload }));
        } else {
          store.dispatch(
            source === "custom task" ? { type: "ping", payload } : actions.sendWebhook(delivery),
          );
        }

        const expected = {
          method: "POST",
          url: "/webhooks/github?test=1",
          event: "ping",
          deliveryId: expect.stringMatching(/^[a-f0-9-]{36}$/),
          contentType: "application/json",
          body: JSON.stringify(payload),
        };
        const expectedDeliveries =
          source === "event subscription"
            ? [expected, { ...expected, url: "/second" }]
            : [expected];

        await vi.waitFor(() => {
          expect(deliveries).toHaveLength(expectedDeliveries.length);
          expect(deliveries).toEqual(expect.arrayContaining(expectedDeliveries));
        });
      } finally {
        await server.ensureClose();
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        receiver.close((error) => (error ? reject(error) : resolve()));
      });
    }
  },
);

it("rejects subscriptions to events absent from GitHub’s OpenAPI description", () => {
  expect(() =>
    simulation({
      webhooks: {
        app: { endpoint: "http://localhost/webhook", events: ["typo"] },
      },
    }),
  ).toThrow('Unknown GitHub webhook event "typo" for destination "app"');
});
