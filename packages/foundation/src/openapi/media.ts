import { MIMEType } from "node:util";
import type { Operation } from "./parser.ts";

export interface SelectedContent {
  mediaType: string;
  entry: Record<string, any>;
}

export function selectContent(
  content: Record<string, any> | undefined,
  contentType: string | undefined,
): SelectedContent | undefined {
  if (!content) return undefined;

  const normalized = normalizeMediaType(contentType);
  if (normalized) {
    const entries = Object.entries(content);
    const actual = parseMediaType(contentType);
    for (const candidate of [normalized, `${normalized.split("/")[0]}/*`, "*/*"]) {
      let best: SelectedContent | undefined;
      let specificity = -1;
      for (const [mediaType, entry] of entries) {
        if (normalizeMediaType(mediaType) !== candidate) continue;
        const params = [...(parseMediaType(mediaType)?.params ?? [])];
        if (
          params.length <= specificity ||
          !params.every(([name, expected]) => {
            const received = actual?.params.get(name);
            return name === "charset"
              ? received?.toLowerCase() === expected.toLowerCase()
              : received === expected;
          })
        )
          continue;
        best = { mediaType, entry };
        specificity = params.length;
      }
      if (best) return best;
    }
    return undefined;
  }

  const json = Object.entries(content).find(
    ([mediaType]) => normalizeMediaType(mediaType) === "application/json",
  );
  const first = json ?? Object.entries(content)[0];
  return first ? { mediaType: first[0], entry: first[1] as Record<string, any> } : undefined;
}

function parseMediaType(value: string | undefined) {
  if (value === undefined) return undefined;
  try {
    return new MIMEType(value);
  } catch {
    return undefined;
  }
}

export function normalizeMediaType(contentType: string | undefined): string | undefined {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

export function isJsonMediaType(contentType: string | undefined): boolean {
  const mediaType = normalizeMediaType(contentType);
  return mediaType === "application/json" || mediaType?.endsWith("+json") === true;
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
