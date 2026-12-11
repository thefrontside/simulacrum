---
"@simulacrum/github-api-simulator": minor:feat
"@simulacrum/foundation-simulator": patch:bug
---

Configure named webhook endpoints and opt into GitHub events from the OpenAPI description. Dispatch `emitWebhook` to deliver to subscribers or `sendWebhook` to target one endpoint. Use `sendWebhookOn` to attach a task that delivers webhooks for matching store actions. Preserve the types of task actions on the foundation simulator store.
