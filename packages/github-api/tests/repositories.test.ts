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

  it("serves same-name repositories, encoded refs and distinct blob lookups", async ({
    onTestFinished,
  }) => {
    const location = { owner: "solo", repo: "sample" };
    const { port, ensureClose } = await simulation({
      initialState: {
        users: [{ id: 42, login: "solo", organizations: [] }],
        organizations: [{ login: "team" }],
        repositories: [
          { owner: location.owner, name: location.repo },
          { owner: "team", name: location.repo },
        ],
        branches: [],
        blobs: [
          { ...location, path: "abc", sha: "xyz", content: "first" },
          { ...location, sha: "abc", content: "second" },
          { ...location, path: "note.txt", content: "aGVs\nbG8K", encoding: "base64" },
          { owner: "team", repo: location.repo, sha: "only-sha", content: "fixture" },
        ],
      },
    }).listen(0);
    onTestFinished(ensureClose);
    const root = `http://localhost:${port}/repos/${location.owner}/${location.repo}`;
    const get = (endpoint: string) => fetch(root + endpoint);

    const ref = "feature/demo";
    const encodedRef = encodeURIComponent(ref);
    const status = await get(`/commits/${encodedRef}/status`);
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      repository: { owner: { login: "solo", id: 42, type: "User" } },
      sha: ref,
      commit_url: `${root}/commits/${encodedRef}`,
      url: `${root}/commits/${encodedRef}/status`,
    });
    const orgRoot = `http://localhost:${port}/repos/team/${location.repo}`;
    const orgStatus = await fetch(`${orgRoot}/commits/main/status`);
    expect(orgStatus.status).toBe(200);
    expect(await orgStatus.json()).toMatchObject({
      repository: { owner: { login: "team", type: "Organization" } },
    });
    expect(await (await get("/contents/abc")).json()).toMatchObject({ path: "abc", sha: "xyz" });
    expect(await (await get("/git/blobs/abc")).json()).toMatchObject({
      sha: "abc",
      content: "c2Vjb25k",
    });
    expect((await get("/contents/xyz")).status).toBe(404);

    const contents = await get("/contents/note.txt");
    const sha = "ce013625030ba8dba906f756967f9e9ca394464a";
    expect(contents.status).toBe(200);
    const file = await contents.json();
    expect(file).toMatchObject({ sha, size: 6, git_url: `${root}/git/blobs/${sha}` });
    expect(await (await fetch(file.git_url)).json()).toMatchObject({ sha, size: 6 });
    expect(await (await get(`/git/trees/${encodedRef}`)).json()).toMatchObject({
      url: `${root}/git/trees/${encodedRef}`,
      sha: ref,
      tree: [
        expect.objectContaining({ path: "abc" }),
        expect.objectContaining({ path: "note.txt", sha, size: 6 }),
      ],
    });
    expect((await fetch(`${orgRoot}/git/trees/main`)).status).toBe(404);
    expect((await fetch(`${orgRoot}/git/blobs/only-sha`)).status).toBe(200);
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
