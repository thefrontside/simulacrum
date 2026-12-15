import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  command,
  cli,
  description,
  env,
  name,
  option,
  parse,
  printHelp,
  schema,
  transform,
  version,
} from "../src/router.ts";
import { z } from "zod";
import { foundationCLI, foundationCLIOptions, runFoundationCLI } from "../src/index.ts";
import type { foundationConfigSchema } from "../src/cli.ts";
import { testForCommandExport } from "./fixtures/command-export.ts";

const app = foundationCLI(
  name("foundation-test"),
  description("Test the foundation CLI."),
  version("1.0.0"),
);

const invalidCLIComposition = () => {
  // @ts-expect-error The transform requires a model field not produced by the command pipeline.
  foundationCLI(name("invalid"), transform(z.object({ missing: z.string() })));
};
void invalidCLIComposition;

describe("foundation CLI helpers", () => {
  const originalArgv = process.argv;

  afterEach(() => {
    process.argv = originalArgv;
    vi.unstubAllEnvs();
  });

  it("parses common server options", () => {
    const result = parse(app, {
      argv: ["--port", "4567", "--protocol", "https", "--delay-responses", "0-250"],
    });

    expect(result).toMatchObject({
      ok: true,
      method: "execute",
      model: { port: 4567, protocol: "https", delayResponses: { minimum: 0, maximum: 250 } },
    });
  });

  it("runs the execute handler with the inferred config model", async () => {
    const app = foundationCLI(
      name("foundation-env-test"),
      option(name("fixture"), env("SIMULACRUM_TEST_FIXTURE"), schema(z.string())),
    );
    process.argv = [...originalArgv.slice(0, 2), "--port", "4567", "--protocol", "https"];
    vi.stubEnv("SIMULACRUM_TEST_FIXTURE", "dogs");
    vi.stubEnv("DELAY_RESPONSES", "125");
    let executed = false;

    await runFoundationCLI(app, (model) => {
      expectTypeOf(model).toEqualTypeOf<{
        port: number | undefined;
        protocol: "http" | "https" | undefined;
        delayResponses: number | { minimum: number; maximum: number } | undefined;
        fixture: string;
      }>();
      expect(model).toEqual({
        port: 4567,
        protocol: "https",
        delayResponses: 125,
        fixture: "dogs",
      });
      executed = true;
    });

    expect(executed).toBe(true);
  });

  it("adds foundation options to a command with caller-provided elements", () => {
    const app = foundationCLI(name("simulators"), option(name("fixture"), schema(z.string())));
    const result = parse(app, { argv: ["--port", "4567", "--fixture", "dogs"] });

    if (result.ok && result.method === "execute") {
      expectTypeOf(result.model).toEqualTypeOf<{
        port: number | undefined;
        protocol: "http" | "https" | undefined;
        delayResponses: number | { minimum: number; maximum: number } | undefined;
        fixture: string;
      }>();
    }

    expect(result.ok && result.method === "execute" && result.model).toMatchObject({
      port: 4567,
      fixture: "dogs",
    });
  });

  it("validates the TCP port upper bound", () => {
    expect(parse(app, { argv: ["--port", "65535"] })).toMatchObject({
      ok: true,
      method: "execute",
      model: { port: 65535 },
    });
    expect(parse(app, { argv: ["--port", "65536"] })).toMatchObject({
      ok: false,
      code: "unprocessable-content",
    });
  });

  it("runs caller transforms after the shared server options", () => {
    const transformed = foundationCLI(
      name("transformed"),
      transform(z.object({ port: z.number().optional() }).transform(({ port }) => ({ port }))),
    );
    const result = parse(transformed, { argv: ["--port", "4000"] });

    expect(result.ok && result.method === "execute" && result.model.port).toBe(4000);
  });

  it("preserves a caller-provided schema for a shared option", () => {
    const customPort = foundationCLI(
      name("custom-port"),
      option(
        name("port"),
        description("custom TCP port"),
        cli(["--port", "-p"]),
        schema(z.number().int().min(3000)),
      ),
    );

    expect(parse(customPort, { argv: ["-p", "3000"] })).toMatchObject({
      ok: true,
      method: "execute",
      model: { port: 3000 },
    });
    expect(parse(customPort, { argv: ["--port", "100"] })).toMatchObject({
      ok: false,
      code: "unprocessable-content",
    });

    const help = parse(customPort, { argv: ["--help"] });
    expect(help.ok && help.method === "help" ? printHelp(help) : "").toContain("custom TCP port");
    expect(help.ok && help.method === "help" ? printHelp(help) : "").toContain("-p");
  });

  it("exports foundation options for manual command composition", () => {
    const app = command(name("manual-foundation-test"), foundationCLIOptions);
    const result = parse(app, { argv: ["--port", "4567", "--protocol", "https"] });

    if (result.ok && result.method === "execute") {
      expectTypeOf(result.model).toEqualTypeOf<Required<z.output<typeof foundationConfigSchema>>>();
    }

    expect(result.ok && result.method === "execute" && result.model).toMatchObject({
      port: 4567,
      protocol: "https",
    });
  });

  it("exports a command with its model type intact", () => {
    const result = parse(testForCommandExport, {
      argv: ["--port", "4567", "--protocol", "https"],
    });

    if (result.ok && result.method === "execute") {
      expectTypeOf(result.model).toEqualTypeOf<{
        port: number | undefined;
        protocol: "http" | "https" | undefined;
        delayResponses: number | { minimum: number; maximum: number } | undefined;
      }>();
    }
  });

  it("returns help and validation errors", () => {
    expect(parse(app, { argv: ["--help"] })).toMatchObject({
      ok: true,
      method: "help",
    });
    expect(parse(app, { argv: ["--port", "0"] })).toMatchObject({
      ok: false,
      code: "unprocessable-content",
    });
  });
});
