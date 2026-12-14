---
"@simulacrum/foundation-simulator": minor:feat
---

Expose the full simulator store state as JSON at `GET /_simulation/state` and as live snapshots over the `/_simulation/events` WebSocket. Routes and request logs are included in the state, with logs capped at 5,000 entries.
