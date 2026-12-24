import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";

let basePort = 2999;
let host = "http://localhost";
let url = `${host}:${basePort}`;

describe.sequential("GET user endpoints", () => {
  let server: FoundationSimulatorListening<unknown>;
  beforeAll(async () => {
    let app = simulation({
      initialState: {
        users: [],
        organizations: [{ login: "lovely-org" }],
        repositories: [{ owner: "lovely-org", name: "awesome-repo" }],
        branches: [{ name: "main" }],
        blobs: [],
      },
      extend: {
        extendRouter: (router, _simulationStore) => {
          router.get("/hello-world", (_req, res) => {
            res.status(200).json({ message: "Hello from GitHub API simulator!" });
          });
        },
      },
    });
    server = await app.listen(basePort);
  });
  afterAll(async () => {
    await server.ensureClose();
  });

  it("serves extended routes and shows the dashboard at both paths", async () => {
    let res: Response = await fetch(`${url}/hello-world`);
    expect(res.ok).toBe(true);
    expect(res.headers.get("link")).toContain("</_simulation/info>");
    for (const path of ["/_simulation", "/simulation"]) {
      const dashboard = await fetch(url + path, { redirect: "manual" });
      expect(dashboard.status).toBe(200);
      const html = await dashboard.text();
      expect(html).toContain("/_simulation/info");
      expect(html).toContain('href="/_simulation/GET/login/oauth/authorize"');
    }
    expect((await fetch(`${url}/simulation/info`)).status).toBe(404);
  });

  it("generates automatic responses by default and can prefer bundled examples", async () => {
    const exampleClient = await simulation({ responseForUnhandledRoutes: "examples" }).listen(0);
    try {
      const example = await fetch(`http://localhost:${exampleClient.port}/zen`);
      expect(example.status).toBe(200);
      expect(await example.text()).toBe("Responsive is better than fast");

      const generated = await fetch(`${url}/zen`);
      expect(generated.status).toBe(200);
      expect(generated.headers.get("content-type")).toContain("text/plain");
      expect(await generated.text()).not.toBe("Responsive is better than fast");
    } finally {
      await exampleClient.ensureClose();
    }
  });
});
