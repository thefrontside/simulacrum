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
  const content = response?.content;
  if (!content) return undefined;

  const normalized = normalizeMediaType(contentType);
  if (normalized) {
    const exact = Object.entries(content).find(
      ([mediaType]) => normalizeMediaType(mediaType) === normalized,
    );
    if (exact) return { mediaType: exact[0], entry: exact[1] as Record<string, any> };

    const wildcard = Object.entries(content).find(([mediaType]) => {
      const [type] = mediaType.split("/");
      return mediaType.endsWith("/*") && normalized.startsWith(`${type}/`);
    });
    if (wildcard) return { mediaType: wildcard[0], entry: wildcard[1] as Record<string, any> };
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

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}
