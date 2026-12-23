import type { SelectedContent } from "../media.ts";
import { resolveObjectReference, type OpenApiRefResolver } from "../references.ts";
import { arrayDelimiter } from "./parameters.ts";

export function decodeFormValue(
  raw: string | Record<string, unknown>,
  selected: SelectedContent,
  resolveRef: OpenApiRefResolver | undefined,
) {
  const schema = resolveObjectReference(selected.entry.schema, resolveRef) as
    | Record<string, any>
    | undefined;
  const form = new Map<string, string[]>();
  if (typeof raw === "string") {
    for (const [name, value] of new URLSearchParams(raw)) {
      const values = form.get(name);
      if (values) values.push(value);
      else form.set(name, [value]);
    }
  } else {
    for (const [name, field] of Object.entries(raw)) {
      form.set(name, (Array.isArray(field) ? field : [field]).map(String));
    }
  }
  const result: Record<string, unknown> = Object.create(null);
  for (const [name, values] of form) {
    const property = resolveObjectReference(
      schema?.properties?.[name] ?? schema?.additionalProperties,
      resolveRef,
    ) as Record<string, any> | undefined;
    const encoding = selected.entry.encoding?.[name];
    const isArray = schemaIncludesType(property, "array", resolveRef);
    if (isArray && encoding?.explode === false) {
      const delimiter = arrayDelimiter(encoding.style ?? "form");
      result[name] = values.flatMap((value) => value.split(delimiter));
    } else {
      result[name] = isArray || values.length > 1 ? values : values[0];
    }
  }
  return result;
}

function schemaIncludesType(
  schema: unknown,
  type: string,
  resolveRef: OpenApiRefResolver | undefined,
  seen = new Set<object>(),
): boolean {
  const resolved = resolveObjectReference(schema, resolveRef);
  if (!resolved || typeof resolved !== "object" || seen.has(resolved)) return false;
  seen.add(resolved);
  const definition = resolved as Record<string, any>;
  if (
    definition.type === type ||
    (Array.isArray(definition.type) && definition.type.includes(type))
  )
    return true;
  return ["allOf", "anyOf", "oneOf"].some(
    (keyword) =>
      Array.isArray(definition[keyword]) &&
      definition[keyword].some((branch: unknown) =>
        schemaIncludesType(branch, type, resolveRef, seen),
      ),
  );
}

export function parseMultipart(
  value: Buffer,
  contentType: string | undefined,
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
): Record<string, unknown> {
  const objectSchema = resolveObjectReference(schema, resolveRef) as
    | Record<string, any>
    | undefined;
  const match = contentType?.match(/(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const boundary = match?.[1] ?? match?.[2]?.trim();
  if (!boundary) return {};

  const result: Record<string, unknown> = Object.create(null);
  for (const part of multipartParts(value, boundary)) {
    const start = part.indexOf(Buffer.from("\r\n\r\n"));
    if (start < 0) continue;

    const headers = part.subarray(0, start).toString("utf8");
    const body = part.subarray(start + 4);
    const name = headers.match(/name="([^"]+)"/i)?.[1];
    if (!name) continue;
    const filename = headers.match(/filename="([^"]*)"/i)?.[1];
    const item =
      filename !== undefined
        ? { filename, contentType: headers.match(/content-type:\s*([^\r\n]+)/i)?.[1], data: body }
        : body.toString("utf8");
    const property = resolveObjectReference(objectSchema?.properties?.[name], resolveRef) as
      | Record<string, any>
      | undefined;
    if (property?.type === "array") {
      const items = result[name];
      if (Array.isArray(items)) items.push(item);
      else result[name] = [item];
    } else result[name] = item;
  }
  return result;
}

function* multipartParts(value: Buffer, boundary: string): Generator<Buffer> {
  const delimiter = Buffer.from(`--${boundary}`);
  const lineBreak = Buffer.from("\r\n");
  const closingMarker = Buffer.from("--");
  let partStart: number | undefined;
  for (
    let offset = value.indexOf(delimiter);
    offset !== -1;
    offset = value.indexOf(delimiter, offset + delimiter.length)
  ) {
    if (offset !== 0 && !value.subarray(offset - 2, offset).equals(lineBreak)) continue;

    let end = offset + delimiter.length;
    const closing = value.subarray(end, end + 2).equals(closingMarker);
    if (closing) end += closingMarker.length;
    while (value[end] === 0x20 || value[end] === 0x09) end++;
    if (!(closing && end === value.length) && !value.subarray(end, end + 2).equals(lineBreak))
      continue;

    // The CRLF before the boundary belongs to the delimiter, not the file.
    if (partStart !== undefined && offset >= partStart + 2) {
      yield value.subarray(partStart, offset - 2);
    }
    if (closing) return;
    partStart = end + lineBreak.length;
  }
}
