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
  });

  it("executes with Foundation's shared server options", async () => {
    const execute = vi.fn();
    process.argv = [...originalArgv.slice(0, 2), "--port", "4567", "--protocol", "https"];

    await runFoundationCLI(githubCLI, (model) => {
      expectTypeOf(model).toEqualTypeOf<{
        port: number | undefined;
        protocol: "http" | "https" | undefined;
      }>();
      expectTypeOf(simulation).toBeCallableWith(model);
      execute(model);
    });

    expect(execute).toHaveBeenCalledWith({ port: 4567, protocol: "https" });
  });

  it("prints help and validation errors", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [...originalArgv.slice(0, 2), "--help"];
    await runFoundationCLI(githubCLI, () => {});
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]?.[0]).toContain("Usage:");

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = [...originalArgv.slice(0, 2), "--port", "0"];
    await runFoundationCLI(githubCLI, () => {});
    expect(error).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(1);
  });
});
