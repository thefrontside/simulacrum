import type { z } from "zod";

type ZodTypeAny = z.ZodType;
type ConvertSchema = (schema: unknown) => ZodTypeAny;
type ResolveRef = (ref: string, baseUri?: string) => unknown;

export function applyUnevaluatedKeywords(
  schema: Record<string, any>,
  base: ZodTypeAny,
  convert: ConvertSchema,
  resolveRef?: ResolveRef,
): ZodTypeAny {
  const hasUnevaluatedProperties = schema.unevaluatedProperties !== undefined;
  const hasUnevaluatedItems = schema.unevaluatedItems !== undefined;
  if (!hasUnevaluatedProperties && !hasUnevaluatedItems) return base;

  const propertySchema =
    hasUnevaluatedProperties && schema.unevaluatedProperties !== false
      ? convert(schema.unevaluatedProperties)
      : undefined;
  const itemSchema =
    hasUnevaluatedItems && schema.unevaluatedItems !== false
      ? convert(schema.unevaluatedItems)
      : undefined;

  return base.superRefine((value, ctx) => {
    if (hasUnevaluatedProperties && value && typeof value === "object" && !Array.isArray(value)) {
      const properties = value as Record<string, unknown>;
      const evaluated = collectEvaluatedProperties(schema, properties, convert, resolveRef);
      for (const [name, propertyValue] of Object.entries(properties)) {
        if (evaluated.has(name)) continue;
        if (schema.unevaluatedProperties === false) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `Unevaluated property '${name}' is not allowed`,
          });
        } else if (propertySchema) {
          addIssues(propertySchema.safeParse(propertyValue), ctx, [name]);
        }
      }
    }

    if (hasUnevaluatedItems && Array.isArray(value)) {
      const evaluated = collectEvaluatedItems(schema, value, convert, resolveRef);
      for (const [index, item] of value.entries()) {
        if (evaluated.has(index)) continue;
        if (schema.unevaluatedItems === false) {
          ctx.addIssue({
            code: "custom",
            path: [index],
            message: `Unevaluated item at index ${index} is not allowed`,
          });
        } else if (itemSchema) {
          addIssues(itemSchema.safeParse(item), ctx, [index]);
        }
      }
    }
  });
}

function collectEvaluatedProperties(
  schema: unknown,
  value: Record<string, unknown>,
  convert: ConvertSchema,
  resolveRef: ResolveRef | undefined,
  seen: WeakSet<object> = new WeakSet(),
): Set<string> {
  const evaluated = new Set<string>();
  if (!schema || typeof schema !== "object" || seen.has(schema)) return evaluated;
  seen.add(schema);

  const objectSchema = schema as Record<string, any>;
  const properties =
    objectSchema.properties && typeof objectSchema.properties === "object"
      ? (objectSchema.properties as Record<string, unknown>)
      : {};
  const patterns = Object.keys(objectSchema.patternProperties ?? {}).map(
    (pattern) => new RegExp(pattern),
  );

  for (const name of Object.keys(value)) {
    if (name in properties || patterns.some((pattern) => pattern.test(name))) evaluated.add(name);
    else if (objectSchema.additionalProperties !== undefined) evaluated.add(name);
  }

  if (typeof objectSchema.$ref === "string") {
    const referenced = resolveRef?.(objectSchema.$ref);
    if (referenced !== undefined) {
      merge(evaluated, collectEvaluatedProperties(referenced, value, convert, resolveRef, seen));
    }
  }

  for (const child of objectSchema.allOf ?? []) {
    if (convert(child).safeParse(value).success) {
      merge(evaluated, collectEvaluatedProperties(child, value, convert, resolveRef, seen));
    }
  }

  for (const child of objectSchema.anyOf ?? []) {
    if (convert(child).safeParse(value).success) {
      merge(evaluated, collectEvaluatedProperties(child, value, convert, resolveRef, seen));
    }
  }

  if (Array.isArray(objectSchema.oneOf)) {
    const matches = objectSchema.oneOf.filter(
      (child: unknown) => convert(child).safeParse(value).success,
    );
    if (matches.length === 1) {
      merge(evaluated, collectEvaluatedProperties(matches[0], value, convert, resolveRef, seen));
    }
  }

  if (objectSchema.if !== undefined) {
    const branch = convert(objectSchema.if).safeParse(value).success
      ? objectSchema.then
      : objectSchema.else;
    if (branch !== undefined && convert(branch).safeParse(value).success) {
      merge(evaluated, collectEvaluatedProperties(branch, value, convert, resolveRef, seen));
    }
  }

  for (const [property, child] of Object.entries(objectSchema.dependentSchemas ?? {})) {
    if (property in value && convert(child).safeParse(value).success) {
      merge(evaluated, collectEvaluatedProperties(child, value, convert, resolveRef, seen));
    }
  }

  return evaluated;
}

function collectEvaluatedItems(
  schema: unknown,
  value: unknown[],
  convert: ConvertSchema,
  resolveRef: ResolveRef | undefined,
  seen: WeakSet<object> = new WeakSet(),
): Set<number> {
  const evaluated = new Set<number>();
  if (!schema || typeof schema !== "object" || seen.has(schema)) return evaluated;
  seen.add(schema);

  const arraySchema = schema as Record<string, any>;
  const prefixItems = Array.isArray(arraySchema.prefixItems)
    ? arraySchema.prefixItems
    : Array.isArray(arraySchema.items)
      ? arraySchema.items
      : undefined;

  if (prefixItems) {
    for (let index = 0; index < Math.min(prefixItems.length, value.length); index += 1) {
      evaluated.add(index);
    }
    const restKeyword = Array.isArray(arraySchema.prefixItems) ? "items" : "additionalItems";
    if (arraySchema[restKeyword] !== undefined) {
      for (let index = prefixItems.length; index < value.length; index += 1) evaluated.add(index);
    }
  } else if (arraySchema.items !== undefined) {
    for (let index = 0; index < value.length; index += 1) evaluated.add(index);
  }

  if (arraySchema.contains !== undefined) {
    const contains = convert(arraySchema.contains);
    for (let index = 0; index < value.length; index += 1) {
      if (contains.safeParse(value[index]).success) evaluated.add(index);
    }
  }

  if (typeof arraySchema.$ref === "string") {
    const referenced = resolveRef?.(arraySchema.$ref);
    if (referenced !== undefined) {
      merge(evaluated, collectEvaluatedItems(referenced, value, convert, resolveRef, seen));
    }
  }

  for (const child of arraySchema.allOf ?? []) {
    if (convert(child).safeParse(value).success) {
      merge(evaluated, collectEvaluatedItems(child, value, convert, resolveRef, seen));
    }
  }

  for (const child of arraySchema.anyOf ?? []) {
    if (convert(child).safeParse(value).success) {
      merge(evaluated, collectEvaluatedItems(child, value, convert, resolveRef, seen));
    }
  }

  if (Array.isArray(arraySchema.oneOf)) {
    const matches = arraySchema.oneOf.filter(
      (child: unknown) => convert(child).safeParse(value).success,
    );
    if (matches.length === 1) {
      merge(evaluated, collectEvaluatedItems(matches[0], value, convert, resolveRef, seen));
    }
  }

  if (arraySchema.if !== undefined) {
    const branch = convert(arraySchema.if).safeParse(value).success
      ? arraySchema.then
      : arraySchema.else;
    if (branch !== undefined && convert(branch).safeParse(value).success) {
      merge(evaluated, collectEvaluatedItems(branch, value, convert, resolveRef, seen));
    }
  }

  return evaluated;
}

function merge<T>(target: Set<T>, source: Set<T>): void {
  for (const value of source) target.add(value);
}

function addIssues(
  result: ReturnType<ZodTypeAny["safeParse"]>,
  ctx: z.RefinementCtx,
  prefix: (string | number)[],
): void {
  if (result.success) return;
  for (const issue of result.error.issues) {
    ctx.addIssue({ ...issue, path: [...prefix, ...issue.path] });
  }
}
