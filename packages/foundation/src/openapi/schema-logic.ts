import type { z } from "zod";

type ZodTypeAny = z.ZodType;
type ConvertSchema = (schema: unknown) => ZodTypeAny;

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
  const propertyNames = schema.propertyNames === undefined
    ? undefined
    : convert(schema.propertyNames);
  const dependentSchemas = Object.entries(schema.dependentSchemas ?? {}).map(
    ([property, dependentSchema]) => [property, convert(dependentSchema)] as const,
  );

  return base.superRefine((value, ctx) => {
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
        if (!(property in record) || !Array.isArray(requiredNames)) continue;
        for (const requiredName of requiredNames) {
          if (requiredName in record) continue;
          ctx.addIssue({
            code: "custom",
            path: [requiredName as string],
            message: `Property '${String(requiredName)}' is required when '${property}' is present`,
          });
        }
      }
    }

    for (const [property, dependentSchema] of dependentSchemas) {
      if (property in record) addIssues(dependentSchema.safeParse(value), ctx);
    }

    if (propertyNames) {
      for (const property of Object.keys(record)) {
        const result = propertyNames.safeParse(property);
        if (!result.success) addIssues(result, ctx, [property]);
      }
    }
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
