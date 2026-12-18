import type { Operation } from "./parser.ts";

export interface SelectedResponse {
  key: string;
  response: Record<string, any>;
}

export interface SelectedContent {
  mediaType: string;
  entry: Record<string, any>;
}

export function selectResponse(
  operation: Operation,
  statusCode: number,
): SelectedResponse | undefined {
  const responses = operation.responses ?? {};
  const exact = responses[String(statusCode)];
  if (exact && !isRef(exact)) return { key: String(statusCode), response: exact };

  const range = responses[`${Math.floor(statusCode / 100)}XX`];
  if (range && !isRef(range)) return { key: `${Math.floor(statusCode / 100)}XX`, response: range };

  const fallback = responses.default;
  if (fallback && !isRef(fallback)) return { key: "default", response: fallback };

  return undefined;
}

export function defaultResponseStatus(operation: Operation): number {
  const responseKeys = Object.keys(operation.responses ?? {});
  for (const status of [200, 201, 202, 203]) {
    if (responseKeys.includes(String(status))) return status;
  }
  if (responseKeys.includes("2XX") || responseKeys.includes("default")) return 200;

  const first = responseKeys.find((key) => /^[2-5](?:\d\d|XX)$/.test(key));
  return first === undefined ? 200 : Number(first.replace("XX", "00"));
}

export function responseStatusCodes(operation: Operation): number[] {
  const statuses = new Set<number>();
  for (const key of Object.keys(operation.responses ?? {})) {
    if (/^\d{3}$/.test(key)) statuses.add(Number(key));
    else if (/^[1-5]XX$/.test(key)) statuses.add(Number(key[0]) * 100);
  }
  if (statuses.size === 0 && operation.responses?.default) statuses.add(200);
  return [...statuses].sort((a, b) => a - b);
}

export function selectResponseContent(
  response: Record<string, any> | undefined,
  contentType?: string,
): SelectedContent | undefined {
  return selectContent(response?.content, contentType);
}

export function selectContent(
  content: Record<string, any> | undefined,
  contentType: string | undefined,
): SelectedContent | undefined {
  if (!content) return undefined;

  const normalized = normalizeMediaType(contentType);
  if (normalized) {
    const entries = Object.entries(content);
    for (const candidate of [normalized, `${normalized.split("/")[0]}/*`, "*/*"]) {
      const match = entries.find(([mediaType]) => normalizeMediaType(mediaType) === candidate);
      if (match) return { mediaType: match[0], entry: match[1] };
    }
    return undefined;
  }

  const json = Object.entries(content).find(
    ([mediaType]) => normalizeMediaType(mediaType) === "application/json",
  );
  const first = json ?? Object.entries(content)[0];
  return first ? { mediaType: first[0], entry: first[1] as Record<string, any> } : undefined;
}

export function normalizeMediaType(contentType: string | undefined): string | undefined {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

export function isJsonMediaType(contentType: string | undefined): boolean {
  const mediaType = normalizeMediaType(contentType);
  return mediaType === "application/json" || mediaType?.endsWith("+json") === true;
}

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}

const sequentialMediaTypes = new Set([
  "text/event-stream",
  "application/x-ndjson",
  "application/ndjson",
  "application/json-seq",
]);

export function streamingFeature(
  operation: Operation,
  selected: SelectedContent,
  contentType?: string,
): string | undefined {
  if (operation.version !== "3.2") return;
  const type = normalizeMediaType(contentType ?? selected.mediaType);
  const keyword = ["itemSchema", "itemEncoding", "prefixEncoding"].find(
    (key) => key in selected.entry,
  );
  if (!keyword && (!type || !sequentialMediaTypes.has(type))) return;
  return `Unsupported streaming media type ${type ?? selected.mediaType}${keyword ? " (" + keyword + ")" : ""}`;
}

export function warnForStreaming(
  operation: Operation,
  selected: SelectedContent,
  contentType?: string,
) {
  const reason = streamingFeature(operation, selected, contentType);
  if (!reason) return false;
  const name = operation.operationId ? ` (${operation.operationId})` : "";
  console.warn(
    `[OpenAPI] ${operation.method.toUpperCase()} ${operation.path}${name}: ${reason}. Skipping automatic validation.`,
  );
  return true;
}
