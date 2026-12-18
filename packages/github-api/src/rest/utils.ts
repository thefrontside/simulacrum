import type { GitHubBlob } from "../store/entities.ts";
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
    url: `${host}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}`,
    tree,
    truncated: false,
  };
}
