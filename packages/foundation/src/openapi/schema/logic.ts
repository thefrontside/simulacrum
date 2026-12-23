import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

type ZodTypeAny = z.ZodType;
type ConvertSchema = (schema: unknown) => ZodTypeAny;
type ParseSchema = (schema: ZodTypeAny, value: unknown) => ReturnType<ZodTypeAny["safeParse"]>;
type RecheckSchema = (
  schema: ZodTypeAny,
  value: unknown,
  submitted: unknown,
  collectCoverage?: boolean,
) => ReturnType<ZodTypeAny["safeParse"]>;

// Passing a coerced value through an intersection can throw on merge. Early
// Zod 4 pipes can also drop earlier issues when the next schema is a union.
export function parseInSequence(schemas: ZodTypeAny[]): ZodTypeAny {
  if (schemas.length === 1) return schemas[0]!;
  return z.any().transform((value, ctx) => {
    for (const schema of schemas) {
      const result = schema.safeParse(value);
      if (!result.success) {
        addIssues(result, ctx);
        return z.NEVER;
      }
      value = result.data;
    }
    return value;
  });
}

export function parseConjunction(
  schemas: ZodTypeAny[],
  parse: ParseSchema,
  recheck?: RecheckSchema,
): ZodTypeAny {
  return z.any().transform((value, ctx) => parseTogether(schemas, value, ctx, parse, recheck));
}

const safeParse: ParseSchema = (schema, value) => schema.safeParse(value);

// Each conjunct sees the submitted value. Combine independent conversions,
// then check that the combined result satisfies branches whose output differs.
export function parseTogether(
  schemas: ZodTypeAny[],
  input: unknown,
  ctx: z.RefinementCtx,
  parse: ParseSchema = safeParse,
  recheck: RecheckSchema = safeParse,
): unknown {
  const results = schemas.map((schema) => parse(schema, input));
  let output = input;
  for (const result of results) {
    if (!result.success) continue;
    output = mergeOutput(input, output, result.data, ctx);
    if (ctx.issues.length > 0) return z.NEVER;
  }

  const decoded = !isDeepStrictEqual(input, output);
  for (const [index, schema] of schemas.entries()) {
    const original = results[index]!;
    if (
      !original.success &&
      wireIssuePaths(original.error.issues).some(
        (path) => !isDeepStrictEqual(valueAtPath(input, path), valueAtPath(output, path)),
      )
    ) {
      addIssues(original, ctx);
      return z.NEVER;
    }
    if (original.success && isDeepStrictEqual(original.data, output)) continue;
    const result = original.success
      ? recheck(schema, output, input)
      : decoded
        ? recheck(schema, output, input, true)
        : original;
    if (!result.success) {
      addIssues(result, ctx);
      return z.NEVER;
    }
    if (!isDeepStrictEqual(result.data, output)) {
      ctx.addIssue({ code: "custom", message: "Incompatible schema conversions" });
      return z.NEVER;
    }
  }
  return output;
}

function wireIssuePaths(issues: z.core.$ZodIssue[]): (string | number)[][] {
  return issues.flatMap((issue) => {
    if (issue.code === "custom" && issue.params?.wireValue === "int64") {
      return [
        issue.path.filter((segment): segment is string | number => typeof segment !== "symbol"),
      ];
    }
    if (issue.code === "invalid_union")
      return issue.errors.flatMap((branch) =>
        wireIssuePaths(branch).map((path) => [
          ...issue.path.filter(
            (segment): segment is string | number => typeof segment !== "symbol",
          ),
          ...path,
        ]),
      );
    return [];
  });
}

function valueAtPath(value: unknown, path: (string | number)[]): unknown {
  let current = value;
  for (const segment of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string | number, unknown>)[segment];
  }
  return current;
}

function mergeOutput(
  input: unknown,
  left: unknown,
  right: unknown,
  ctx: z.RefinementCtx,
  path: (string | number)[] = [],
): unknown {
  if (isDeepStrictEqual(left, right) || isDeepStrictEqual(input, right)) return left;
  if (isDeepStrictEqual(input, left)) return right;
  if (
    Array.isArray(input) &&
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.length === input.length
  ) {
    return left.map((item, index) =>
      mergeOutput(input[index], item, right[index], ctx, [...path, index]),
    );
  }
  if (isRecord(input) && isRecord(left) && isRecord(right)) {
    return Object.fromEntries(
      [...new Set([...Object.keys(left), ...Object.keys(right)])].map((key) => [
        key,
        mergeOutput(input[key], left[key], right[key], ctx, [...path, key]),
      ]),
    );
  }
  ctx.addIssue({ code: "custom", path, message: "Incompatible schema conversions" });
  return z.NEVER;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

export function applyLogicalKeywords(
  schema: Record<string, any>,
  base: ZodTypeAny,
  convert: ConvertSchema,
  parse: ParseSchema,
  recheck: RecheckSchema,
  submitted: (value: unknown) => unknown,
): ZodTypeAny {
  if (
    schema.not === undefined &&
    schema.if === undefined &&
    schema.dependentRequired === undefined &&
    schema.dependentSchemas === undefined &&
    schema.propertyNames === undefined
  ) {
    return base;
  }

  const notSchema = schema.not === undefined ? undefined : convert(schema.not);
  const condition = schema.if === undefined ? undefined : convert(schema.if);
  const thenSchema = schema.then === undefined ? undefined : convert(schema.then);
  const elseSchema = schema.else === undefined ? undefined : convert(schema.else);
  const propertyNames =
    schema.propertyNames === undefined ? undefined : convert(schema.propertyNames);
  const dependentSchemas = Object.entries(schema.dependentSchemas ?? {}).map(
    ([property, dependentSchema]) => [property, convert(dependentSchema)] as const,
  );

  return z.any().transform((value, ctx) => {
    const original = submitted(value);
    if (notSchema?.safeParse(value).success) {
      ctx.addIssue({ code: "custom", message: "Value must not match the excluded schema" });
    }

    const applied = [base];
    if (condition) {
      const branch = parse(condition, original).success ? thenSchema : elseSchema;
      if (branch) applied.push(branch);
    }

    if (isRecord(original)) {
      for (const [property, requiredNames] of Object.entries(schema.dependentRequired ?? {})) {
        if (!Object.hasOwn(original, property) || !Array.isArray(requiredNames)) continue;
        for (const requiredName of requiredNames) {
          if (Object.hasOwn(original, requiredName)) continue;
          ctx.addIssue({
            code: "custom",
            path: [requiredName as string],
            message: `Property '${String(requiredName)}' is required when '${property}' is present`,
          });
        }
      }
      for (const [property, dependentSchema] of dependentSchemas) {
        if (Object.hasOwn(original, property)) applied.push(dependentSchema);
      }
      if (propertyNames) {
        for (const property of Object.keys(original)) {
          addIssues(propertyNames.safeParse(property), ctx, [property]);
        }
      }
    }

    if (ctx.issues.length > 0) return z.NEVER;
    return parseTogether(
      applied,
      value,
      ctx,
      (schema, value) => (schema === base ? base.safeParse(value) : parse(schema, value)),
      recheck,
    );
  });
}

function addIssues(
  result: ReturnType<ZodTypeAny["safeParse"]>,
  ctx: z.RefinementCtx,
  prefix: (string | number)[] = [],
): void {
  if (result.success) return;
  for (const issue of result.error.issues) {
    ctx.addIssue({ ...issue, path: [...prefix, ...issue.path] });
  }
}
