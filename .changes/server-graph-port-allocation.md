---
"@simulacrum/server": minor:feat
"@simulacrum/foundation-simulator": patch:bug
---

Allow port assignment when defining the service graph. Additionally, it takes an `allocatePorts` option was a sync or async function which allows one to dynamically set the ports. This is particularly useful when working with many worktrees simultaneously running a service graph each.
