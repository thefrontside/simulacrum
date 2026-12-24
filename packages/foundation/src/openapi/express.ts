import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import type { createOperationValidators, RawRequestData } from "./validation.ts";
import { normalizeOpenApiPath, type Operation } from "./parser.ts";
import { selectResponse, selectResponseContent } from "./response.ts";

export function normalizeOpenApiUrl(url: string): string {
  const queryStart = url.indexOf("?");
  const pathname = queryStart < 0 ? url : url.slice(0, queryStart);
  const query = queryStart < 0 ? "" : url.slice(queryStart);
  return normalizeOpenApiPath(pathname) + query;
}

export function wrapOpenApiResponse(
  res: ExpressResponse,
  options: {
    operation: Operation;
    validateResponse: ReturnType<typeof createOperationValidators>["validateResponse"];
    method: string;
    verbose: boolean | undefined;
  },
): () => void {
  const { operation, validateResponse, method, verbose } = options;
  const originalSend = res.send;
  const originalEnd = res.end;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    res.send = originalSend;
    res.end = originalEnd;
  };
  const ensureContentType = () => {
    if (res.get("content-type")) return;
    const selected = selectResponse(operation, res.statusCode);
    const mediaType = selectResponseContent(selected)?.mediaType;
    if (mediaType) res.set("Content-Type", mediaType);
  };

  res.send = (body: unknown) => {
    ensureContentType();
    return originalSend.call(res, body);
  };
  res.end = ((chunk?: unknown, encoding?: BufferEncoding | (() => void), callback?: () => void) => {
    if (!res.headersSent && method !== "HEAD" && ![204, 205, 304].includes(res.statusCode)) {
      ensureContentType();
      const result = validateResponse(
        typeof chunk === "string" && typeof encoding === "string"
          ? Buffer.from(chunk, encoding)
          : typeof chunk === "function"
            ? undefined
            : chunk,
        res.statusCode,
        res.get("content-type"),
      );
      if (!result.success) {
        if (verbose) console.dir({ errors: result.errors, operation }, { depth: 10 });
        const status = res.statusCode;
        restore();
        res.removeHeader("ETag");
        res.removeHeader("Content-Length");
        res.removeHeader("Content-Encoding");
        const done =
          typeof chunk === "function"
            ? chunk
            : typeof encoding === "function"
              ? encoding
              : callback;
        if (done) res.once("finish", () => done.call(res));
        return res
          .status(502)
          .type("application/json")
          .json({
            status: 502,
            err: result.errors,
            response: { status, json: chunk },
            operation,
          });
      }
    }
    return Reflect.apply(originalEnd, res, [chunk, encoding, callback]);
  }) as ExpressResponse["end"];

  return restore;
}

export function readOpenApiRequest(
  req: ExpressRequest,
  pathParameterAliases: Record<string, string>,
): RawRequestData {
  const queryStart = req.url.indexOf("?");
  return {
    params: Object.fromEntries(
      Object.entries(req.params).map(([name, value]) => [
        pathParameterAliases[name] ?? name,
        value,
      ]),
    ),
    query: req.query as Record<string, unknown>,
    rawQuery: queryStart === -1 ? "" : req.url.slice(queryStart + 1),
    headers: normalizeHeaders(req.headers),
    cookies: parseCookies(req.headers.cookie),
    body: req.body,
    ...((req as ExpressRequest & { rawUrlEncodedBody?: string }).rawUrlEncodedBody !== undefined
      ? {
          rawBody: (req as ExpressRequest & { rawUrlEncodedBody?: string }).rawUrlEncodedBody,
          rawBodyCharset: (req as ExpressRequest & { rawUrlEncodedCharset?: string })
            .rawUrlEncodedCharset!,
        }
      : {}),
    bodyPresent:
      Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"] !== undefined,
    contentType: req.headers["content-type"],
  };
}

function normalizeHeaders(headers: ExpressRequest["headers"]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

function parseCookies(header: string | undefined): Record<string, unknown> {
  if (!header) return {};
  return Object.fromEntries(
    header.split(";").flatMap((part) => {
      const separator = part.indexOf("=");
      if (separator < 0) return [];
      const name = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      if (!name) return [];
      try {
        return [[name, decodeURIComponent(value)] as const];
      } catch {
        // Keep malformed cookie values opaque rather than failing unrelated routes.
        return [[name, value] as const];
      }
    }),
  );
}
