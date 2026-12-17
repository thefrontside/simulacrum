import type { GitHubBlob, GitHubUser } from "../store/entities.ts";
import { blobBytes } from "../utils.ts";

function blobMetadata(blob: GitHubBlob, host: string) {
  return {
    url: `${host}/repos/${blob.owner}/${blob.repo}/git/blobs/${blob.sha}`,
    sha: blob.sha,
    size: blob.encoding === "base64" ? blobBytes(blob).length : Buffer.byteLength(blob.content),
  };
}

export function blobAsBase64(blob: GitHubBlob, host: string) {
  return {
    ...blobMetadata(blob, host),
    content:
      blob.encoding === "base64" ? blob.content : Buffer.from(blob.content).toString("base64"),
    encoding: "base64",
    node_id: blob.sha,
  };
}

export function fileContents(blob: GitHubBlob, host: string) {
  const data = blobAsBase64(blob, host);
  const url = `${host}/repos/${blob.owner}/${blob.repo}/contents/${encodeURIComponent(blob.path)}`;
  return {
    ...data,
    type: "file",
    name: blob.path.split("/").at(-1),
    path: blob.path,
    url,
    git_url: data.url,
    html_url: null,
    download_url: null,
    _links: { self: url, git: data.url, html: null },
  };
}

export function gitTrees(blobs: GitHubBlob[], host: string, ref: string) {
  const tree = blobs.map((blob) => ({
    path: blob.path,
    mode: "100644",
    type: "blob",
    ...blobMetadata(blob, host),
  }));
  const { owner, repo } = blobs[0]!;
  return {
    sha: ref,
    url: `${host}/repos/${owner}/${repo}/git/trees/${ref}`,
    tree,
    truncated: false,
  };
}

export function publicUser(user: GitHubUser, host: string) {
  const url = user.url ?? `${host}/users/${user.login}`;
  const created = user.created_at ?? "2025-01-01T00:00:00Z";
  return {
    login: user.login,
    id: user.id,
    node_id: String(user.id),
    name: user.name ?? user.login,
    email: user.email ?? null,
    bio: user.bio,
    avatar_url: user.avatar_url,
    gravatar_id: "",
    url,
    html_url: `${host}/${user.login}`,
    followers_url: `${url}/followers`,
    following_url: `${url}/following{/other_user}`,
    gists_url: `${url}/gists{/gist_id}`,
    starred_url: `${url}/starred{/owner}{/repo}`,
    subscriptions_url: `${url}/subscriptions`,
    organizations_url: `${url}/orgs`,
    repos_url: `${url}/repos`,
    events_url: `${url}/events{/privacy}`,
    received_events_url: `${url}/received_events`,
    type: "User",
    site_admin: false,
    company: null,
    location: null,
    blog: null,
    hireable: null,
    followers: 0,
    following: 0,
    public_gists: 0,
    public_repos: 0,
    created_at: created,
    updated_at: created,
  };
}
