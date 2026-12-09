import { constantTimeEqual } from "./internal.js";
import type { AddressReport, CustomerReport, TransactionReport, WebhookEvent } from "./types.js";

export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

/**
 * Verify and parse a Merkle Science webhook. Merkle Science sends the static key shown in
 * Settings > Notifications in the `X-WEBHOOK-KEY` header; compare it in constant time.
 */
export function verifyWebhook(
  headers: Headers | Record<string, string | string[] | undefined>,
  rawBody: string,
  webhookKey: string,
): WebhookEvent {
  if (!webhookKey) throw new WebhookVerificationError("webhookKey not configured");
  const got =
    headers instanceof Headers
      ? headers.get("x-webhook-key")
      : (() => {
          const k = Object.keys(headers).find((h) => h.toLowerCase() === "x-webhook-key");
          const v = k ? headers[k] : undefined;
          return Array.isArray(v) ? v[0] : v;
        })();
  if (!got || !constantTimeEqual(got, webhookKey)) throw new WebhookVerificationError("Invalid X-WEBHOOK-KEY");
  let evt: WebhookEvent;
  try {
    evt = JSON.parse(rawBody) as WebhookEvent;
  } catch {
    throw new WebhookVerificationError("Body is not valid JSON");
  }
  const t = evt?.object?.entity_type;
  if (t !== "address" && t !== "transaction" && t !== "customer") throw new WebhookVerificationError("Unknown entity_type");
  return evt;
}

export interface WebhookHandlers {
  webhookKey: string;
  onAddress?: (data: AddressReport, evt: WebhookEvent) => unknown | Promise<unknown>;
  onTransaction?: (data: TransactionReport, evt: WebhookEvent) => unknown | Promise<unknown>;
  onCustomer?: (data: CustomerReport, evt: WebhookEvent) => unknown | Promise<unknown>;
}

/** Fetch-API webhook endpoint. Returns 200 quickly; 401 on bad key. */
export function createWebhookHandler(h: WebhookHandlers): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
    let evt: WebhookEvent;
    try {
      evt = verifyWebhook(req.headers, await req.text(), h.webhookKey);
    } catch (e) {
      return new Response((e as Error).message, { status: e instanceof WebhookVerificationError ? 401 : 400 });
    }
    if (evt.object.entity_type === "address") await h.onAddress?.(evt.data as AddressReport, evt);
    else if (evt.object.entity_type === "transaction") await h.onTransaction?.(evt.data as TransactionReport, evt);
    else await h.onCustomer?.(evt.data as CustomerReport, evt);
    return new Response("ok", { status: 200 });
  };
}
