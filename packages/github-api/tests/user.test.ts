import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";

let basePort = 3330;
let host = "http://localhost";
let url = `${host}:${basePort}`;

describe.sequential("GET user endpoints", () => {
  let server: FoundationSimulatorListening<unknown>;
  beforeAll(async () => {
    let app = simulation({
      initialState: {
        users: [{ login: "example", id: 42, organizations: ["lovely-org"] }],
        organizations: [{ login: "lovely-org" }],
        repositories: [{ owner: "lovely-org", name: "awesome-repo" }],
        branches: [{ name: "main" }],
        blobs: [],
      },
    });
    server = await app.listen(basePort);
  });
  afterAll(async () => {
    await server.ensureClose();
  });

  it("serves the authenticated fixture as a public user", async () => {
    const response = await fetch(`${url}/user`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ login: "example", id: 42, type: "User" });
  });

  describe("/user/memberships/orgs", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/user/memberships/orgs`);
      const response: unknown = await request.json();
      expect(response).not.toHaveProperty("err");
      expect(request.status).toEqual(200);
      expect(response).toEqual([
        expect.objectContaining({
          organization: expect.objectContaining({ login: "lovely-org" }),
        }),
      ]);
    });
  });
});
