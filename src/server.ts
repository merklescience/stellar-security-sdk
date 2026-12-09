import type { AddressCheck, StellarSecurityGuard, Verdict } from "./guard.js";
import type { Counterparty, ExtractOptions, TransactionLike } from "./stellar/counterparties.js";

/**
 * Backend HTTP handler (Fetch API: Node 18+, Next.js route handlers, Cloudflare Workers,
 * Deno, Bun, Hono). Exposes a narrow, read-only screening surface to your wallet/dApp
 * front-end so the Merkle Science API key never leaves your server.
 *
 * Routes (relative to basePath):
 *   POST /screen/address      { address, direction? }
 *   POST /screen/transaction  { hash, direction?, customerAddress? }
 *   POST /preflight           { xdr, networkPassphrase } | { counterparties: [{address, role}] }
 */
export interface SecurityHandlerOptions {
  guard: StellarSecurityGuard;
  /** e.g. "/api/security". Default "". */
  basePath?: string;
  /**
   * Authenticate the caller and return the customer id to attribute screens to.
   * Return null/false to reject with 401. Never trust a customer id sent by the client.
   */
  authorize?: (req: Request) => Promise<{ customerId?: string } | null | false> | { customerId?: string } | null | false;
  /** Required for { xdr } preflight bodies. With @stellar/stellar-sdk: (xdr, np) => TransactionBuilder.fromXDR(xdr, np) */
  parseTransaction?: (xdr: string, networkPassphrase: string) => TransactionLike;
  extract?: ExtractOptions;
  /** Allowed CORS origins. Default none (same-origin only). */
  allowedOrigins?: string[];
  /** Include raw Merkle Science reports in responses (exposes entity attribution). Default false. */
  exposeReports?: boolean;
  /** Max counterparties per preflight. Default 25. */
  maxCounterparties?: number;
}

export function createSecurityHandler(opts: SecurityHandlerOptions): (req: Request) => Promise<Response> {
  const base = (opts.basePath ?? "").replace(/\/$/, "");
  const max = opts.maxCounterparties ?? 25;

  const strip = <T extends { report?: unknown }>(c: T): T => {
    if (opts.exposeReports) return c;
    const { report: _r, ...rest } = c;
    return rest as T;
  };
  const stripVerdict = (v: Verdict): Verdict => ({ ...v, checks: v.checks.map((c) => strip<AddressCheck>(c)) });

  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get("origin");
    const cors: Record<string, string> =
      origin && opts.allowedOrigins?.includes(origin)
        ? {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            Vary: "Origin",
          }
        : {};
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors },
      });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const path = new URL(req.url).pathname;
    if (!path.startsWith(base)) return json(404, { error: "not_found" });
    const route = path.slice(base.length) || "/";
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

    let auth: { customerId?: string } = {};
    if (opts.authorize) {
      const a = await opts.authorize(req);
      if (!a) return json(401, { error: "unauthorized" });
      auth = a;
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return json(400, { error: "invalid_json" });
    }
    const direction = body.direction === "incoming" || body.direction === "outgoing" ? body.direction : undefined;

    switch (route) {
      case "/screen/address": {
        if (typeof body.address !== "string") return json(400, { error: "address_required" });
        const r = await opts.guard.screenAddress(body.address, { customerId: auth.customerId, direction: direction ?? "outgoing" });
        return json(200, strip(r));
      }
      case "/screen/transaction": {
        if (typeof body.hash !== "string") return json(400, { error: "hash_required" });
        const r = await opts.guard.screenTransaction(body.hash, {
          customerId: auth.customerId,
          direction: direction ?? "incoming",
          customerAddress: typeof body.customerAddress === "string" ? body.customerAddress : undefined,
        });
        return json(200, strip(r));
      }
      case "/preflight": {
        const ctx = { customerId: auth.customerId, direction: "outgoing" as const };
        if (typeof body.xdr === "string") {
          if (!opts.parseTransaction) return json(400, { error: "xdr_not_supported" });
          let tx: TransactionLike;
          try {
            tx = opts.parseTransaction(body.xdr, String(body.networkPassphrase ?? ""));
          } catch {
            return json(400, { error: "invalid_xdr" });
          }
          return json(200, stripVerdict(await opts.guard.preflight(tx, ctx, opts.extract)));
        }
        if (Array.isArray(body.counterparties)) {
          const list = (body.counterparties as Partial<Counterparty>[])
            .filter((c) => typeof c?.address === "string")
            .slice(0, max)
            .map((c) => ({ address: c.address!, role: c.role ?? "destination" }));
          return json(200, stripVerdict(await opts.guard.screenCounterparties(list, ctx)));
        }
        return json(400, { error: "xdr_or_counterparties_required" });
      }
      default:
        return json(404, { error: "not_found" });
    }
  };
}

/** Adapt a Fetch handler to Node's http / Express `(req, res)` signature. */
export function toNodeHandler(handler: (req: Request) => Promise<Response>) {
  return async (
    req: { method?: string; url?: string; headers: Record<string, string | string[] | undefined>; body?: unknown; on?: Function },
    res: { statusCode: number; setHeader(k: string, v: string): void; end(b?: string): void },
  ) => {
    const host = (req.headers.host as string) ?? "localhost";
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(",") : v);
    let raw: string | undefined;
    if (req.body !== undefined) raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    else if (req.method !== "GET" && req.method !== "HEAD" && req.on) {
      raw = await new Promise<string>((resolve, reject) => {
        let s = "";
        req.on!("data", (c: { toString(enc: string): string }) => (s += c.toString("utf8")));
        req.on!("end", () => resolve(s));
        req.on!("error", reject);
      });
    }
    const out = await handler(new Request(`http://${host}${req.url ?? "/"}`, { method: req.method, headers, body: raw }));
    res.statusCode = out.status;
    out.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(await out.text());
  };
}
