---
"@simulacrum/server": patch:bug
---

Shut down foreground service graphs gracefully on Ctrl+C on POSIX, including while services are still starting.
