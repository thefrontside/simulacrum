import type { Operation } from "./parser.ts";
import { selectContent } from "./media.ts";

export function selectResponse(
  operation: Operation,
  statusCode: number,
): Record<string, any> | undefined {
  const responses = operation.responses ?? {};
  const exact = responses[String(statusCode)];
  if (exact && !isRef(exact)) return exact;

  const range = responses[`${Math.floor(statusCode / 100)}XX`];
  if (range && !isRef(range)) return range;

  const fallback = responses.default;
  if (fallback && !isRef(fallback)) return fallback;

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
  const keys = Object.keys(operation.responses ?? {});
  for (const key of keys) {
    if (/^\d{3}$/.test(key)) statuses.add(Number(key));
  }
  for (const key of keys) {
    if (!/^[1-5]XX$/.test(key)) continue;
    const first = Number(key[0]) * 100;
    for (let status = first; status < first + 100; status++) {
      if (!statuses.has(status)) {
        statuses.add(status);
        break;
      }
    }
  }
  if (statuses.size === 0 && operation.responses?.default) statuses.add(200);
  return [...statuses].sort((a, b) => a - b);
}

export function selectResponseContent(
  response: Record<string, any> | undefined,
  contentType?: string,
) {
  return selectContent(response?.content, contentType);
}

function isRef(value: any): value is { $ref: string } {
  return Boolean(value && typeof value === "object" && "$ref" in value);
}
