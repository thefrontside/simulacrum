---
"@simulacrum/github-api-simulator": minor:enhance
---

Add `--port` (`-p`) and `--protocol` options to the GitHub API simulator CLI, along with `--help` and `--version`. Programmatic callers can pass `port` and `protocol` to `simulation()`. Export `githubCLI` from the package root so it can be composed into other Router commands.
