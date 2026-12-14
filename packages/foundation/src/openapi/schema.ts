import { z } from "zod";
import { convertArraySchema } from "./schema-arrays.ts";
import { validateFormatBounds, validateOpenApiFormat } from "./schema-formats.ts";
import { applyLogicalKeywords } from "./schema-logic.ts";
import { applyUnevaluatedKeywords } from "./schema-unevaluated.ts";
import { annotationSchemaKeywords, recognizedSchemaKeywords } from "./schema-keywords.ts";

type ZodTypeAny = z.ZodType;

export type SchemaMode = "request" | "response";

export type OpenApiFormatValidator = (value: string) => boolean;
export type OpenApiFormatValidators = Record<string, OpenApiFormatValidator | false>;

export interface SchemaOptions {
  coerce?: boolean;
  mode?: SchemaMode;
  resolveRef?: (ref: string, baseUri?: string) => unknown;
  strictSchemas?: boolean;
  formatValidators?: OpenApiFormatValidators;
  readOnlyInRequests?: "ignore" | "reject";
  onUnsupportedSchema?: (keywords: string[]) => void;
}

const warnedUnsupportedSchemas = new WeakSet<object>();

/**
 * Converts the JSON Schema dialects used by OpenAPI 3.0 and 3.1 into Zod.
 * The converter keeps a schema cache so recursive component schemas work while
 * resolving only the references reachable from the current route.
 */
export function openApiSchemaToZod(schema: unknown, options: SchemaOptions = {}): ZodTypeAny {
  return createOpenApiSchemaConverter(options)(schema);
}

export function createOpenApiSchemaConverter(options: SchemaOptions) {
  const converter = new SchemaConverter(options);
  return (schema: unknown, baseUri?: string): ZodTypeAny => converter.convert(schema, [], baseUri);
}

class SchemaConverter {
  private readonly cache = new WeakMap<object, Map<string, ZodTypeAny>>();
  private readonly schemaIds = new WeakMap<object, number>();
  private nextSchemaId = 0;
  private dynamicScope: object[] = [];
  private baseUri: string | undefined;

  constructor(private readonly options: SchemaOptions) {}

  convert(
    schema: unknown,
    dynamicScope: object[] = this.dynamicScope,
    baseUri: string | undefined = this.baseUri,
  ): ZodTypeAny {
    if (schema === true || schema === undefined || schema === null) return z.any();
    if (schema === false) return z.never();
    if (typeof schema !== "object") return z.any();

    const objectSchema = schema as Record<string, any>;
    const schemaBaseUri = resolveSchemaBaseUri(objectSchema.$id, baseUri);
    const scopedAnchors =
      objectSchema.$dynamicAnchor && !dynamicScope.includes(objectSchema)
        ? [...dynamicScope, objectSchema]
        : dynamicScope;
    const cacheKey = `${this.scopeKey(scopedAnchors)}|${schemaBaseUri ?? ""}`;
    const schemaCache = this.cache.get(objectSchema) ?? new Map<string, ZodTypeAny>();
    this.cache.set(objectSchema, schemaCache);
    const cached = schemaCache.get(cacheKey);
    if (cached) return cached;

    // A lazy placeholder lets a schema refer back to itself through a component.
    const placeholder = z.lazy(() => schemaCache.get(cacheKey) ?? z.never());
    schemaCache.set(cacheKey, placeholder);

    const previousScope = this.dynamicScope;
    const previousBaseUri = this.baseUri;
    this.dynamicScope = scopedAnchors;
    this.baseUri = schemaBaseUri;
    try {
      let converted: ZodTypeAny;
      if (typeof objectSchema.$ref === "string" || typeof objectSchema.$dynamicRef === "string") {
        converted = this.convertReference(
          objectSchema,
          this.resolveReference(objectSchema, scopedAnchors, schemaBaseUri) ?? false,
          scopedAnchors,
          schemaBaseUri,
        );
      } else {
        converted = this.convertObject(objectSchema, scopedAnchors, schemaBaseUri);
      }
      schemaCache.set(cacheKey, converted);
      return converted;
    } finally {
      this.dynamicScope = previousScope;
      this.baseUri = previousBaseUri;
    }
  }

  private resolveReference(
    schema: Record<string, unknown>,
    scope: object[],
    baseUri: string | undefined,
  ): unknown {
    if (typeof schema.$ref === "string") return this.options.resolveRef?.(schema.$ref, baseUri);
    if (typeof schema.$dynamicRef !== "string") return undefined;

    const target = this.options.resolveRef?.(schema.$dynamicRef, baseUri);
    const anchor =
      target && typeof target === "object"
        ? (target as Record<string, unknown>).$dynamicAnchor
        : undefined;
    return typeof anchor === "string"
      ? (scope.find(
          (candidate) => (candidate as Record<string, unknown>).$dynamicAnchor === anchor,
        ) ?? target)
      : target;
  }

  private isReadOnlyProperty(
    schema: unknown,
    seen = new Set<object>(),
    baseUri = this.baseUri,
  ): boolean {
    if (!schema || typeof schema !== "object" || seen.has(schema)) return false;
    seen.add(schema);
    const property = schema as Record<string, unknown>;
    if (property.readOnly === true) return true;

    const propertyBaseUri = resolveSchemaBaseUri(property.$id, baseUri);
    return (
      this.isReadOnlyProperty(
        this.resolveReference(property, this.dynamicScope, propertyBaseUri),
        seen,
        propertyBaseUri,
      ) ||
      (Array.isArray(property.allOf) &&
        property.allOf.some((branch) => this.isReadOnlyProperty(branch, seen, propertyBaseUri)))
    );
  }

  private scopeKey(scope: object[]): string {
    return scope
      .map((schema) => {
        let id = this.schemaIds.get(schema);
        if (id === undefined) {
          id = this.nextSchemaId++;
          this.schemaIds.set(schema, id);
        }
        return id;
      })
      .join(",");
  }

  private convertReference(
    schema: Record<string, any>,
    target: unknown,
    dynamicScope: object[],
    baseUri: string | undefined,
  ): ZodTypeAny {
    const siblings = { ...schema };
    delete siblings.$ref;
    delete siblings.$dynamicRef;
    const referenced = this.convert(target, dynamicScope, baseUri);
    const hasAssertions = Object.keys(siblings).some(
      (keyword) => !annotationSchemaKeywords.has(keyword) && !keyword.startsWith("x-"),
    );
    if (!hasAssertions) {
      return this.postProcessSchema(schema, referenced, dynamicScope, baseUri);
    }
    const siblingSchema = this.convertObject(siblings, dynamicScope, baseUri, false);
    return this.postProcessSchema(
      schema,
      z.intersection(referenced, siblingSchema),
      dynamicScope,
      baseUri,
    );
  }

  private convertObject(
    schema: Record<string, any>,
    dynamicScope: object[],
    baseUri: string | undefined,
    postprocess = true,
  ): ZodTypeAny {
    const unsupportedKeywords = Object.keys(schema).filter(
      (keyword) => !recognizedSchemaKeywords.has(keyword) && !keyword.startsWith("x-"),
    );
    if (unsupportedKeywords.length > 0) {
      if (this.options.strictSchemas) return z.never();
      if (!warnedUnsupportedSchemas.has(schema)) {
        warnedUnsupportedSchemas.add(schema);
        if (this.options.onUnsupportedSchema) {
          this.options.onUnsupportedSchema(unsupportedKeywords);
        } else {
          console.warn(
            `[OpenAPI] Runtime validation does not enforce schema keyword(s): ${unsupportedKeywords.join(", ")}`,
          );
        }
      }
    }

    let result = Array.isArray(schema.type)
      ? this.typeUnionSchema(schema)
      : this.typeSchema(schema);

    if (schema.const !== undefined) {
      result = z.intersection(result, z.literal(schema.const as string | number | boolean | null));
    }
    if (Array.isArray(schema.enum)) {
      result = z.intersection(result, this.enumSchema(schema.enum));
    }
    if (schema.oneOf) result = z.intersection(result, this.oneOfSchema(schema.oneOf));
    if (schema.anyOf) result = z.intersection(result, this.unionSchema(schema.anyOf));
    if (schema.allOf) result = z.intersection(result, this.allOfSchema(schema.allOf));

    return postprocess ? this.postProcessSchema(schema, result, dynamicScope, baseUri) : result;
  }

  private postProcessSchema(
    schema: Record<string, any>,
    initial: ZodTypeAny,
    dynamicScope: object[],
    baseUri: string | undefined,
  ): ZodTypeAny {
    let result = applyLogicalKeywords(schema, initial, (nestedSchema) =>
      this.convert(nestedSchema, dynamicScope, baseUri),
    );
    result = applyUnevaluatedKeywords(
      schema,
      result,
      (nestedSchema) => this.convert(nestedSchema, dynamicScope, baseUri),
      this.options.resolveRef
        ? (ref, refBaseUri) => this.options.resolveRef?.(ref, refBaseUri ?? baseUri)
        : undefined,
    );
    if (schema.nullable === true && !isNullSchema(schema)) {
      result = result.nullable();
    }

    if (schema.default !== undefined && this.options.mode !== "response") {
      result = result.default(schema.default);
    }

    return result;
  }

  private typeSchema(schema: Record<string, any>): ZodTypeAny {
    switch (schema.type) {
      case "null":
        return z.null();
      case "string":
        return this.stringSchema(schema);
      case "number":
        return this.numberSchema(schema, false);
      case "integer":
        return this.numberSchema(schema, true);
      case "boolean":
        return this.booleanSchema();
      case "array":
        return convertArraySchema(schema, (nestedSchema) => this.convert(nestedSchema));
      case "object":
        return this.objectSchema(schema);
      default:
        return this.untypedSchema(schema);
    }
  }

  private untypedSchema(schema: Record<string, any>): ZodTypeAny {
    const validators: Array<{
      applies: (value: unknown) => boolean;
      schema: ZodTypeAny;
    }> = [];

    if (
      schema.minLength !== undefined ||
      schema.maxLength !== undefined ||
      schema.pattern !== undefined ||
      schema.format !== undefined
    ) {
      validators.push({
        applies: (value) => typeof value === "string",
        schema: this.stringSchema(schema),
      });
    }
    if (
      schema.minimum !== undefined ||
      schema.maximum !== undefined ||
      schema.exclusiveMinimum !== undefined ||
      schema.exclusiveMaximum !== undefined ||
      schema.multipleOf !== undefined ||
      schema.format === "int32" ||
      schema.format === "int64"
    ) {
      validators.push({
        applies: (value) => typeof value === "number",
        schema: this.numberSchema(schema, false),
      });
    }
    if (
      schema.items !== undefined ||
      schema.prefixItems !== undefined ||
      schema.minItems !== undefined ||
      schema.maxItems !== undefined ||
      schema.uniqueItems !== undefined ||
      schema.contains !== undefined
    ) {
      validators.push({
        applies: Array.isArray,
        schema: convertArraySchema(schema, (nestedSchema) => this.convert(nestedSchema)),
      });
    }
    if (
      schema.properties ||
      schema.patternProperties ||
      schema.additionalProperties !== undefined ||
      schema.required ||
      schema.minProperties !== undefined ||
      schema.maxProperties !== undefined
    ) {
      validators.push({
        applies: (value) => Boolean(value && typeof value === "object" && !Array.isArray(value)),
        schema: this.objectSchema(schema),
      });
    }

    if (validators.length === 0) return z.any();
    return z.any().superRefine((value, ctx) => {
      for (const validator of validators) {
        if (!validator.applies(value)) continue;
        const result = validator.schema.safeParse(value);
        if (!result.success) {
          for (const issue of result.error.issues) ctx.addIssue({ ...issue });
        }
      }
    });
  }

  private typeUnionSchema(schema: Record<string, any>): ZodTypeAny {
    const types = (schema.type as unknown[]).filter((type) => type !== "null");
    const schemas = types.map((type) => this.convert({ ...schema, type }));
    let result = this.unionSchemas(schemas);
    if ((schema.type as unknown[]).includes("null")) result = result.nullable();
    return result;
  }

  private stringSchema(schema: Record<string, any>): ZodTypeAny {
    let stringSchema: any = z.string();

    if (schema.minLength !== undefined) stringSchema = stringSchema.min(schema.minLength);
    if (schema.maxLength !== undefined) stringSchema = stringSchema.max(schema.maxLength);
    if (schema.pattern) stringSchema = stringSchema.regex(new RegExp(schema.pattern));

    if (typeof schema.format === "string") {
      const format = schema.format;
      const override = this.options.formatValidators?.[format];
      const validator = (value: string) => {
        const formatValid =
          override === false
            ? true
            : override
              ? override(value)
              : validateOpenApiFormat(format, value) !== false;
        return formatValid && validateFormatBounds(format, value, schema);
      };
      stringSchema = stringSchema.refine(validator, `Invalid ${format}`);
    }

    if (!this.options.coerce) return stringSchema;
    return z.preprocess(
      (value) => (value === undefined || value === null ? value : String(value)),
      stringSchema,
    );
  }

  private numberSchema(schema: Record<string, any>, integer: boolean): ZodTypeAny {
    let numberSchema: any = integer ? z.number().int() : z.number();
    const minimum = schema.minimum;
    const maximum = schema.maximum;
    const exclusiveMinimum = schema.exclusiveMinimum;
    const exclusiveMaximum = schema.exclusiveMaximum;

    if (typeof exclusiveMinimum === "number") numberSchema = numberSchema.gt(exclusiveMinimum);
    else if (exclusiveMinimum === true && minimum !== undefined)
      numberSchema = numberSchema.gt(minimum);
    else if (minimum !== undefined) numberSchema = numberSchema.min(minimum);

    if (typeof exclusiveMaximum === "number") numberSchema = numberSchema.lt(exclusiveMaximum);
    else if (exclusiveMaximum === true && maximum !== undefined)
      numberSchema = numberSchema.lt(maximum);
    else if (maximum !== undefined) numberSchema = numberSchema.max(maximum);

    if (schema.multipleOf !== undefined) numberSchema = numberSchema.multipleOf(schema.multipleOf);
    if (schema.format === "int32") {
      numberSchema = numberSchema.int().min(-2147483648).max(2147483647);
    } else if (schema.format === "int64") {
      numberSchema = numberSchema
        .int()
        .min(-(2 ** 63))
        .lt(2 ** 63);
    }
    if (!this.options.coerce) return numberSchema;
    return z.preprocess((value) => {
      if (typeof value !== "string" || value.trim() === "") return value;
      const number = Number(value);
      return Number.isNaN(number) ? value : number;
    }, numberSchema);
  }

  private booleanSchema(): ZodTypeAny {
    const booleanSchema = z.boolean();
    if (!this.options.coerce) return booleanSchema;
    return z.preprocess((value) => {
      if (value === "true" || value === "1") return true;
      if (value === "false" || value === "0") return false;
      return value;
    }, booleanSchema);
  }

  private objectSchema(schema: Record<string, any>): ZodTypeAny {
    const required = new Set<string>(schema.required ?? []);
    const shape: Record<string, ZodTypeAny> = {};

    for (const [name, propertyValue] of Object.entries(schema.properties ?? {})) {
      const property = propertyValue as Record<string, any>;
      if (this.options.mode === "request" && this.isReadOnlyProperty(property)) {
        required.delete(name);
        shape[name] =
          this.options.readOnlyInRequests === "reject"
            ? z
                .never({ error: `Read-only property '${name}' is not allowed in requests` })
                .optional()
            : z.unknown().optional();
        continue;
      }
      if (this.options.mode === "response" && property?.writeOnly) {
        required.delete(name);
        continue;
      }

      let propertySchema = this.convert(property);
      if (!required.has(name)) propertySchema = propertySchema.optional();
      shape[name] = propertySchema;
    }

    let objectSchema: any = z.object(shape);
    const additionalProperties = schema.additionalProperties;

    // Preserve unknown keys here; additionalProperties and patternProperties
    // need to be evaluated together below rather than by Zod's strict mode.
    objectSchema = objectSchema.passthrough();

    if (
      schema.patternProperties ||
      additionalProperties === false ||
      (additionalProperties && typeof additionalProperties === "object")
    ) {
      objectSchema = objectSchema.superRefine(
        (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
          const patterns = Object.entries(schema.patternProperties ?? {}).map(
            ([pattern, propertySchema]) =>
              [new RegExp(pattern), this.convert(propertySchema)] as const,
          );

          for (const [key, item] of Object.entries(value)) {
            if (key in shape) continue;
            const matchingPatterns = patterns.filter(([pattern]) => pattern.test(key));
            for (const [, validator] of matchingPatterns) {
              const result = validator.safeParse(item);
              if (!result.success) {
                for (const issue of result.error.issues) {
                  ctx.addIssue({ ...issue, path: [key, ...issue.path] });
                }
              }
            }

            if (matchingPatterns.length > 0) continue;
            if (additionalProperties === false) {
              ctx.addIssue({
                code: "unrecognized_keys",
                input: value,
                keys: [key],
                path: [key],
                message: `Unrecognized key: ${key}`,
              });
            } else if (additionalProperties && typeof additionalProperties === "object") {
              const result = this.convert(additionalProperties).safeParse(item);
              if (!result.success) {
                for (const issue of result.error.issues) {
                  ctx.addIssue({ ...issue, path: [key, ...issue.path] });
                }
              }
            }
          }
        },
      );
    }

    if (required.size > 0) {
      objectSchema = objectSchema.superRefine(
        (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
          for (const name of required) {
            // Some Zod 4 versions materialize missing object fields as undefined.
            if (Object.hasOwn(value, name) && value[name] !== undefined) continue;
            ctx.addIssue({
              code: "custom",
              path: [name],
              message: `Property '${name}' is required`,
            });
          }
        },
      );
    }

    if (schema.minProperties !== undefined || schema.maxProperties !== undefined) {
      objectSchema = objectSchema.superRefine(
        (value: Record<string, unknown>, ctx: z.RefinementCtx) => {
          const count = Object.keys(value).length;
          if (schema.minProperties !== undefined && count < schema.minProperties) {
            ctx.addIssue({
              code: "too_small",
              input: value,
              minimum: schema.minProperties,
              inclusive: true,
              origin: "object",
              message: "Too few properties",
            });
          }
          if (schema.maxProperties !== undefined && count > schema.maxProperties) {
            ctx.addIssue({
              code: "too_big",
              input: value,
              maximum: schema.maxProperties,
              inclusive: true,
              origin: "object",
              message: "Too many properties",
            });
          }
        },
      );
    }

    return objectSchema;
  }

  private enumSchema(values: unknown[]): ZodTypeAny {
    if (values.length === 0) return z.never();
    const schemas = values.map((value) => {
      const literal = z.literal(value as any);
      if (!this.options.coerce || (typeof value !== "number" && typeof value !== "boolean")) {
        return literal;
      }
      return z.preprocess((input) => {
        if (typeof input !== "string") return input;
        if (typeof value === "boolean") {
          if (input === "true" || input === "1") return true;
          if (input === "false" || input === "0") return false;
          return input;
        }
        if (input.trim() === "") return input;
        const number = Number(input);
        return Number.isNaN(number) ? input : number;
      }, literal);
    });
    return this.unionSchemas(schemas);
  }

  private allOfSchema(schemas: unknown[]): ZodTypeAny {
    const converted = schemas.map((schema) => this.convert(schema));
    if (converted.length === 0) return z.any();
    return converted.slice(1).reduce((left, right) => z.intersection(left, right), converted[0]);
  }

  private unionSchema(schemas: unknown[]): ZodTypeAny {
    return this.unionSchemas(schemas.map((schema) => this.convert(schema)));
  }

  private oneOfSchema(schemas: unknown[]): ZodTypeAny {
    const converted = schemas.map((schema) => this.convert(schema));
    if (converted.length <= 1) return converted[0] ?? z.never();

    return z.any().superRefine((value, ctx) => {
      const matches = converted.filter((schema) => schema.safeParse(value).success).length;
      if (matches !== 1) {
        ctx.addIssue({
          code: "custom",
          message:
            matches === 0 ? "Value must match one schema" : "Value must match exactly one schema",
        });
      }
    });
  }

  private unionSchemas(schemas: ZodTypeAny[]): ZodTypeAny {
    if (schemas.length === 0) return z.never();
    if (schemas.length === 1) return schemas[0];
    return z.union(schemas as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]);
  }
}

function isNullSchema(schema: Record<string, any>): boolean {
  return schema.type === "null" || (Array.isArray(schema.type) && schema.type.includes("null"));
}

function resolveSchemaBaseUri(id: unknown, baseUri: string | undefined): string | undefined {
  if (typeof id !== "string") return baseUri;
  try {
    return new URL(id, baseUri ?? "https://simulator.invalid/openapi-root").href;
  } catch {
    return baseUri;
  }
}
