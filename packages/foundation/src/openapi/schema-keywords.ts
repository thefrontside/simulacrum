const implementedKeywords = [
  "$ref", "$dynamicRef", "$dynamicAnchor", "$id", "$anchor", "$comment", "$defs", "definitions",
  "type", "const", "enum", "oneOf", "anyOf", "allOf", "not", "if", "then", "else",
  "properties", "patternProperties", "required", "additionalProperties", "unevaluatedProperties",
  "unevaluatedItems", "dependentRequired", "dependentSchemas", "propertyNames", "minProperties",
  "maxProperties", "minLength", "maxLength", "pattern", "format", "formatMinimum", "formatMaximum",
  "formatExclusiveMinimum", "formatExclusiveMaximum", "minimum", "maximum", "exclusiveMinimum",
  "exclusiveMaximum", "multipleOf", "items", "prefixItems", "additionalItems", "minItems", "maxItems",
  "uniqueItems", "contains", "minContains", "maxContains", "nullable",
];

const annotationKeywords = [
  "$schema", "$vocabulary", "$id", "$anchor", "$dynamicAnchor", "$comment", "$defs", "definitions",
  "nullable", "title", "description", "default", "examples", "example", "deprecated",
  "externalDocs", "xml", "discriminator", "summary", "readOnly", "writeOnly", "contentEncoding",
  "contentMediaType", "contentSchema",
];

export const implementedSchemaKeywords = new Set(implementedKeywords);
export const annotationSchemaKeywords = new Set(annotationKeywords);
export const recognizedSchemaKeywords = new Set([...implementedKeywords, ...annotationKeywords]);

export type SchemaKeywordDisposition = "implemented" | "annotation" | "unsupported";

export function schemaKeywordDisposition(keyword: string): SchemaKeywordDisposition {
  if (implementedSchemaKeywords.has(keyword)) return "implemented";
  if (annotationSchemaKeywords.has(keyword) || keyword.startsWith("x-")) return "annotation";
  return "unsupported";
}
