import { z } from "zod";

type ZodTypeAny = z.ZodType;
type ConvertSchema = (schema: unknown) => ZodTypeAny;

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

export function applyLogicalKeywords(
  schema: Record<string, any>,
  base: ZodTypeAny,
  convert: ConvertSchema,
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

  // Branch selection and property presence depend on the submitted input.
  const assertions = z.any().superRefine((value, ctx) => {
    if (notSchema?.safeParse(value).success) {
      ctx.addIssue({ code: "custom", message: "Value must not match the excluded schema" });
    }

    if (condition) {
      const branch = condition.safeParse(value).success ? thenSchema : elseSchema;
      if (branch) addIssues(branch.safeParse(value), ctx);
    }

    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;

    if (schema.dependentRequired) {
      for (const [property, requiredNames] of Object.entries(schema.dependentRequired)) {
        if (!Object.hasOwn(record, property) || !Array.isArray(requiredNames)) continue;
        for (const requiredName of requiredNames) {
          if (Object.hasOwn(record, requiredName)) continue;
          ctx.addIssue({
            code: "custom",
            path: [requiredName as string],
            message: `Property '${String(requiredName)}' is required when '${property}' is present`,
          });
        }
      }
    }

    for (const [property, dependentSchema] of dependentSchemas) {
      if (Object.hasOwn(record, property)) addIssues(dependentSchema.safeParse(value), ctx);
    }

    if (propertyNames) {
      for (const property of Object.keys(record)) {
        const result = propertyNames.safeParse(property);
        if (!result.success) addIssues(result, ctx, [property]);
      }
    }
  });
  return parseInSequence([assertions, base]);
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
