import { z } from "zod";

type Schema = Record<string, any>;
type Validator = z.ZodType;

// Coverage belongs to a single instance location and is only propagated by
// successful applicators that evaluate that same location.
export class SchemaEvaluation {
  private readonly evaluators = new WeakMap<Validator, Validator>();
  private evaluated: Set<string> | undefined;
  private checking:
    | {
        value: unknown;
        input: unknown;
        originals: WeakMap<object, unknown>;
      }
    | undefined;

  get tracking() {
    return this.evaluated !== undefined;
  }

  add(key: string) {
    this.evaluated?.add(key);
  }

  link(lazy: Validator, resolve: () => Validator) {
    this.evaluators.set(
      lazy,
      z.lazy(() => {
        const validator = resolve();
        return this.evaluators.get(validator) ?? validator;
      }),
    );
  }

  parse(schema: Validator, value: unknown) {
    const annotated = this.tracking ? this.evaluators.get(schema) : undefined;
    return (annotated ?? schema).safeParse(value);
  }

  recheck(schema: Validator, value: unknown, input: unknown, collectCoverage = false) {
    const original = this.submitted(input);
    const previousCoverage = this.evaluated;
    const previousCheck = this.checking;
    const originals = new WeakMap<object, unknown>();
    function remember(candidate: unknown, submitted: unknown) {
      const pending: [unknown, unknown][] = [[candidate, submitted]];
      while (pending.length > 0) {
        const [current, original] = pending.pop()!;
        if (!current || typeof current !== "object" || originals.has(current)) continue;
        originals.set(current, original);
        if (!original || typeof original !== "object") continue;
        for (const [key, child] of Object.entries(current)) {
          if (Object.hasOwn(original, key)) {
            pending.push([child, (original as Record<string, unknown>)[key]]);
          }
        }
      }
    }
    remember(value, original);
    this.checking = { value, input: original, originals };
    this.evaluated = collectCoverage ? previousCoverage : undefined;
    try {
      return this.parse(schema, value);
    } finally {
      this.evaluated = previousCoverage;
      this.checking = previousCheck;
    }
  }

  submitted(value: unknown): unknown {
    if (!this.checking) return value;
    if (Object.is(this.checking.value, value)) return this.checking.input;
    if (value && typeof value === "object" && this.checking.originals.has(value)) {
      return this.checking.originals.get(value);
    }
    return value;
  }

  wrap(
    schema: Schema,
    base: Validator,
    convert: (schema: unknown) => Validator,
    defaultValue: unknown,
  ): Validator {
    const tracksOwn =
      schema.unevaluatedProperties !== undefined || schema.unevaluatedItems !== undefined;
    const patterns = Object.keys(schema.patternProperties ?? {}).map(
      (pattern) => new RegExp(pattern),
    );
    const properties =
      typeof schema.unevaluatedProperties === "object"
        ? convert(schema.unevaluatedProperties)
        : undefined;
    const items =
      typeof schema.unevaluatedItems === "object" ? convert(schema.unevaluatedItems) : undefined;
    if (
      !tracksOwn &&
      !schema.$ref &&
      !schema.$dynamicRef &&
      !schema.anyOf &&
      !schema.oneOf &&
      !schema.allOf &&
      !schema.dependentSchemas &&
      schema.if === undefined &&
      schema.contains === undefined &&
      !schema.properties &&
      !schema.patternProperties &&
      schema.additionalProperties === undefined &&
      schema.items === undefined &&
      schema.prefixItems === undefined
    ) {
      return defaultValue === undefined ? base : base.prefault(defaultValue);
    }

    const run = (propagate: boolean) =>
      z.any().transform((value, ctx) => {
        const previous = this.evaluated;
        const coverage = tracksOwn || propagate ? new Set<string>() : undefined;
        this.evaluated = coverage;
        try {
          const result = base.safeParse(value);
          if (!result.success) {
            for (const issue of result.error.issues) ctx.addIssue({ ...issue });
            return z.NEVER;
          }

          let output = result.data;
          if (coverage && output && typeof output === "object") {
            const array = Array.isArray(output);
            const legacy = Array.isArray(schema.items);
            const prefix = legacy ? schema.items : schema.prefixItems;
            const rest = legacy ? schema.additionalItems : schema.items;
            const rule = array ? schema.unevaluatedItems : schema.unevaluatedProperties;
            for (const [key, item] of Object.entries(output)) {
              if (
                array
                  ? Number(key) < (prefix?.length ?? 0) || rest !== undefined
                  : Object.hasOwn(schema.properties ?? {}, key) ||
                    patterns.some((pattern) => pattern.test(key)) ||
                    schema.additionalProperties !== undefined
              ) {
                coverage.add(key);
              }
              if (rule === undefined || coverage.has(key)) continue;
              coverage.add(key);
              if (rule === true) continue;
              const path = array ? Number(key) : key;
              if (rule === false) {
                ctx.addIssue({
                  code: "custom",
                  path: [path],
                  message: array
                    ? `Unevaluated item at index ${key} is not allowed`
                    : `Unevaluated property '${key}' is not allowed`,
                });
                continue;
              }
              const validated = (array ? items : properties)?.safeParse(item);
              if (!validated) continue;
              if (validated.success && !Object.is(item, validated.data)) {
                if (output === result.data) {
                  output = Array.isArray(result.data)
                    ? [...result.data]
                    : { ...(result.data as Record<string, unknown>) };
                }
                Object.defineProperty(output, key, {
                  value: validated.data,
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
              } else if (!validated.success) {
                for (const issue of validated.error.issues)
                  ctx.addIssue({ ...issue, path: [path, ...issue.path] });
              }
            }
          }
          if (propagate && coverage && ctx.issues.length === 0)
            for (const key of coverage) previous?.add(key);
          return output;
        } finally {
          this.evaluated = previous;
        }
      });

    const withDefault = (validator: Validator) =>
      defaultValue === undefined ? validator : validator.prefault(defaultValue);
    const isolated = withDefault(run(false));
    this.evaluators.set(isolated, withDefault(run(true)));
    return isolated;
  }
}
