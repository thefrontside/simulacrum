---
"@simulacrum/foundation-simulator": minor:enhance
---

Add the `/cli` entry point with `foundationCLI` and `foundationCLIOptions` for sharing `--port` (`-p`) and `--protocol` across simulator commands. `runFoundationCLI` reads the process arguments and environment and handles execution, help, version output, and validation errors. The `/router` entry point re-exports `@bomb.sh/router` 0.8.1 for composing custom commands.
