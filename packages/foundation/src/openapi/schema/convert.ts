import type { OpenApiVersion } from "../document.ts";
import { z } from "zod";
import { convertArraySchema, stableJson } from "./arrays.ts";
import { validateFormatBounds, validateOpenApiFormat } from "./formats.ts";
import { applyLogicalKeywords, parseConjunction, parseInSequence } from "./logic.ts";
import { SchemaEvaluation } from "./unevaluated.ts";
import { annotationSchemaKeywords, recognizedSchemaKeywords } from "./keywords.ts";
import {
  resolveReferencedSchema,
  resolveSchemaBaseUri,
  type OpenApiRefResolver,
  type ResolvedSchema,
} from "../references.ts";

type ZodTypeAny = z.ZodType;

export type SchemaMode = "request" | "response";

export type OpenApiFormatValidator = (value: string) => boolean;
export type OpenApiFormatValidators = Record<string, OpenApiFormatValidator | false>;

export interface SchemaOptions {
  version?: OpenApiVersion | undefined;
  baseUri?: string | undefined;
  coerce?: boolean;
  mode?: SchemaMode;
  resolveRef?: OpenApiRefResolver;
  strictSchemas?: boolean;
  formatValidators?: OpenApiFormatValidators;
  readOnlyInRequests?: "ignore" | "reject";
  onUnsupportedSchema?: (keywords: string[]) => void;
}

export function allowsOpenApi30Keywords(version: OpenApiVersion | undefined) {
  return version === undefined || version === "3.0";
}

// OpenAPI 3.0 uses booleans to make the corresponding minimum/maximum exclusive.
export function exclusiveBounds(schema: Record<string, any>, version: OpenApiVersion | undefined) {
  function bound(exclusive: unknown, limit: unknown) {
    if (typeof exclusive === "number" && version !== "3.0") return exclusive;
    if (allowsOpenApi30Keywords(version) && exclusive === true && typeof limit === "number")
      return limit;
    return undefined;
  }
  return {
    lower: bound(schema.exclusiveMinimum, schema.minimum),
    upper: bound(schema.exclusiveMaximum, schema.maximum),
  };
}

const warnedUnsupportedSchemas = new WeakSet<object>();

/**
 * Converts the JSON Schema dialects used by OpenAPI 3.x into Zod.
 * The converter keeps a schema cache so recursive component schemas work while
 * resolving only the references reachable from the current route.
 */
export function openApiSchemaToZod(schema: unknown, options: SchemaOptions = {}): ZodTypeAny {
  return createOpenApiSchemaConverter(options)(schema);
}

export function createOpenApiSchemaConverter(options: SchemaOptions) {
  const converter = new SchemaConverter(options);
  return (schema: unknown, baseUri?: string): ZodTypeAny =>
    converter.convert(schema, [], baseUri ?? options.baseUri);
}

type DynamicResource = { schema: Record<string, any>; baseUri: string | undefined };

class SchemaConverter {
  private readonly evaluation = new SchemaEvaluation();
  private readonly parseSubschema = (schema: ZodTypeAny, value: unknown) =>
    this.evaluation.parse(schema, value);
  private readonly recheckSubschema = (
    schema: ZodTypeAny,
    value: unknown,
    input: unknown,
    collectCoverage?: boolean,
  ) => this.evaluation.recheck(schema, value, input, collectCoverage);
  private readonly cache = new WeakMap<object, Map<string, ZodTypeAny>>();
  private readonly schemaIds = new WeakMap<object, number>();
  private unconstrainedSchema: ZodTypeAny | undefined;
  private impossibleSchema: ZodTypeAny | undefined;
  private nextSchemaId = 0;
  private dynamicScope: DynamicResource[] = [];
  private baseUri: string | undefined;

  constructor(private readonly options: SchemaOptions) {}

  convert(
    schema: unknown,
    dynamicScope: DynamicResource[] = this.dynamicScope,
    baseUri: string | undefined = this.baseUri,
    resolved = false,
  ): ZodTypeAny {
    if (schema === false) return (this.impossibleSchema ??= z.never());
    if (schema === null || typeof schema !== "object") {
      return (this.unconstrainedSchema ??= z.any());
    }

    const objectSchema = schema as Record<string, any>;
    const schemaBaseUri = resolved ? baseUri : resolveSchemaBaseUri(objectSchema.$id, baseUri);
    const scopedAnchors =
      objectSchema.$dynamicAnchor &&
      !dynamicScope.some(
        (entry) => entry.schema === objectSchema && entry.baseUri === schemaBaseUri,
      )
        ? [...dynamicScope, { schema: objectSchema, baseUri: schemaBaseUri }]
        : dynamicScope;
    const cacheKey = `${this.scopeKey(scopedAnchors)}|${schemaBaseUri ?? ""}`;
    const schemaCache = this.cache.get(objectSchema) ?? new Map<string, ZodTypeAny>();
    this.cache.set(objectSchema, schemaCache);
    const cached = schemaCache.get(cacheKey);
    if (cached) return cached;

    // A lazy placeholder lets a schema refer back to itself through a component.
    const placeholder = z.lazy(() => schemaCache.get(cacheKey) ?? z.never());
    schemaCache.set(cacheKey, placeholder);
    this.evaluation.link(placeholder, () => schemaCache.get(cacheKey) ?? z.never());

    const previousScope = this.dynamicScope;
    const previousBaseUri = this.baseUri;
    this.dynamicScope = scopedAnchors;
    this.baseUri = schemaBaseUri;
    try {
      let converted: ZodTypeAny;
      if (typeof objectSchema.$ref === "string" || typeof objectSchema.$dynamicRef === "string") {
        converted = this.convertReference(
          objectSchema,
          this.resolveReference(objectSchema, scopedAnchors, schemaBaseUri),
          scopedAnchors,
          schemaBaseUri,
        );
      } else {
        converted = this.convertObject(objectSchema, scopedAnchors, schemaBaseUri);
      }
      schemaCache.set(cacheKey, converted);
      return converted;
    } catch (error) {
      schemaCache.delete(cacheKey);
      throw error;
    } finally {
      this.dynamicScope = previousScope;
      this.baseUri = previousBaseUri;
    }
  }

  private resolveReference(
    schema: Record<string, unknown>,
    scope: DynamicResource[],
    baseUri: string | undefined,
  ): ResolvedSchema | undefined {
    const resolve = this.options.resolveRef;
    if (typeof schema.$ref === "string")
      return resolveReferencedSchema(resolve, schema.$ref, baseUri);
    if (typeof schema.$dynamicRef !== "string") return undefined;

    const target = resolveReferencedSchema(resolve, schema.$dynamicRef, baseUri);
    if (!this.hasNamedFragment(schema.$dynamicRef)) return target;
    const anchor =
      target?.schema && typeof target.schema === "object"
        ? (target.schema as Record<string, unknown>).$dynamicAnchor
        : undefined;
    return typeof anchor === "string"
      ? (scope.find((candidate) => candidate.schema.$dynamicAnchor === anchor) ?? target)
      : target;
  }

  private hasNamedFragment(ref: string): boolean {
    const hash = ref.indexOf("#");
    if (hash < 0 || hash === ref.length - 1) return false;
    let fragment = ref.slice(hash + 1);
    try {
      fragment = decodeURIComponent(fragment);
    } catch {
      return false;
    }
    return !fragment.startsWith("/");
  }

  private hasPropertyFlag(
    schema: unknown,
    flag: "readOnly" | "writeOnly",
    seen = new Set<object>(),
    baseUri = this.baseUri,
    resolved = false,
  ): boolean {
    if (!schema || typeof schema !== "object" || seen.has(schema)) return false;
    seen.add(schema);
    const property = schema as Record<string, unknown>;
    if (property[flag] === true) return true;

    const propertyBaseUri = resolved ? baseUri : resolveSchemaBaseUri(property.$id, baseUri);
    const reference = this.resolveReference(property, this.dynamicScope, propertyBaseUri);
    return (
      (reference !== undefined &&
        this.hasPropertyFlag(reference.schema, flag, seen, reference.baseUri, true)) ||
      (Array.isArray(property.allOf) &&
        property.allOf.some((branch) => this.hasPropertyFlag(branch, flag, seen, propertyBaseUri)))
    );
  }

  private scopeKey(scope: DynamicResource[]): string {
    if (scope.length === 0) return "";
    return JSON.stringify(
      scope.map(({ schema, baseUri }) => {
        let id = this.schemaIds.get(schema);
        if (id === undefined) {
          id = this.nextSchemaId++;
          this.schemaIds.set(schema, id);
        }
        return [id, baseUri];
      }),
    );
  }

  private convertReference(
    schema: Record<string, any>,
    target: ResolvedSchema | undefined,
    dynamicScope: DynamicResource[],
    baseUri: string | undefined,
  ): ZodTypeAny {
    const siblings = { ...schema };
    delete siblings.$ref;
    delete siblings.$dynamicRef;
    const referenced = target
      ? this.convert(target.schema, dynamicScope, target.baseUri, true)
      : this.convert(false);
    const hasAssertions = Object.keys(siblings).some(
      (keyword) => !annotationSchemaKeywords.has(keyword) && !keyword.startsWith("x-"),
    );
    if (!hasAssertions) {
      return this.postProcessSchema(
        schema,
        parseConjunction([referenced], this.parseSubschema, this.recheckSubschema),
        dynamicScope,
        baseUri,
      );
    }
    const siblingSchema = this.convertObject(siblings, dynamicScope, baseUri, false);
    return this.postProcessSchema(
      schema,
      parseConjunction([referenced, siblingSchema], this.parseSubschema, this.recheckSubschema),
      dynamicScope,
      baseUri,
    );
  }

  private convertObject(
    schema: Record<string, any>,
    dynamicScope: DynamicResource[],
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

    if (
      schema.nullable === true &&
      allowsOpenApi30Keywords(this.options.version) &&
      (this.options.version === undefined || schema.type !== undefined) &&
      !isNullSchema(schema)
    )
      result = result.nullable();

    const stages: ZodTypeAny[] = [];
    if (schema.const !== undefined) stages.push(this.enumSchema([schema.const]));
    if (Array.isArray(schema.enum)) stages.push(this.enumSchema(schema.enum));
    if (schema.oneOf) stages.push(this.unionSchema(schema.oneOf, true));
    if (schema.anyOf) stages.push(this.unionSchema(schema.anyOf));
    for (const branch of schema.allOf ?? []) stages.push(this.convert(branch));

    if (stages.length > 0) {
      if (schema.type !== undefined) stages.unshift(result);
      const composed = parseConjunction(stages, this.parseSubschema, this.recheckSubschema);
      // Untyped constraints apply to the value decoded by the typed branches.
      result =
        schema.type === undefined && !(result instanceof z.ZodAny)
          ? parseInSequence([composed, result])
          : composed;
    }

    return postprocess ? this.postProcessSchema(schema, result, dynamicScope, baseUri) : result;
  }

  private postProcessSchema(
    schema: Record<string, any>,
    initial: ZodTypeAny,
    dynamicScope: DynamicResource[],
    baseUri: string | undefined,
  ): ZodTypeAny {
    const convert = (nested: unknown) => this.convert(nested, dynamicScope, baseUri);
    const result = applyLogicalKeywords(
      schema,
      initial,
      convert,
      this.parseSubschema,
      this.recheckSubschema,
      (value) => this.evaluation.submitted(value),
    );
    return this.evaluation.wrap(
      schema,
      result,
      convert,
      this.options.mode === "response" ? undefined : schema.default,
    );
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
        return convertArraySchema(
          schema,
          (nestedSchema) => this.convert(nestedSchema),
          this.evaluation,
        );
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
        schema: convertArraySchema(
          schema,
          (nestedSchema) => this.convert(nestedSchema),
          this.evaluation,
        ),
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
    return z.any().transform((value, ctx) => {
      for (const validator of validators) {
        if (!validator.applies(value)) continue;
        const result = validator.schema.safeParse(value);
        if (result.success) return result.data;
        for (const issue of result.error.issues) ctx.addIssue({ ...issue });
        return z.NEVER;
      }
      return value;
    });
  }

  private typeUnionSchema(schema: Record<string, any>): ZodTypeAny {
    const types = (schema.type as unknown[]).filter((type) => type !== "null");
    const schemas = types.map((type) => this.typeSchema({ ...schema, type }));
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
      const overrides = this.options.formatValidators;
      const override =
        overrides && Object.hasOwn(overrides, format) ? overrides[format] : undefined;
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
    if (schema.format === "binary" && this.options.mode === "request") {
      // Multipart files include the original bytes and part metadata.
      return z.union([
        z.instanceof(Buffer),
        z.object({
          filename: z.string(),
          contentType: z.string().optional(),
          data: z.instanceof(Buffer),
        }),
        stringSchema,
      ]);
    }
    return z.preprocess(
      (value) => (value === undefined || value === null ? value : String(value)),
      stringSchema,
    );
  }

  private numberSchema(schema: Record<string, any>, integer: boolean): ZodTypeAny {
    let numberSchema: any = z.number();
    const format = schema.format;
    const minimum = schema.minimum;
    const maximum = schema.maximum;
    const { lower, upper } = exclusiveBounds(schema, this.options.version);
    if (typeof minimum === "number") numberSchema = numberSchema.min(minimum);
    if (typeof maximum === "number") numberSchema = numberSchema.max(maximum);
    if (lower !== undefined) numberSchema = numberSchema.gt(lower);
    if (upper !== undefined) numberSchema = numberSchema.lt(upper);

    if (schema.multipleOf !== undefined) numberSchema = numberSchema.multipleOf(schema.multipleOf);
    if (format === "int32") {
      numberSchema = numberSchema.int().min(-2147483648).max(2147483647);
    } else if (format === "int64") {
      numberSchema = numberSchema.min(-(2 ** 63)).lt(2 ** 63);
    }
    if (integer || format === "int64") {
      numberSchema = numberSchema.refine(Number.isInteger, "Expected an integer");
    }
    if (!this.options.coerce) return numberSchema;
    return z.preprocess((value, ctx) => {
      if (typeof value !== "string" || value.trim() === "") return value;
      const number = Number(value);
      if (format === "int64" && !Number.isNaN(number)) {
        const exact = /^[+-]?\d+$/.test(value.trim())
          ? Number.isInteger(number) && BigInt(value) === BigInt(number)
          : false;
        if (!exact) {
          ctx.addIssue({
            code: "custom",
            message: "Expected an int64 decimal representable as a number",
            params: { wireValue: "int64" },
          });
          return z.NEVER;
        }
      }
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
      if (this.options.mode === "request" && this.hasPropertyFlag(property, "readOnly")) {
        required.delete(name);
        shape[name] =
          this.options.readOnlyInRequests === "reject"
            ? z
                .never({ error: `Read-only property '${name}' is not allowed in requests` })
                .optional()
            : z.unknown().optional();
        continue;
      }
      if (this.options.mode === "response" && this.hasPropertyFlag(property, "writeOnly")) {
        required.delete(name);
        continue;
      }

      let propertySchema = this.convert(property);
      if (!required.has(name)) propertySchema = propertySchema.optional();
      shape[name] = propertySchema;
    }

    // Preserve unknown keys for the additionalProperties and patternProperties checks below.
    let objectSchema: ZodTypeAny = z.looseObject(shape);
    const additionalProperties = schema.additionalProperties;

    if (
      schema.patternProperties ||
      additionalProperties === false ||
      (additionalProperties && typeof additionalProperties === "object")
    ) {
      const patterns = Object.entries(schema.patternProperties ?? {}).map(
        ([pattern, propertySchema]) => [new RegExp(pattern), this.convert(propertySchema)] as const,
      );
      const additional =
        additionalProperties && typeof additionalProperties === "object"
          ? this.convert(additionalProperties)
          : undefined;
      const base = objectSchema;
      objectSchema = z.any().transform((input, ctx) => {
        const parsed = base.safeParse(input);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
          return z.NEVER;
        }
        const value = parsed.data as Record<string, unknown>;
        const raw = input as Record<string, unknown>;
        for (const [key, item] of Object.entries(value)) {
          const matching = patterns
            .filter(([pattern]) => pattern.test(key))
            .map(([, validator]) => validator);
          const declared = Object.hasOwn(shape, key);
          if (matching.length === 0 && !declared) {
            if (additionalProperties === false) {
              ctx.addIssue({
                code: "unrecognized_keys",
                input: value,
                keys: [key],
                path: [key],
                message: `Unrecognized key: ${key}`,
              });
            }
            if (additional) matching.push(additional);
          }
          if (matching.length === 0) continue;
          // Include the declared property's conversion when it also matches a pattern.
          const validators = declared ? [shape[key]!, ...matching] : matching;
          const result = parseConjunction(validators, (validator, value) =>
            validator.safeParse(value),
          ).safeParse(Object.hasOwn(raw, key) ? raw[key] : item);
          if (result.success) {
            value[key] = result.data;
          } else {
            for (const issue of result.error.issues)
              ctx.addIssue({ ...issue, path: [key, ...issue.path] });
          }
        }
        return value;
      });
    }

    if (
      required.size === 0 &&
      schema.minProperties === undefined &&
      schema.maxProperties === undefined
    )
      return objectSchema;

    const base = objectSchema;
    return z.any().transform((input, ctx) => {
      const result = base.safeParse(input);
      if (!result.success) {
        for (const issue of result.error.issues) ctx.addIssue({ ...issue });
        return z.NEVER;
      }

      const original = this.evaluation.submitted(input);
      const submitted = (original && typeof original === "object" ? original : input) as Record<
        string,
        unknown
      >;
      for (const name of required) {
        if (Object.hasOwn(submitted, name) && submitted[name] !== undefined) continue;
        ctx.addIssue({ code: "custom", path: [name], message: `Property '${name}' is required` });
      }
      const count = Object.keys(submitted).length;
      if (schema.minProperties !== undefined && count < schema.minProperties) {
        ctx.addIssue({
          code: "too_small",
          input: submitted,
          minimum: schema.minProperties,
          inclusive: true,
          origin: "object",
          message: "Too few properties",
        });
      }
      if (schema.maxProperties !== undefined && count > schema.maxProperties) {
        ctx.addIssue({
          code: "too_big",
          input: submitted,
          maximum: schema.maxProperties,
          inclusive: true,
          origin: "object",
          message: "Too many properties",
        });
      }
      return result.data;
    });
  }

  private enumSchema(values: unknown[]): ZodTypeAny {
    if (values.length === 0) return z.never();
    const schemas = values.map((value) => {
      if (value && typeof value === "object") {
        const expected = stableJson(value);
        return z.any().refine((input) => stableJson(input) === expected, `Expected ${expected}`);
      }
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

  private unionSchema(schemas: unknown[], exclusive = false): ZodTypeAny {
    const converted = schemas.map((schema) => this.convert(schema));
    if (converted.length === 0) return z.never();
    if (converted.length === 1) {
      return parseConjunction(converted, this.parseSubschema, this.recheckSubschema);
    }
    const union = this.unionSchemas(converted);
    return z.any().transform((value, ctx) => {
      if (exclusive || this.evaluation.tracking) {
        const results = converted.map((schema) => this.parseSubschema(schema, value));
        const matches = results.filter((result) => result.success);
        if (matches.length > 0 && (!exclusive || matches.length === 1)) return matches[0]!.data;
        if (matches.length > 1) {
          ctx.addIssue({ code: "custom", message: "Value must match exactly one schema" });
        } else {
          ctx.addIssue({
            code: "invalid_union",
            input: value,
            errors: results.map((result) => result.error?.issues ?? []),
            message: "Value must match one schema",
          });
        }
        return z.NEVER;
      }
      const result = union.safeParse(value);
      if (result.success) return result.data;
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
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
