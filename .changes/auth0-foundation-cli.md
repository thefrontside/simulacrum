---
"@simulacrum/auth0-simulator": minor:enhance
---

Use Foundation's shared CLI options and Router export in Auth0. Enables usage of `--delay-responses` or `DELAY_RESPONSES` to simulate response latency with a single value or a range such as `100-300` ms. Programmatic callers can pass a number or a `{ minimum, maximum }` range to `simulation()`.
