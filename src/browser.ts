/**
 * Front-end client for wallets and dApps. Talks to YOUR backend (createSecurityHandler),
 * never to Merkle Science directly, so no API key is shipped to users.
 * Safe for browsers, React Native and extensions. Zero dependencies.
 */
import type { AddressCheck, TransactionCheck, Verdict } from "./guard.js";
import type { Decision } from "./policy.js";
import { extractCounterparties, type ExtractOptions, type TransactionLike } from "./stellar/counterparties.js";
import { isSecretSeed, toBaseAccount, isContractId } from "./stellar/strkey.js";

export interface SecurityClientOptions {
  /** Base URL of your handler, e.g. "https://api.yourwallet.com/api/security" */
  endpoint: string;
  /** Attach your session auth (e.g. Bearer token). */
  getHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Decision to return when your backend can't be reached. Default "warn". */
  onError?: Decision;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class SecurityClient {
  private readonly endpoint: string;
  private readonly opts: SecurityClientOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: SecurityClientOptions) {
    this.endpoint = opts.endpoint.replace(/\/$/, "");
    this.opts = opts;
    this.fetchImpl = (opts.fetch ?? globalThis.fetch).bind(globalThis);
  }

  /** Screen a destination as the user types/pastes it. Validates locally first (no network for bad input). */
  async screenAddress(address: string, direction: "incoming" | "outgoing" = "outgoing"): Promise<AddressCheck> {
    const a = address.trim();
    if (isSecretSeed(a))
      return local(a, "block", "secret_seed", "That is a secret key, not an address. Never paste it anywhere.");
    if (!isContractId(a) && !toBaseAccount(a)) return local(a, "block", "invalid_address", "Not a valid Stellar address");
    return this.post<AddressCheck>("/screen/address", { address: a, direction }, () =>
      local(a, this.opts.onError ?? "warn", "screening_unavailable", "Security check unavailable"),
    );
  }

  async screenTransaction(hash: string, customerAddress?: string): Promise<TransactionCheck> {
    return this.post<TransactionCheck>("/screen/transaction", { hash, customerAddress, direction: "incoming" }, () => ({
      hash,
      decision: this.opts.onError ?? "warn",
      riskLevel: null,
      riskLevelVerbose: null,
      reasons: [{ code: "screening_unavailable", decision: this.opts.onError ?? "warn", message: "Security check unavailable" }],
    }));
  }

  /**
   * Pre-sign check. Either send the XDR (server parses it), or pass a parsed transaction and
   * the counterparties are extracted on-device so only addresses leave the device.
   */
  async preflight(input: { xdr: string; networkPassphrase: string } | { transaction: TransactionLike; extract?: ExtractOptions }): Promise<Verdict> {
    let body: Record<string, unknown>;
    if ("xdr" in input) body = { xdr: input.xdr, networkPassphrase: input.networkPassphrase };
    else {
      const counterparties = extractCounterparties(input.transaction, input.extract).map(({ address, role }) => ({ address, role }));
      if (counterparties.length === 0)
        return { decision: "allow", riskLevel: null, reasons: [], checks: [], screenedAt: new Date().toISOString() };
      body = { counterparties };
    }
    return this.post<Verdict>("/preflight", body, () => {
      const d = this.opts.onError ?? "warn";
      return {
        decision: d,
        riskLevel: null,
        reasons: [{ code: "screening_unavailable", decision: d, message: "Security check unavailable" }],
        checks: [],
        screenedAt: new Date().toISOString(),
      };
    });
  }

  private async post<T>(path: string, body: unknown, fallback: () => T): Promise<T> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 10_000);
    try {
      const res = await this.fetchImpl(this.endpoint + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await this.opts.getHeaders?.()) },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) return fallback();
      return (await res.json()) as T;
    } catch {
      return fallback();
    } finally {
      clearTimeout(t);
    }
  }
}

function local(address: string, decision: Decision, code: AddressCheck["reasons"][number]["code"], message: string): AddressCheck {
  return { address, decision, riskLevel: null, riskLevelVerbose: null, reasons: [{ code, decision, address, message }] };
}

/** Short, user-facing copy for a decision. Override with your own i18n. */
export function describeDecision(d: Decision): { title: string; body: string } {
  switch (d) {
    case "block":
      return { title: "Transfer blocked", body: "This recipient has been flagged as high risk. For your safety this transfer can't be sent." };
    case "warn":
      return { title: "Check before you send", body: "We found risk signals for this recipient. Only continue if you know and trust them." };
    default:
      return { title: "No risk detected", body: "No known risk signals were found for this recipient." };
  }
}

export { extractCounterparties } from "./stellar/counterparties.js";
export * from "./stellar/strkey.js";
export type { AddressCheck, TransactionCheck, Verdict } from "./guard.js";
export type { Decision, Reason } from "./policy.js";
