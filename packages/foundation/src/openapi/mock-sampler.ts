import { Faker, base, en } from "@faker-js/faker";
import RandExp from "randexp";
import {
  resolveReferencedSchema,
  resolveSchemaBaseUri,
  type OpenApiRefResolver,
} from "./references.ts";
import {
  allowsOpenApi30Keywords,
  exclusiveBounds,
  type createOpenApiSchemaConverter,
  type SchemaOptions,
} from "./schema/convert.ts";

const skipSample = Symbol("skip sample");
const maxMockAttempts = 8;

export function createMockFaker(): Faker {
  const faker = new Faker({ locale: [en, base] });
  faker.seed(0);
  faker.setDefaultRefDate("2025-01-01T00:00:00.000Z");
  return faker;
}

export type PathParams = Readonly<Record<string, unknown>>;
type PersonNames = { firstName?: string; lastName?: string };

export type MockSchemaOptions = Pick<
  SchemaOptions,
  "formatValidators" | "strictSchemas" | "version" | "baseUri"
>;

interface SamplingContext {
  version: SchemaOptions["version"];
  faker: Faker;
  personNames: PersonNames;
  convert: ReturnType<typeof createOpenApiSchemaConverter>;
  hints: WeakMap<object, Map<string | undefined, unknown>>;
  resolveRef: OpenApiRefResolver;
  depth: number;
  baseUri?: string | undefined;
  refs: Set<string>;
  useExamplesAndDefaults: boolean;
  propertyName?: string;
}

export function createSchemaSampler(
  faker: Faker,
  schema: unknown,
  resolveRef: SamplingContext["resolveRef"],
  convert: SamplingContext["convert"],
  options: MockSchemaOptions & { useExamplesAndDefaults: boolean },
) {
  const validator = convert(schema);

  const context: SamplingContext = {
    faker,
    personNames: {},
    version: options.version,
    baseUri: options.baseUri,
    convert,
    hints: new WeakMap(),
    resolveRef,
    depth: 0,
    refs: new Set(),
    useExamplesAndDefaults: options.useExamplesAndDefaults,
  };

  const samples = new Map<string, { value: unknown } | Error>();
  function sample(params: PathParams) {
    const key = JSON.stringify(
      Object.keys(params)
        .sort()
        .map((name) => [name, params[name]]),
    );
    let sample = samples.get(key);
    if (sample === undefined) {
      try {
        sample = {
          value: generateValidatedSample(schema, validator, context, personNamesFromParams(params)),
        };
      } catch (error) {
        sample = error instanceof Error ? error : new Error(String(error));
      }
      samples.set(key, sample);
    }
    if (sample instanceof Error) throw sample;
    return sample.value;
  }

  return {
    example: () =>
      schema && typeof schema === "object" ? validatedHint(schema, context) : undefined,
    sample,
  };
}

function generateValidatedSample(
  schema: unknown,
  validator: ReturnType<SamplingContext["convert"]>,
  context: SamplingContext,
  personNames: PersonNames,
): unknown {
  let lastError: string | undefined;
  for (let attempt = 0; attempt < maxMockAttempts; attempt += 1) {
    const candidate = generate(
      schema,
      {
        ...context,
        personNames: attempt < maxMockAttempts - 1 ? personNames : {},
        useExamplesAndDefaults: context.useExamplesAndDefaults && attempt === 0,
      },
      false,
    );
    const parsed = validator.safeParse(candidate);
    if (parsed.success) return parsed.data;
    lastError = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
  }

  throw new Error(
    `Unable to generate a valid mock after ${maxMockAttempts} attempts${lastError ? `: ${lastError}` : ""}`,
  );
}

function personNamesFromParams(params: PathParams): PersonNames {
  const names: PersonNames = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "string" || value.length === 0) continue;
    const name = key.replace(/[-_]/g, "").toLowerCase();
    if (name === "firstname" || name === "givenname") names.firstName = value;
    if (name === "lastname" || name === "familyname") names.lastName = value;
  }
  return names;
}

function* referencedSchemas(
  schema: unknown,
  resolveRef: SamplingContext["resolveRef"],
  baseUri?: string,
): Iterable<{ schema: Record<string, any>; baseUri: string | undefined }> {
  const seen = new Set<object>();
  if (schema && typeof schema === "object") {
    baseUri = resolveSchemaBaseUri((schema as Record<string, unknown>).$id, baseUri);
  }
  while (schema && typeof schema === "object" && !seen.has(schema)) {
    seen.add(schema);
    const current = schema as Record<string, any>;
    yield { schema: current, baseUri };

    const ref = current.$ref ?? current.$dynamicRef;
    if (typeof ref !== "string") break;
    const target = resolveReferencedSchema(resolveRef, ref, baseUri);
    schema = target?.schema;
    baseUri = target?.baseUri;
  }
}

function validatedHint(schema: Record<string, any>, context: SamplingContext): unknown {
  const { baseUri, convert, hints, resolveRef } = context;
  const byBaseUri = hints.get(schema) ?? new Map<string | undefined, unknown>();
  if (byBaseUri.has(baseUri)) return byBaseUri.get(baseUri);

  let validHint: unknown;
  for (const { schema: source } of referencedSchemas(schema, resolveRef, baseUri)) {
    const examples = Array.isArray(source.examples) ? source.examples : [];
    validHint = [...examples, source.example, source.default].find(
      (candidate) =>
        candidate !== undefined && convert(schema, baseUri).safeParse(candidate).success,
    );
    if (validHint !== undefined) break;
  }
  byBaseUri.set(baseUri, validHint);
  hints.set(schema, byBaseUri);
  return validHint;
}

function generate(schema: any, context: SamplingContext, checkHints = true): unknown {
  if (schema === false) return null;
  if (schema === true || !schema || typeof schema !== "object") return {};
  if (context.depth > 12) return fallbackForType(inferType(schema));

  const baseUri = resolveSchemaBaseUri(schema.$id, context.baseUri);
  const scoped = { ...context, depth: context.depth + 1, baseUri };
  const { faker } = context;

  if (checkHints && context.useExamplesAndDefaults) {
    const hint = validatedHint(schema, context);
    if (hint !== undefined) return hint;
  }

  if (typeof schema.$ref === "string" || typeof schema.$dynamicRef === "string") {
    const ref = schema.$ref ?? schema.$dynamicRef;
    if (scoped.refs.has(ref) && scoped.depth > 4) return skipSample;
    const target = resolveReferencedSchema(context.resolveRef, ref, baseUri);
    if (!target) return {};
    if (target.schema === false) return null;
    const siblings = { ...schema };
    delete siblings.$ref;
    delete siblings.$dynamicRef;
    const merged = mergeSchemas(target.schema, rebaseSchemaReferences(siblings, baseUri));
    delete merged.$id;
    return generate(
      merged,
      {
        ...scoped,
        baseUri: target.baseUri,
        refs: new Set([...scoped.refs, ref]),
      },
      false,
    );
  }

  if (schema.nullable === true && allowsOpenApi30Keywords(context.version))
    return generateUnion(schema, "nullable", context, scoped);
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const validator = context.convert(schema, context.baseUri);
    const values = faker.helpers.shuffle(schema.enum);
    for (const value of values) {
      if (validator.safeParse(value).success) return value;
    }
    return values[0];
  }

  if (Array.isArray(schema.allOf)) {
    const composed = schema.allOf.reduce(
      (merged: unknown, part: unknown) => mergeSchemas(merged, part),
      schema,
    );
    delete composed.allOf;
    return generate(composed, scoped);
  }
  for (const keyword of ["oneOf", "anyOf", "type"] as const) {
    if (Array.isArray(schema[keyword]) && schema[keyword].length > 0) {
      return generateUnion(schema, keyword, context, scoped);
    }
  }

  switch (inferType(schema)) {
    case "object":
      return generateObject(schema, scoped);
    case "array":
      return generateArray(schema, scoped);
    case "string":
      return generateString(schema, context);
    case "integer":
      return generateNumber(context, schema, true);
    case "number":
      return generateNumber(context, schema, false);
    case "boolean":
      return faker.datatype.boolean();
    case "null":
      return null;
    default:
      return {};
  }
}

function generateUnion(
  schema: Record<string, any>,
  keyword: "oneOf" | "anyOf" | "type" | "nullable",
  context: SamplingContext,
  scoped: SamplingContext,
): unknown {
  const siblings = { ...schema };
  delete siblings[keyword];
  delete siblings.$id;
  const branches: unknown[] =
    keyword === "nullable"
      ? [{}]
      : keyword === "type"
        ? schema.type.map((type: unknown) => ({ type }))
        : schema[keyword];
  const validator = context.convert(schema, context.baseUri);
  const tried = new Set<unknown>();
  let lastCandidate = fallbackForType(inferType(schema));

  for (const branch of branches) {
    if (branch === false) continue;
    let finite = false;
    for (const { schema: source } of referencedSchemas(branch, scoped.resolveRef, scoped.baseUri)) {
      const values = source.const !== undefined ? [source.const] : source.enum;
      if (Array.isArray(values)) {
        finite = true;
        for (const value of values) {
          if (value === null || tried.has(value)) continue;
          tried.add(value);
          lastCandidate = value;
          if (validator.safeParse(value).success) return value;
        }
      }
    }
    if (finite) continue;

    try {
      const value = generate(mergeSchemas(siblings, branch), scoped);
      if (value === null || value === skipSample) continue;
      lastCandidate = value;
      if (validator.safeParse(value).success) return value;
    } catch {
      // An unsupported branch can still have a usable sibling.
    }
  }

  return validator.safeParse(null).success ? null : lastCandidate;
}

function isWriteOnly(schema: unknown, context: SamplingContext, seen = new Set<object>()): boolean {
  for (const { schema: current, baseUri } of referencedSchemas(
    schema,
    context.resolveRef,
    context.baseUri,
  )) {
    if (seen.has(current)) continue;
    seen.add(current);
    if (current.writeOnly === true) return true;
    if (
      current.allOf?.some((branch: unknown) => isWriteOnly(branch, { ...context, baseUri }, seen))
    )
      return true;
  }
  return false;
}

function generateObject(schema: any, context: SamplingContext): Record<string, unknown> {
  const { faker } = context;
  const properties =
    schema.properties && typeof schema.properties === "object"
      ? Object.entries(schema.properties)
      : [];
  const required = new Set<string>(
    Array.isArray(schema.required) ? schema.required.map(String) : [],
  );
  const result: Record<string, unknown> = Object.create(null);
  const patterns = Object.entries(schema.patternProperties ?? {}).map(
    ([pattern, property]) => [new RegExp(pattern), property] as const,
  );
  const schemaForKey = (name: string, declared: unknown = undefined) => {
    const matches = patterns
      .filter(([pattern]) => pattern.test(name))
      .map(([, property]) => property);
    if (declared !== undefined) matches.unshift(declared);
    if (matches.length === 0) return schema.additionalProperties;
    return matches.reduce((combined, property) => mergeSchemas(combined, property));
  };

  for (const [name, propertySchema] of properties) {
    if (isWriteOnly(propertySchema, context)) continue;
    if (
      !required.has(name) &&
      schema.minProperties === undefined &&
      faker.number.int({ min: 0, max: 4 }) === 0
    )
      continue;
    const value = generate(schemaForKey(name, propertySchema), { ...context, propertyName: name });
    if (value === skipSample && !required.has(name)) continue;
    result[name] = value === skipSample ? {} : value;
  }

  const additional = schema.additionalProperties;
  for (const name of required) {
    if (Object.hasOwn(schema.properties ?? {}, name)) continue;
    const property = schemaForKey(name);
    result[name] =
      property === undefined
        ? faker.lorem.word()
        : generate(property, { ...context, propertyName: name });
  }

  if (additional === false && patterns.length > 0) {
    const count = Object.keys(result).length;
    const target = schema.minProperties ?? 0;
    if (target - count > 1000)
      throw new Error(`Cannot generate ${target - count} patterned properties (limit is 1000)`);
    for (let size = count; size < target; size++) {
      const available = (name: string) =>
        !Object.hasOwn(result, name) && !Object.hasOwn(schema.properties ?? {}, name);
      let added = false;
      for (const [pattern] of patterns) {
        const name = generatePatternString(faker, pattern.source, 1, 256, available);
        if (!pattern.test(name) || !available(name)) continue;
        const property = schemaForKey(name);
        if (property === false || isWriteOnly(property, context)) continue;
        const value = generate(property, { ...context, propertyName: name });
        if (value === skipSample) continue;
        result[name] = value;
        added = true;
        break;
      }
      if (!added) break;
    }
  } else if (additional !== false) {
    const key = additional?.["x-additionalPropertiesName"] || "property";
    const count = Object.keys(result).length;
    const target = Math.max(
      schema.minProperties ?? 0,
      count + Number(typeof additional === "object"),
    );
    if (target - count > 1000)
      throw new Error(`Cannot generate ${target - count} additional properties (limit is 1000)`);
    let index = 1;
    for (let size = count; size < target; size++) {
      while (
        Object.hasOwn(result, `${key}${index}`) ||
        Object.hasOwn(schema.properties ?? {}, `${key}${index}`)
      )
        index++;
      const name = `${key}${index++}`;
      result[name] = generate(schemaForKey(name) ?? true, { ...context, propertyName: name });
    }
  }

  if (
    typeof schema.maxProperties === "number" &&
    Object.keys(result).length > schema.maxProperties
  ) {
    for (const key of Object.keys(result).reverse()) {
      if (Object.keys(result).length <= schema.maxProperties) break;
      if (!required.has(key)) delete result[key];
    }
  }
  return result;
}

function generateArray(schema: any, context: SamplingContext): unknown[] {
  const legacy = Array.isArray(schema.items);
  const prefixItems = schema.prefixItems ?? (legacy ? schema.items : []);
  const rest = legacy ? (schema.additionalItems ?? true) : (schema.items ?? true);
  const minItems = Math.max(0, Number.isInteger(schema.minItems) ? schema.minItems : 0);
  const maxItems = Number.isInteger(schema.maxItems)
    ? Math.max(0, schema.maxItems)
    : Number.POSITIVE_INFINITY;
  const minContains = schema.contains === undefined ? 0 : (schema.minContains ?? 1);
  const maxContains = schema.contains === undefined ? Infinity : (schema.maxContains ?? Infinity);
  const preferred = Math.min(maxItems, maxContains, Math.max(prefixItems.length, 1));
  const length = Math.max(minItems, minContains, preferred);
  if (length > 1000) {
    throw new Error(`Cannot generate an array with ${length} items (limit is 1000)`);
  }
  if (length > maxItems) {
    throw new Error(
      `Cannot generate an array with ${length} items because maxItems is ${maxItems}`,
    );
  }
  const result: unknown[] = [];

  const contains =
    schema.contains === undefined ? undefined : context.convert(schema.contains, context.baseUri);
  let matches = 0;
  for (let index = 0; index < length || matches < minContains; index += 1) {
    if (index >= maxItems || index >= 1000) break;
    const itemSchema = prefixItems[index] ?? rest;
    if (itemSchema === false) break;
    let value = generate(itemSchema, context);
    if (contains) {
      let matched = contains.safeParse(value).success;
      if (!matched && matches < minContains) {
        const candidate = generate(mergeSchemas(itemSchema, schema.contains), context);
        if (
          context.convert(itemSchema, context.baseUri).safeParse(candidate).success &&
          contains.safeParse(candidate).success
        ) {
          value = candidate;
          matched = true;
        } else if (index >= prefixItems.length && index >= length) break;
      }
      if (matched && matches >= maxContains) {
        for (let attempt = 0; attempt < maxMockAttempts && matched; attempt++) {
          value = generate(itemSchema, context, false);
          matched = contains.safeParse(value).success;
        }
        if (matched && result.length >= minItems && matches >= minContains) break;
      }
      if (matched) matches++;
    }
    if (value !== skipSample) result.push(value);
  }
  return result;
}

function generateString(schema: any, context: SamplingContext): string {
  const { faker, personNames } = context;
  const min = Math.max(0, Number(schema.minLength) || 0);
  const max = Number.isFinite(schema.maxLength) ? Math.max(0, schema.maxLength) : 256;

  if (schema.format === "uuid") {
    const validator = context.convert(schema, context.baseUri);
    const accepts = (value: string) => validator.safeParse(value).success;
    const uuid = faker.string.uuid();
    if (accepts(uuid)) return uuid;
    const urn = `urn:uuid:${uuid}`;
    if (accepts(urn)) return urn;
    return typeof schema.pattern === "string"
      ? generatePatternString(faker, schema.pattern, min, max, accepts)
      : uuid;
  }

  if (typeof schema.pattern === "string")
    return generatePatternString(faker, schema.pattern, min, max);

  const format = schema.format;
  const propertyName = (context.propertyName ?? "").toLowerCase();
  let value: string;
  switch (format) {
    case "email":
    case "idn-email":
      value = faker.internet.email(personNames);
      break;
    case "date":
    case "date-time":
    case "iso-date-time":
      value = generateDate(faker, schema);
      break;
    case "time":
      value = faker.date.recent().toISOString().slice(11);
      break;
    case "iso-time":
      value = faker.date.recent().toISOString().slice(11, 19);
      break;
    case "hostname":
      value = faker.internet.domainName();
      break;
    case "idn-hostname":
      value = faker.internet.domainName();
      break;
    case "uri":
    case "url":
    case "iri":
      value = faker.internet.url();
      break;
    case "uri-reference":
    case "iri-reference":
      value = `/${faker.word.words(2).replaceAll(" ", "/")}`;
      break;
    case "uri-template":
      value = `https://example.com/{${faker.word.sample()}}`;
      break;
    case "ipv4":
      value = faker.internet.ipv4();
      break;
    case "ipv6":
      value = faker.internet.ipv6();
      break;
    case "json-pointer":
      value = `/${faker.word.sample()}/${faker.word.sample()}`;
      break;
    case "relative-json-pointer":
      value = `1/${faker.word.sample()}`;
      break;
    case "duration":
      value = `PT${faker.number.int({ min: 1, max: 23 })}H`;
      break;
    case "byte":
      value = Buffer.from(faker.string.alphanumeric(12)).toString("base64");
      break;
    case "password":
      value = faker.internet.password({ length: Math.max(8, min) });
      break;
    default:
      value = propertyString(propertyName, context) ?? faker.lorem.words({ min: 1, max: 4 });
  }

  return fitStringLength(faker, value, min, max);
}

function generateDate(faker: Faker, schema: Record<string, any>) {
  const dateOnly = schema.format === "date";
  const step = dateOnly ? 86_400_000 : 1;
  const parse = (keyword: string, fallback: number) => {
    const date = Date.parse(schema[keyword]);
    return Number.isFinite(date) ? date : fallback;
  };
  const lower = Math.max(
    parse("formatMinimum", -Infinity),
    parse("formatExclusiveMinimum", -Infinity) + step,
  );
  const upper = Math.min(
    parse("formatMaximum", Infinity),
    parse("formatExclusiveMaximum", Infinity) - step,
  );
  const recent = faker.date.recent().getTime();
  const candidate = new Date(Math.min(upper, Math.max(lower, recent))).toISOString();
  return dateOnly ? candidate.slice(0, 10) : candidate;
}

function generatePatternString(
  faker: Faker,
  source: string,
  min: number,
  max: number,
  accepts?: (value: string) => boolean,
): string {
  const pattern = new RegExp(source);
  let value = faker.string.alphanumeric({ length: Math.max(min, 1) });
  try {
    const generator = new RandExp(pattern);
    generator.max = Math.min(max, Math.max(min, 16));
    generator.randInt = (min, max) => faker.number.int({ min, max });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      value = fitStringLength(faker, generator.gen(), min, max);
      if (pattern.test(value) && (!accepts || accepts(value))) return value;
    }
  } catch {
    // The response validator still checks the candidate against the original pattern.
  }
  return value;
}

function fitStringLength(faker: Faker, value: string, min: number, max: number): string {
  if (value.length < min) value += faker.string.alpha({ length: min - value.length });
  if (value.length > max) value = value.slice(0, max);
  return value;
}

function propertyString(name: string, { faker, personNames }: SamplingContext): string | undefined {
  if (/(^|[_-])email$/.test(name)) return faker.internet.email(personNames);
  if (/(^|[_-])(first[-_]?name|given[-_]?name)$/.test(name))
    return personNames.firstName ?? faker.person.firstName();
  if (/(^|[_-])(last[-_]?name|family[-_]?name)$/.test(name))
    return personNames.lastName ?? faker.person.lastName();
  if (/(^|[_-])(full[-_]?name|name)$/.test(name)) return faker.person.fullName(personNames);
  if (/(^|[_-])(username|login)$/.test(name)) return faker.internet.username(personNames);
  if (/(^|[_-])(url|uri|website)$/.test(name)) return faker.internet.url();
  if (/(^|[_-])(description|bio|summary|content)$/.test(name)) return faker.lorem.sentence();
  return undefined;
}

function nextNumber(value: number): number {
  if (value === Infinity) return value;
  if (value === 0) return Number.MIN_VALUE;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  bits.setBigUint64(0, bits.getBigUint64(0) + (value > 0 ? 1n : -1n));
  return bits.getFloat64(0);
}

function generateNumber(
  { faker, version }: SamplingContext,
  schema: any,
  integer: boolean,
): number {
  let min = typeof schema.minimum === "number" ? schema.minimum : Number.NEGATIVE_INFINITY;
  let max = typeof schema.maximum === "number" ? schema.maximum : Number.POSITIVE_INFINITY;
  const { lower, upper } = exclusiveBounds(schema, version);
  if (typeof lower === "number") {
    min = Math.max(min, nextNumber(lower));
  }
  if (typeof upper === "number") {
    max = Math.min(max, -nextNumber(-upper));
  }
  if (schema.format === "int32") {
    min = Math.max(min, -2147483648);
    max = Math.min(max, 2147483647);
  }

  if (integer) {
    min = Math.ceil(min);
    max = Math.floor(max);
  }
  if (!Number.isFinite(min)) min = Math.min(max < 0 ? max - 100 : 0, integer ? 0 : -100);
  if (!Number.isFinite(max)) max = Math.max(min + 100, 100);
  if (max <= min) return min;

  const multipleOf = Number(schema.multipleOf);
  if (multipleOf > 0 && Number.isFinite(multipleOf)) {
    const low = Math.ceil(min / multipleOf);
    const high = Math.floor(max / multipleOf);
    if (high >= low) {
      const multiple = integer
        ? faker.number.int({ min: low, max: high })
        : faker.number.float({ min: low, max: high, fractionDigits: 0 });
      return multiple * multipleOf;
    }
  }

  return integer
    ? faker.number.int({ min: Math.ceil(min), max: Math.floor(max) })
    : faker.number.float({ min, max });
}

function inferType(schema: any): string {
  if (typeof schema.type === "string") return schema.type;
  if (schema.properties || schema.required || schema.additionalProperties !== undefined)
    return "object";
  if (schema.items !== undefined || schema.prefixItems !== undefined) return "array";
  if (schema.format === "int32" || schema.format === "int64") return "number";
  if (
    schema.format ||
    schema.pattern !== undefined ||
    schema.minLength !== undefined ||
    schema.maxLength !== undefined
  )
    return "string";
  if (
    ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"].some(
      (key) => schema[key] !== undefined,
    )
  )
    return "number";
  return "any";
}

function fallbackForType(type: string): unknown {
  switch (type) {
    case "object":
      return {};
    case "array":
      return [];
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      return {};
  }
}

const singleSchemaKeywords = new Set([
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "items",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "contentSchema",
]);
const schemaArrayKeywords = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const schemaMapKeywords = new Set([
  "$defs",
  "definitions",
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependencies",
]);

function rebaseSchemaReferences(schema: unknown, baseUri: string | undefined): unknown {
  if (Array.isArray(schema)) return schema.map((item) => rebaseSchemaReferences(item, baseUri));
  if (!schema || typeof schema !== "object") return schema;

  const source = schema as Record<string, unknown>;
  const scopedBaseUri = resolveSchemaBaseUri(source.$id, baseUri);
  const rebased = { ...source };
  if (typeof source.$id === "string" && scopedBaseUri) rebased.$id = scopedBaseUri;
  for (const keyword of ["$ref", "$dynamicRef"]) {
    const ref = source[keyword];
    if (typeof ref !== "string" || !scopedBaseUri) continue;
    try {
      rebased[keyword] = new URL(ref, scopedBaseUri).href;
    } catch {
      // Leave invalid references unchanged so normal validation reports them.
    }
  }
  for (const keyword of singleSchemaKeywords) {
    if (source[keyword] !== undefined) {
      rebased[keyword] = rebaseSchemaReferences(source[keyword], scopedBaseUri);
    }
  }
  for (const keyword of schemaArrayKeywords) {
    if (Array.isArray(source[keyword])) {
      rebased[keyword] = source[keyword].map((item) => rebaseSchemaReferences(item, scopedBaseUri));
    }
  }
  for (const keyword of schemaMapKeywords) {
    const entries = source[keyword];
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    rebased[keyword] = Object.fromEntries(
      Object.entries(entries).map(([key, value]) => [
        key,
        Array.isArray(value) && keyword === "dependencies"
          ? value
          : rebaseSchemaReferences(value, scopedBaseUri),
      ]),
    );
  }
  return rebased;
}

function mergeSchemas(left: any, right: any): Record<string, any> {
  const merged = {
    ...(left && typeof left === "object" ? left : {}),
    ...(right && typeof right === "object" ? right : {}),
  };
  if (left?.properties || right?.properties) {
    merged.properties = { ...left?.properties, ...right?.properties };
    for (const [name, property] of Object.entries(right?.properties ?? {})) {
      if (Object.hasOwn(left?.properties ?? {}, name)) {
        merged.properties[name] = mergeSchemas(left.properties[name], property);
      }
    }
  }
  if (left?.required || right?.required) {
    merged.required = [...new Set([...(left?.required ?? []), ...(right?.required ?? [])])];
  }
  for (const keyword of ["minimum", "exclusiveMinimum", "minLength", "minItems", "minProperties"]) {
    if (typeof left?.[keyword] === "number" && typeof right?.[keyword] === "number") {
      merged[keyword] = Math.max(left[keyword], right[keyword]);
    }
  }
  for (const keyword of ["maximum", "exclusiveMaximum", "maxLength", "maxItems", "maxProperties"]) {
    if (typeof left?.[keyword] === "number" && typeof right?.[keyword] === "number") {
      merged[keyword] = Math.min(left[keyword], right[keyword]);
    }
  }
  return merged;
}
