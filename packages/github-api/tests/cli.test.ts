import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { runFoundationCLI } from "@simulacrum/foundation-simulator/cli";
import { githubCLI, simulation } from "../src/index.ts";

describe("GitHub API CLI", () => {
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;

  afterEach(() => {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("executes with server options and a response delay", async () => {
    const execute = vi.fn();
    process.argv = [
      ...originalArgv.slice(0, 2),
      "--port",
      "4567",
      "--protocol",
      "https",
      "--delay-responses",
      "250",
    ];

    await runFoundationCLI(githubCLI, (model) => {
      expectTypeOf(model).toEqualTypeOf<{
        port: number | undefined;
        protocol: "http" | "https" | undefined;
        delayResponses: number | { minimum: number; maximum: number } | undefined;
      }>();
      expectTypeOf(simulation).toBeCallableWith(model);
      execute(model);
    });

    expect(execute).toHaveBeenCalledWith({ port: 4567, protocol: "https", delayResponses: 250 });
  });

  it("parses the minimum and maximum response delays", async () => {
    const execute = vi.fn();
    process.argv = [...originalArgv.slice(0, 2), "--delay-responses", "0-250"];

    await runFoundationCLI(githubCLI, execute);

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ delayResponses: { minimum: 0, maximum: 250 } }),
    );
  });

  it.each([
    ["125", 125],
    ["50-125", { minimum: 50, maximum: 125 }],
  ])("reads the response delay %s from the environment", async (value, delayResponses) => {
    const execute = vi.fn();
    process.argv = originalArgv.slice(0, 2);
    vi.stubEnv("DELAY_RESPONSES", value);

    await runFoundationCLI(githubCLI, execute);

    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ delayResponses }));
  });

  it("prints help and validation errors", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [...originalArgv.slice(0, 2), "--help"];
    await runFoundationCLI(githubCLI, () => {});
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[0]).toContain("Usage:");
    expect(log.mock.calls[0]?.[0]).toContain("--delay-responses");

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = [...originalArgv.slice(0, 2), "--port", "0"];
    await runFoundationCLI(githubCLI, () => {});
    expect(error).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
  });

  it.each(["-1", "250-100"])("rejects the invalid response delay %s", async (value) => {
    const execute = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = [...originalArgv.slice(0, 2), `--delay-responses=${value}`];

    await runFoundationCLI(githubCLI, execute);

    expect(error).toHaveBeenCalledWith(expect.stringContaining("delayResponses"));
    expect(process.exitCode).toBe(1);
    expect(execute).not.toHaveBeenCalled();
  });
});
