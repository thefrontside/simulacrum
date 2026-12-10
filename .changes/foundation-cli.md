---
"@simulacrum/foundation-simulator": minor:enhance
---

Add the `/cli` entry point with `foundationCLI` and `foundationCLIOptions` for sharing `--port` (`-p`) and `--protocol` across simulator commands. Use `--delay-responses` or `DELAY_RESPONSES` to simulate response latency with a single value or a range such as `100-300` ms. Programmatic callers can pass a number or a `{ minimum, maximum }` range to `simulation()`. `runFoundationCLI` reads the process arguments and environment and handles execution, help, version output, and validation errors. The `/router` entry point re-exports `@bomb.sh/router` 0.8.1 for composing custom commands.
