---
"@simulacrum/github-api-simulator": minor:enhance
---

Add `--port` (`-p`) and `--protocol` options to the GitHub API simulator CLI, along with `--help` and `--version`. Programmatic callers can pass `port` and `protocol` to `simulation()`. Export `githubCLI` from the package root so it can be composed into other Router commands. Use `--delay-responses` or `DELAY_RESPONSES` to simulate response latency with a single value or a range such as `100-300` ms. Programmatic callers can pass a number or a `{ minimum, maximum }` range to `simulation()`.
