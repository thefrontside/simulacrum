export type GitHubWebhookEvent = {
  event: string;
  payload: unknown;
};

export type GitHubWebhookDestination = {
  endpoint: string;
  events: readonly string[];
};

type OpenApiWebhook = {
  post?: { "x-github"?: { subcategory?: string } };
};

export type WebhookDocument = {
  webhooks?: Record<string, OpenApiWebhook>;
  "x-webhooks"?: Record<string, OpenApiWebhook>;
};

export function webhookEventNames(document: WebhookDocument) {
  const events = new Set<string>();
  for (const webhook of Object.values(document.webhooks ?? document["x-webhooks"] ?? {})) {
    const event = webhook.post?.["x-github"]?.subcategory;
    if (event) events.add(event.replaceAll("-", "_"));
  }
  return events;
}
