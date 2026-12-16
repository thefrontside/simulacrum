import { METHODS } from "node:http";
import type { IRouter } from "express";

// Express exposes lowercase verbs. Its router declarations omit a few Node methods.
type ExpressMethod =
  | Exclude<keyof IRouter, "all" | "param" | "route" | "stack" | "use">
  | "acl"
  | "bind"
  | "mkcalendar"
  | "query"
  | "rebind"
  | "source"
  | "unbind";

export const fixedMethods = [
  "head",
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "options",
  "trace",
] as const satisfies readonly ExpressMethod[];

type FixedMethod = (typeof fixedMethods)[number] | "query";
type AdditionalMethod = Uppercase<Exclude<ExpressMethod, FixedMethod | "connect">>;
export type OpenApiMethod = FixedMethod | AdditionalMethod;
export type SimulationMethod = ExpressMethod | AdditionalMethod;

export function isExpressMethod(method: unknown): method is ExpressMethod {
  return (
    typeof method === "string" &&
    method === method.toLowerCase() &&
    METHODS.includes(method.toUpperCase())
  );
}

// CONNECT goes through Node's connect event, outside the Express request router.
export function isAdditionalMethod(method: string): method is AdditionalMethod {
  return method !== "CONNECT" && METHODS.includes(method) && !isFixedMethod(method);
}

export function isFixedMethod(method: string) {
  const name = method.toLowerCase();
  return name === "query" || fixedMethods.some((fixed) => fixed === name);
}
