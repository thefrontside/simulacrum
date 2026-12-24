import { isJsonMediaType, type SelectedContent } from "../media.ts";
import { resolveObjectReference, type OpenApiRefResolver } from "../references.ts";
import { arrayDelimiter } from "./parameters.ts";

export function decodeFormValue(
  raw: string | Record<string, unknown>,
  selected: SelectedContent,
  resolveRef: OpenApiRefResolver | undefined,
  valueHint?: unknown,
  charset = "utf-8",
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
      const name = decodeFormComponent(separator < 0 ? pair : pair.slice(0, separator), charset);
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
    if (encoded && isArray && encoding?.explode === false) {
      const delimiter = arrayDelimiter(encoding.style ?? "form");
      result[name] = values.flatMap((value) => {
        // A literal delimiter separates items; an encoded delimiter belongs to
        // an item and must remain escaped until after the split.
        const splitPattern =
          encoded && delimiter === " "
            ? /(?: |\+|%20)/i
            : encoded && delimiter === "|"
              ? /(?:\||%7c)/i
              : delimiter;
        const items = value.split(splitPattern);
        return items.map((item, index) =>
          coerceFormValue(
            encoded ? decodeFormComponent(item, charset) : item,
            Array.isArray(hint) ? hint[index] : undefined,
          ),
        );
      });
    } else {
      const decoded = encoded ? values.map((item) => decodeFormComponent(item, charset)) : values;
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

function decodeFormComponent(value: string, charset: string): string {
  let decoded = "";
  for (let index = 0; index < value.length; ) {
    if (value[index] === "+") {
      decoded += " ";
      index++;
      continue;
    }
    if (value[index] !== "%") {
      decoded += value[index++];
      continue;
    }
    const bytes: number[] = [];
    while (value[index] === "%" && /^[\da-f]{2}$/i.test(value.slice(index + 1, index + 3))) {
      bytes.push(Number.parseInt(value.slice(index + 1, index + 3), 16));
      index += 3;
    }
    if (bytes.length === 0) {
      decoded += value[index++];
      continue;
    }
    decoded += new TextDecoder(charset).decode(Uint8Array.from(bytes));
  }
  return decoded;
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

type ClassificationContext = {
  activeArray: Set<object>;
  cyclicArray: Set<object>;
  completedArray: WeakMap<object, boolean>;
  activeNull: Set<object>;
  cyclicNull: Set<object>;
  completedNull: WeakMap<object, boolean>;
};

function classificationContext(): ClassificationContext {
  return {
    activeArray: new Set(),
    cyclicArray: new Set(),
    completedArray: new WeakMap(),
    activeNull: new Set(),
    cyclicNull: new Set(),
    completedNull: new WeakMap(),
  };
}

function schemaRequiresArray(
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
  context = classificationContext(),
): boolean {
  const resolved = resolveObjectReference(schema, resolveRef);
  if (!resolved || typeof resolved !== "object") return false;
  const cached = context.completedArray.get(resolved);
  if (cached !== undefined) return cached;
  if (context.activeArray.has(resolved)) {
    for (const active of context.activeArray) context.cyclicArray.add(active);
    return false;
  }
  context.activeArray.add(resolved);
  const definition = resolved as Record<string, any>;
  const wasCyclic = context.cyclicArray.has(resolved);
  let result = false;
  try {
    let directlyRequiresArray = definition.type === "array";
    if (Array.isArray(definition.type)) {
      const alternatives = definition.type.filter((alternative: unknown) => alternative !== "null");
      directlyRequiresArray =
        alternatives.length > 0 &&
        alternatives.every((alternative: unknown) => alternative === "array");
    }
    if (directlyRequiresArray) {
      result = true;
      return result;
    }
    let allOfRequiresArray = false;
    if (Array.isArray(definition.allOf)) {
      allOfRequiresArray = definition.allOf.some((branch: unknown) =>
        schemaRequiresArray(branch, resolveRef, context),
      );
    }
    for (const keyword of ["anyOf", "oneOf"]) {
      const branches = definition[keyword];
      if (!Array.isArray(branches)) continue;
      const nonNullBranches = branches.filter(
        (branch: unknown) => !isNullSchema(branch, resolveRef, context),
      );
      if (
        nonNullBranches.length > 0 &&
        nonNullBranches.every((branch: unknown) => schemaRequiresArray(branch, resolveRef, context))
      ) {
        result = true;
        break;
      }
    }
    if (!result) result = allOfRequiresArray;
    return result;
  } finally {
    context.activeArray.delete(resolved);
    if (!wasCyclic && !context.cyclicArray.has(resolved)) {
      // Cache only completed acyclic classifications. A cycle's result depends
      // on the active ancestor path and must not poison a sibling branch.
      context.completedArray.set(resolved, result);
    }
  }
}

function isNullSchema(
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
  context: ClassificationContext,
): boolean {
  const resolved = resolveObjectReference(schema, resolveRef);
  if (!resolved || typeof resolved !== "object") return false;
  const cached = context.completedNull.get(resolved);
  if (cached !== undefined) return cached;
  if (context.activeNull.has(resolved)) {
    for (const active of context.activeNull) context.cyclicNull.add(active);
    return false;
  }
  context.activeNull.add(resolved);
  const definition = resolved as Record<string, any>;
  const wasCyclic = context.cyclicNull.has(resolved);
  let result = false;
  try {
    if (definition.type === "null") result = true;
    else if (Array.isArray(definition.type)) {
      result = definition.type.length === 1 && definition.type[0] === "null";
    } else if (Array.isArray(definition.allOf)) {
      result = definition.allOf.some((branch: unknown) =>
        isNullSchema(branch, resolveRef, context),
      );
    }
    return result;
  } finally {
    context.activeNull.delete(resolved);
    if (!wasCyclic && !context.cyclicNull.has(resolved)) {
      context.completedNull.set(resolved, result);
    }
  }
}

export function parseMultipart(
  value: Buffer,
  contentType: string | undefined,
  schema: unknown,
  resolveRef: OpenApiRefResolver | undefined,
  encoding?: Record<string, { contentType?: string }>,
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
    const partContentType = headers.match(/^content-type:\s*([^\r\n]+)/im)?.[1];
    const properties = objectSchema?.properties;
    const propertySchema =
      properties && Object.hasOwn(properties, name)
        ? resolveObjectReference(properties[name], resolveRef)
        : resolveObjectReference(objectSchema?.additionalProperties, resolveRef);
    const declaredContentType = encoding?.[name]?.contentType;
    const defaultContentType =
      propertySchema &&
      typeof propertySchema === "object" &&
      ((propertySchema as any).type === "object" ||
        (Array.isArray((propertySchema as any).type) &&
          (propertySchema as any).type.includes("object")) ||
        (propertySchema as any).type === "array" ||
        "properties" in propertySchema)
        ? "application/json"
        : "text/plain";
    const effectiveContentType = partContentType ?? declaredContentType ?? defaultContentType;
    const item =
      filename !== undefined
        ? { filename, contentType: partContentType, data: body }
        : isJsonMediaType(effectiveContentType)
          ? JSON.parse(body.toString("utf8"))
          : body.toString("utf8");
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
