import {
  cli,
  command,
  description,
  extend,
  name,
  option,
  parse,
  printErrors,
  printHelp,
  printVersion,
  schema,
  type Definition,
  type Command,
  type AnyRoute,
  type ModelOf,
} from "@bomb.sh/router";
import { z } from "zod";

/** Reusable CLI extension providing the common foundation server options. */
export const foundationCLIOptions = extend(
  option(
    name("port"),
    description("port to listen on"),
    cli(["--port", "-p"]),
    schema(z.number().int().positive().max(65535).optional()),
  ),
  option(
    name("protocol"),
    description("server protocol"),
    cli(["--protocol"]),
    schema(z.enum(["http", "https"]).optional()),
  ),
);

/** Build a foundation-backed command with common server options included. */
export function foundationCLI<const N extends string, const E extends readonly Command.Element[]>(
  start: Definition<N>,
  ...elements: E &
    (Command.Result<N, readonly [typeof foundationCLIOptions, ...E]> extends never
      ? never
      : unknown)
): Command.Result<N, readonly [typeof foundationCLIOptions, ...E]> {
  return command(start, foundationCLIOptions, ...elements) as unknown as Command.Result<
    N,
    readonly [typeof foundationCLIOptions, ...E]
  >;
}

/** Run a standard simulator command using the current process arguments and environment. */
export async function runFoundationCLI<const R extends AnyRoute>(
  app: R,
  execute: (model: NoInfer<ModelOf<R>>) => void | Promise<void>,
): Promise<void> {
  const result = parse(app, {
    argv: process.argv.slice(2),
    envs: [{ name: "environment", value: process.env }],
  });

  if (!result.ok) {
    console.error(printErrors(result));
    process.exitCode = 1;
    return;
  }

  if (!("method" in result)) {
    console.error("CLI command requires dynamic input");
    process.exitCode = 1;
    return;
  }

  switch (result.method) {
    case "help":
      console.log(printHelp(result));
      return;
    case "version":
      console.log(printVersion(result));
      return;
    case "execute":
      if (result.route !== "/") {
        console.error(`Unexpected CLI route: ${result.route}`);
        process.exitCode = 1;
        return;
      }
      // Requiring the root route above establishes this model; Router's broad
      // ModelsByRoute type doesn't correlate it.
      await execute(result.models["/"] as ModelOf<R>);
  }
}
