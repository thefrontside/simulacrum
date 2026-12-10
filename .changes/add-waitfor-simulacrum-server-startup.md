---
"@simulacrum/server": patch:enhance
---

Add `waitFor` in service graph which will control dependency ordering, but will not have a hard dependency requirement like `startup`. `startup` also always includes a service such as when using `subset`, but `waitFor` does not.
