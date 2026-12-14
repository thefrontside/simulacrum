---
"@simulacrum/server": minor:feat
---

Add a `dashboard` option to serve `index.html` and static assets from a local build directory, with support for direct links to client-side routes. Without it, `/` still returns shared-data JSON. Custom dashboards can read `startup`, `waitFor`, and `restart` dependencies from `/status` and subscribe to live graph status and shared data over the `/events` WebSocket.
