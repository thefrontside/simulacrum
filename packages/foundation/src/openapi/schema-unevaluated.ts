import type { z } from "zod";

type Schema = Record<string, any>;

export interface EvaluationScope {
  convert: (schema: unknown) => z.ZodType;
  resolve: (schema: Schema) => unknown;
  child: (schema: Schema) => EvaluationScope;
}

export function applyUnevaluatedKeywords(
  schema: Schema,
  base: z.ZodType,
  scope: EvaluationScope,
): z.ZodType {
  if (schema.unevaluatedProperties === undefined && schema.unevaluatedItems === undefined)
    return base;
  const properties = scope.convert(schema.unevaluatedProperties);
  const items = scope.convert(schema.unevaluatedItems);

  return base.superRefine((value, ctx) => {
    if (!value || typeof value !== "object") return;
    const array = Array.isArray(value);
    const keyword = array ? "unevaluatedItems" : "unevaluatedProperties";
    if (schema[keyword] === undefined || schema[keyword] === true) return;
    const evaluated = collectEvaluated(schema, value, scope);
    for (const [key, item] of Object.entries(value)) {
      if (evaluated.has(key)) continue;
      const path = array ? Number(key) : key;
      if (schema[keyword] === false) {
        ctx.addIssue({
          code: "custom",
          path: [path],
          message: array
            ? `Unevaluated item at index ${key} is not allowed`
            : `Unevaluated property '${key}' is not allowed`,
        });
      } else {
        const result = (array ? items : properties).safeParse(item);
        if (!result.success) {
          for (const issue of result.error.issues)
            ctx.addIssue({ ...issue, path: [path, ...issue.path] });
        }
      }
    }
  });
}

// Only walk successful branches. All allOf branches and selected dependencies
// have already passed validation. An anyOf can have several successful branches.
function collectEvaluated(root: Schema, value: object, rootScope: EvaluationScope) {
  const evaluated = new Set<string>();
  const keys = Object.keys(value);
  const seen = new WeakSet<object>();

  function visit(schema: Schema, scope: EvaluationScope) {
    if (seen.has(schema)) return;
    seen.add(schema);
    const child = (nested: unknown) => {
      if (!nested || typeof nested !== "object") return;
      visit(nested, scope.child(nested));
    };

    if (Array.isArray(value)) {
      const legacy = Array.isArray(schema.items);
      const prefix = legacy ? schema.items : schema.prefixItems;
      const rest = legacy ? schema.additionalItems : schema.items;
      const contains = schema.contains === undefined ? undefined : scope.convert(schema.contains);
      for (const [index, item] of value.entries()) {
        if (
          index < (prefix?.length ?? 0) ||
          rest !== undefined ||
          (schema !== root && schema.unevaluatedItems !== undefined) ||
          contains?.safeParse(item).success
        )
          evaluated.add(String(index));
      }
    } else {
      const patterns = Object.keys(schema.patternProperties ?? {}).map(
        (pattern) => new RegExp(pattern),
      );
      for (const name of keys) {
        if (
          Object.hasOwn(schema.properties ?? {}, name) ||
          patterns.some((pattern) => pattern.test(name)) ||
          schema.additionalProperties !== undefined ||
          (schema !== root && schema.unevaluatedProperties !== undefined)
        )
          evaluated.add(name);
      }
      for (const [property, nested] of Object.entries(schema.dependentSchemas ?? {})) {
        if (Object.hasOwn(value, property)) child(nested);
      }
    }

    if (schema.$ref || schema.$dynamicRef) child(scope.resolve(schema));
    for (const nested of schema.allOf ?? []) child(nested);
    for (const nested of schema.anyOf ?? []) {
      if (scope.convert(nested).safeParse(value).success) child(nested);
    }
    for (const nested of schema.oneOf ?? []) {
      if (scope.convert(nested).safeParse(value).success) {
        child(nested);
        break;
      }
    }
    if (schema.if !== undefined) {
      if (scope.convert(schema.if).safeParse(value).success) {
        child(schema.if);
        child(schema.then);
      } else child(schema.else);
    }
  }

  visit(root, rootScope);
  return evaluated;
}
