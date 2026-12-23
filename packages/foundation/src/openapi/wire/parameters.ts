export type OpenApiLocation = "params" | "query" | "headers" | "cookies";

export function findFreeFormParameter(parameters: Record<string, any>[]) {
  return [...parameters]
    .reverse()
    .find(
      (parameter) =>
        (parameter.style ?? "form") === "form" &&
        parameter.explode !== false &&
        parameter.schema?.additionalProperties !== undefined &&
        parameter.schema.additionalProperties !== false,
    );
}

export function consumesParameterKey(parameter: any, name: string): boolean {
  if (parameter.name === name) return true;
  if (parameter.style === "deepObject") {
    return name.startsWith(`${parameter.name}[`) && name.endsWith("]");
  }
  const style = parameter.style ?? "form";
  return (
    (parameter.explode ?? style === "form") &&
    Object.hasOwn(parameter.schema?.properties ?? {}, name)
  );
}

export function readParameterValue(
  parameter: any,
  source: Record<string, unknown>,
  extras?: Record<string, unknown>,
): unknown {
  const name = parameterName(parameter);
  const style = parameter.style ?? defaultStyle(parameter.in);
  const explode = parameter.explode ?? style === "form";
  if (parameter.content) return source[name];
  const schema = parameter.schema;
  let raw = source[name];
  if (typeof raw === "string") {
    if (style === "label") raw = raw.replace(/^\./, "");
    else if (style === "matrix") {
      const prefix = `;${name}=`;
      if (explode && schema?.type === "array") return raw.split(prefix).slice(1);
      raw = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw.replace(/^;/, "");
    }
  }

  if (style === "deepObject" && parameter.in === "query") {
    const value: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(source)) {
      const prefix = `${name}[`;
      if (key.startsWith(prefix) && key.endsWith("]")) {
        value[key.slice(prefix.length, -1)] = raw;
      }
    }
    return Object.keys(value).length > 0 ? value : source[name];
  }

  if (
    schema?.type === "object" ||
    schema?.properties ||
    schema?.additionalProperties !== undefined
  ) {
    if (explode && (parameter.in === "query" || parameter.in === "cookie")) {
      const value: Record<string, unknown> = { ...extras };
      for (const property of Object.keys(schema.properties ?? {})) {
        if (source[property] !== undefined) value[property] = source[property];
      }
      if (Object.keys(value).length > 0) return value;
    }

    return parseObject(raw, explode && style !== "form", style);
  }

  if (schema?.type === "array") {
    if (Array.isArray(raw)) return raw;
    if (raw === undefined || raw === null) return raw;
    if (explode && style === "form") return [raw];
    return splitValue(raw, style === "label" && explode ? "." : arrayDelimiter(style));
  }

  return raw;
}

export function parameterName(parameter: any): string {
  return parameter.in === "header" ? parameter.name.toLowerCase() : parameter.name;
}

export function parameterLocation(location: string): OpenApiLocation | undefined {
  if (location === "path") return "params";
  if (location === "query") return "query";
  if (location === "header") return "headers";
  if (location === "cookie") return "cookies";
  return undefined;
}

function defaultStyle(location: string): string {
  return location === "path" || location === "header" ? "simple" : "form";
}

export function arrayDelimiter(style: string): string {
  if (style === "spaceDelimited") return " ";
  if (style === "pipeDelimited") return "|";
  return ",";
}

function splitValue(value: unknown, delimiter: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [value];
  return value.split(delimiter);
}

function parseObject(
  value: unknown,
  explode: boolean,
  style: string,
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value !== "string") return undefined;

  const delimiter =
    explode && style === "matrix"
      ? ";"
      : explode && style === "label"
        ? "."
        : arrayDelimiter(style);
  const parts = value.split(delimiter);
  if (explode) {
    return Object.fromEntries(
      parts.map((part) => {
        const separator = part.indexOf("=");
        return separator < 0 ? [part, ""] : [part.slice(0, separator), part.slice(separator + 1)];
      }),
    );
  }
  const result: Record<string, unknown> = {};
  for (let index = 0; index + 1 < parts.length; index += 2) {
    result[parts[index]] = parts[index + 1];
  }
  return result;
}

export function isParameter(value: any): boolean {
  return Boolean(value && typeof value === "object" && typeof value.in === "string" && value.name);
}
