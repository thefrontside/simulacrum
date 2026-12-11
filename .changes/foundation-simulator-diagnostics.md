---
"@simulacrum/foundation-simulator": minor:feat
---

Expose simulator store state, routes, and recent request logs as JSON at `GET /_simulation/state` and as live snapshots over the `/_simulation/events` WebSocket. Request logs are capped at 5000 entries.
