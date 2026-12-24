import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";

describe.sequential("GET repo endpoints", () => {
  let server: FoundationSimulatorListening<unknown>;
  let url: string;
  beforeAll(async () => {
    let app = simulation({
      initialState: {
        users: [],
        organizations: [{ login: "lovely-org" }],
        repositories: [{ owner: "lovely-org", name: "awesome-repo" }],
        branches: [{ name: "main" }],
        blobs: [],
      },
    });
    server = await app.listen(0);
    url = `http://localhost:${server.port}`;
  });
  afterAll(async () => {
    await server.ensureClose();
  });

  it("lists full installation records for the app", async () => {
    const response = await fetch(`${url}/app/installations`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject([{ account: { login: "lovely-org" }, app_id: 1 }]);
  });

  it("explains an absent authenticated user", async () => {
    const response = await fetch(`${url}/user`);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      message: expect.stringContaining("user fixture"),
    });
  });

  describe("/installation/repositories", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/installation/repositories`);
      const response: unknown = await request.json();
      expect(response).not.toHaveProperty("err");
      expect(request.status).toEqual(200);
      expect(response).toHaveProperty("repositories", [
        expect.objectContaining({ name: "awesome-repo" }),
      ]);
    });
  });

  describe("/orgs/{org}/installation", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/orgs/lovely-org/installation`);
      const response: unknown = await request.json();
      expect(response).not.toHaveProperty("err");
      expect(request.status).toEqual(200);
      expect(response).toEqual(
        expect.objectContaining({
          account: expect.objectContaining({ login: "lovely-org" }),
        }),
      );
    });

    it("handles non-existant org", async () => {
      let request = await fetch(`${url}/orgs/doesnt-exist/installation`);
      expect(request.status).toEqual(404);
      expect(request.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await request.text()).toBe("Not Found");
    });
  });

  describe("/repos/{owner}/{repo}/installation", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/repos/lovely-org/awesome-repo/installation`);
      const response: unknown = await request.json();
      expect(response).not.toHaveProperty("err");
      expect(request.status).toEqual(200);
      expect(response).toEqual(
        expect.objectContaining({
          account: expect.objectContaining({ login: "lovely-org" }),
        }),
      );
    });

    it("handles non-existant org", async () => {
      let request = await fetch(`${url}/repos/an-org/awesome-repo/installation`);
      expect(request.status).toEqual(404);
    });

    it("handles non-existant repo", async () => {
      let request = await fetch(`${url}/repos/lovely-org/not-awesome-repo/installation`);
      expect(request.status).toEqual(404);
      expect(request.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await request.text()).toBe("Not Found");
    });

    it("handles non-existant org and repo", async () => {
      let request = await fetch(`${url}/repos/lovely-but-not/awesome/installation`);
      expect(request.status).toEqual(404);
    });
  });
});
