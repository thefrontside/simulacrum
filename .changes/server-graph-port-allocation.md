---
"@simulacrum/server": minor:feat
"@simulacrum/foundation-simulator": patch:bug
---

Allow port assignment when defining the service graph. A synchronous or asynchronous `allocatePorts` function can choose ports for the services and the configured control plane. This is particularly useful when running a service graph in multiple worktrees.
