import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FoundationSimulatorListening } from "@simulacrum/foundation-simulator";
import { simulation } from "../src/index.ts";

let basePort = 3320;
let host = "http://localhost";
let url = `${host}:${basePort}`;

describe.sequential("GET repo endpoints", () => {
  let server: FoundationSimulatorListening<unknown>;
  beforeAll(async () => {
    let app = simulation({
      initialState: {
        users: [],
        organizations: [{ login: "lovely-org" }, { login: "empty-org" }],
        repositories: [{ owner: "lovely-org", name: "awesome-repo" }],
        branches: [{ name: "main" }],
        blobs: [
          {
            owner: "lovely-org",
            repo: "awesome-repo",
            path: "src/hello.txt",
            sha: "abc",
            content: "héllo",
          },
          {
            owner: "lovely-org",
            repo: "awesome-repo",
            path: "copy.txt",
            sha: "abc",
            content: "aMOpbGxv",
            encoding: "base64",
          },
        ],
      },
    });
    server = await app.listen(basePort);
  });
  afterAll(async () => {
    await server.ensureClose();
  });

  const repo = `${url}/repos/lovely-org/awesome-repo`;
  it("returns the stored repository and commit links in combined status", async () => {
    const response = await fetch(`${repo}/commits/main/status`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      sha: "main",
      total_count: 0,
      commit_url: `${repo}/commits/main`,
      repository: { name: "awesome-repo", owner: { login: "lovely-org" } },
    });
  });

  it("links file contents to the blob and includes each fixture in the tree", async () => {
    const response = await fetch(`${repo}/contents/src%2Fhello.txt`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      type: "file",
      name: "hello.txt",
      path: "src/hello.txt",
      size: 6,
      sha: "abc",
      content: "aMOpbGxv",
      _links: { git: `${repo}/git/blobs/abc` },
    });
    const blob = await fetch(`${repo}/git/blobs/abc`);
    expect(blob.status).toBe(200);
    expect(await blob.json()).toMatchObject({ sha: "abc", size: 6, content: "aMOpbGxv" });
    const tree = await fetch(`${repo}/git/trees/main`);
    expect(tree.status).toBe(200);
    expect(await tree.json()).toMatchObject({
      sha: "main",
      tree: [{ path: "src/hello.txt" }, { path: "copy.txt" }],
    });
  });

  it.each(["contents/missing", "git/blobs/missing", "git/trees/main", "commits/main/status"])(
    "explains missing fixtures for %s",
    async (path) => {
      const response = await fetch(`${url}/repos/lovely-org/missing/${path}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        message: expect.stringContaining("fixture does not exist"),
      });
    },
  );

  describe("/orgs/{org}/repos", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/orgs/lovely-org/repos`);
      let response = await request.json();
      expect(request.status).toEqual(200);
      expect(response).toEqual([expect.objectContaining({ name: "awesome-repo" })]);
    });

    it("handles org with no repos", async () => {
      let request = await fetch(`${url}/orgs/empty-org/repos`);
      let response = await request.json();
      expect(request.status).toEqual(200);
      expect(response).toEqual([]);
    });

    it("handles non-existant org", async () => {
      let request = await fetch(`${url}/orgs/nope-org/repos`);
      expect(request.status).toEqual(404);
    });
  });

  describe("/repos/{org}/{repo}/branches", () => {
    it("validates with 200 response", async () => {
      let request = await fetch(`${url}/repos/lovely-org/awesome-repo/branches`);
      let response = await request.json();
      expect(request.status).toEqual(200);
      expect(response).toEqual([expect.objectContaining({ name: "main" })]);
    });
  });
});
