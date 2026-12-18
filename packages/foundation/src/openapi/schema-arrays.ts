import { z } from "zod";
import type { SchemaEvaluation } from "./schema-unevaluated.ts";

type ZodTypeAny = z.ZodType;
type ConvertSchema = (schema: unknown) => ZodTypeAny;

export function convertArraySchema(
  schema: Record<string, any>,
  convert: ConvertSchema,
  evaluation: SchemaEvaluation,
): ZodTypeAny {
  const prefixItems = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : Array.isArray(schema.items)
      ? schema.items
      : undefined;
  let arraySchema: any;

  if (prefixItems) {
    const isLegacyTuple = !Array.isArray(schema.prefixItems);
    const restSchema = isLegacyTuple ? (schema.additionalItems ?? true) : (schema.items ?? true);
    const prefixSchemas = prefixItems.map((item) => convert(item));
    const shorterTuples = Array.from({ length: prefixSchemas.length }, (_, length) =>
      z.tuple(prefixSchemas.slice(0, length) as any),
    );
    let fullTuple: any = z.tuple(prefixSchemas as any);
    if (restSchema !== false) fullTuple = fullTuple.rest(convert(restSchema));
    arraySchema =
      shorterTuples.length > 0
        ? z.union([...shorterTuples, fullTuple] as unknown as [
            ZodTypeAny,
            ZodTypeAny,
            ...ZodTypeAny[],
          ])
        : fullTuple;
  } else {
    arraySchema = z.array(convert(schema.items ?? true));
  }

  if (schema.minItems !== undefined || schema.maxItems !== undefined) {
    arraySchema = arraySchema.superRefine((values: unknown[], ctx: z.RefinementCtx) => {
      if (schema.minItems !== undefined && values.length < schema.minItems) {
        ctx.addIssue({
          code: "too_small",
          input: values,
          minimum: schema.minItems,
          inclusive: true,
          origin: "array",
          message: `Array must contain at least ${schema.minItems} items`,
        });
      }
      if (schema.maxItems !== undefined && values.length > schema.maxItems) {
        ctx.addIssue({
          code: "too_big",
          input: values,
          maximum: schema.maxItems,
          inclusive: true,
          origin: "array",
          message: `Array must contain at most ${schema.maxItems} items`,
        });
      }
    });
  }

  if (schema.uniqueItems) {
    arraySchema = arraySchema.superRefine((values: unknown[], ctx: z.RefinementCtx) => {
      const unique = new Set(values.map(stableJson));
      if (unique.size !== values.length) {
        ctx.addIssue({ code: "custom", message: "Array items must be unique" });
      }
    });
  }

  if (schema.contains !== undefined) {
    const contains = convert(schema.contains);
    const minimum = schema.minContains ?? 1;
    const maximum = schema.maxContains;
    const base = arraySchema as ZodTypeAny;
    arraySchema = z.any().transform((input, ctx) => {
      const result = base.safeParse(input);
      if (!result.success) {
        for (const issue of result.error.issues) ctx.addIssue({ ...issue });
        return z.NEVER;
      }
      let count = 0;
      for (const [index, value] of (input as unknown[]).entries()) {
        if (!contains.safeParse(value).success) continue;
        count++;
        evaluation.add(String(index));
      }
      if (count < minimum) {
        ctx.addIssue({
          code: "custom",
          message: `Array must contain at least ${minimum} matching item${minimum === 1 ? "" : "s"}`,
        });
      }
      if (maximum !== undefined && count > maximum) {
        ctx.addIssue({
          code: "custom",
          message: `Array must contain at most ${maximum} matching item${maximum === 1 ? "" : "s"}`,
        });
      }
      return result.data;
    });
  }

  return arraySchema;
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  return JSON.stringify(value) ?? "undefined";
}
