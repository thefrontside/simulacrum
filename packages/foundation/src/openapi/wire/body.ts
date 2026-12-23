import type { SelectedContent } from "../media.ts";
import { resolveObjectReference, type OpenApiRefResolver } from "../references.ts";
import { arrayDelimiter } from "./parameters.ts";

export function decodeFormValue(
  raw: string | Record<string, unknown>,
  selected: SelectedContent,
  resolveRef: OpenApiRefResolver | undefined,
  valueHint?: unknown,
) {
  const encoded = typeof raw === "string";
  const schema = resolveObjectReference(selected.entry.schema, resolveRef) as
    | Record<string, any>
    | undefined;
  const form = new Map<string, string[]>();
  if (typeof raw === "string") {
    for (const pair of raw.split("&")) {
      if (pair === "") continue;
      const separator = pair.indexOf("=");
      const name = decodeFormComponent(separator < 0 ? pair : pair.slice(0, separator));
      const value = separator < 0 ? "" : pair.slice(separator + 1);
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
  const valueHints =
    valueHint && typeof valueHint === "object" && !Array.isArray(valueHint)
      ? (valueHint as Record<string, unknown>)
      : undefined;
  for (const [name, values] of form) {
    const properties = schema?.properties;
    const propertySchema =
      properties && Object.hasOwn(properties, name)
        ? properties[name]
        : schema?.additionalProperties;
    const property = resolveObjectReference(propertySchema, resolveRef);
    const encoding = selected.entry.encoding?.[name];
    const hint = valueHints?.[name];
    const isArray = schemaRequiresArray(property, resolveRef) || Array.isArray(hint);
    if (isArray && encoding?.explode === false) {
      const delimiter = arrayDelimiter(encoding.style ?? "form");
      result[name] = values.flatMap((value) => {
        // A literal delimiter separates items; an encoded delimiter belongs to
        // an item and must remain escaped until after the split.
        const splitPattern =
          encoded && delimiter === " "
            ? /(?:\+|%20)/i
            : encoded && delimiter === "|"
              ? /(?:\||%7c)/i
              : delimiter;
        const items = value.split(splitPattern);
        return items.map((item, index) =>
          coerceFormValue(
            encoded ? decodeFormComponent(item) : item,
            Array.isArray(hint) ? hint[index] : undefined,
          ),
        );
      });
    } else {
      const decoded = encoded ? values.map(decodeFormComponent) : values;
      result[name] =
        isArray || decoded.length > 1
          ? decoded.map((item, index) =>
              coerceFormValue(item, Array.isArray(hint) ? hint[index] : undefined),
            )
          : coerceFormValue(decoded[0], hint);
    }
  }
  return result;
}

function decodeFormComponent(value: string): string {
  return new URLSearchParams(`value=${value}`).get("value") ?? "";
}

function coerceFormValue(value: string | undefined, hint: unknown): unknown {
  if (value === undefined) return undefined;
  if (typeof hint === "number") {
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (typeof hint === "boolean") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return value;
}

function schemaRequiresArray(
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
  seen = new Set<object>(),
): boolean {
  const resolved = resolveObjectReference(schema, resolveRef);
  if (!resolved || typeof resolved !== "object" || seen.has(resolved)) return false;
  const nextSeen = new Set(seen);
  nextSeen.add(resolved);
  const definition = resolved as Record<string, any>;
  let directlyRequiresArray = definition.type === "array";
  if (Array.isArray(definition.type)) {
    const alternatives = definition.type.filter((alternative: unknown) => alternative !== "null");
    directlyRequiresArray =
      alternatives.length > 0 &&
      alternatives.every((alternative: unknown) => alternative === "array");
  }
  if (directlyRequiresArray) return true;
  let allOfRequiresArray = false;
  if (Array.isArray(definition.allOf)) {
    allOfRequiresArray = definition.allOf.some((branch: unknown) =>
      schemaRequiresArray(branch, resolveRef, nextSeen),
    );
  }
  for (const keyword of ["anyOf", "oneOf"]) {
    const branches = definition[keyword];
    if (!Array.isArray(branches)) continue;
    const nonNullBranches = branches.filter((branch: unknown) => !isNullSchema(branch, resolveRef));
    if (
      nonNullBranches.length > 0 &&
      nonNullBranches.every((branch: unknown) => schemaRequiresArray(branch, resolveRef, nextSeen))
    )
      return true;
  }
  return allOfRequiresArray;
}

function isNullSchema(
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
  seen = new Set<object>(),
): boolean {
  const resolved = resolveObjectReference(schema, resolveRef);
  if (!resolved || typeof resolved !== "object" || seen.has(resolved)) return false;
  const nextSeen = new Set(seen);
  nextSeen.add(resolved);
  const definition = resolved as Record<string, any>;
  if (definition.type === "null") return true;
  if (Array.isArray(definition.type)) {
    return definition.type.length === 1 && definition.type[0] === "null";
  }
  if (Array.isArray(definition.allOf)) {
    return definition.allOf.some((branch: unknown) => isNullSchema(branch, resolveRef, nextSeen));
  }
  return false;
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
    const properties = objectSchema?.properties;
    const propertySchema =
      properties && Object.hasOwn(properties, name)
        ? properties[name]
        : objectSchema?.additionalProperties;
    if (schemaRequiresArray(propertySchema, resolveRef)) {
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
