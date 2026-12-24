import path from "path";
import fs from "fs";
import type { GitHubUser } from "./store/entities.ts";

const schemaDefaults = [
  "schema.docs-enterprise.graphql",
  "schema.docs.graphql",
  "api.github.com.json",
] as const;
export type SchemaFile = (typeof schemaDefaults)[number];

export function blobBytes(blob: { content: string; encoding: "base64" | "string" }): Buffer {
  return Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8");
}

export function getSchema(schemaFile: SchemaFile | string) {
  let root = path.join(import.meta.dirname, "..");

  const fileString = fs.readFileSync(
    schemaDefaults.some((defaultSchema) => defaultSchema === schemaFile)
      ? path.join(root, "schema", schemaFile)
      : schemaFile,
    "utf-8",
  );

  return schemaFile.endsWith(".json") ? JSON.parse(fileString) : fileString;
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
