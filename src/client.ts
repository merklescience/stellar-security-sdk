import {
  AuthenticationError,
  MerkleScienceError,
  NetworkError,
  RateLimitError,
  ValidationError,
} from "./errors.js";
import { DEFAULT_RATE_LIMITS, RateLimitWindow, SlidingWindowLimiter, sleep } from "./internal.js";
import type {
  AddressReport,
  Alert,
  AlertQuery,
  BlockchainCode,
  BlockchainInfo,
  Case,
  CaseComment,
  CustomerReport,
  DigitalAsset,
  HealthCheck,
  ListQuery,
  ObjectRef,
  Paginated,
  ScreenAddressRequest,
  ScreenTransactionRequest,
  TransactionReport,
} from "./types.js";

export const DEFAULT_BASE_URL = "https://api.merklescience.com/api/v4.2/";

export interface RetryOptions {
  /** Max retries after the first attempt. Default 2. */
  retries?: number;
  /** Delays between attempts (ms). Last value repeats. Default [500, 2000]. */
  delaysMs?: number[];
  /** Random jitter added to each delay, 0-1 fraction. Default 0.2. */
  jitter?: number;
}

/**
 * Interactive flows (a user waiting on "Send") need short retries.
 * For background jobs, Merkle Science recommends 30s / 300s / 3,000s / 30,000s.
 */
export const RETRY_INTERACTIVE: RetryOptions = { retries: 2, delaysMs: [500, 2000], jitter: 0.2 };
export const RETRY_BACKGROUND: RetryOptions = {
  retries: 4,
  delaysMs: [30_000, 300_000, 3_000_000, 30_000_000],
  jitter: 0.1,
};

export interface MerkleScienceClientOptions {
  /** Compass API key. SERVER-SIDE ONLY - never ship it in a browser bundle or mobile app. */
  apiKey: string;
  baseUrl?: string;
  /** Per-request timeout in ms. Default 15,000. */
  timeoutMs?: number;
  retry?: RetryOptions;
  /** Client-side quota guard. `false` disables it. Default: published 100/min, 1k/h, 10k/day. */
  rateLimit?: false | { windows?: RateLimitWindow[]; maxQueueMs?: number };
  /** Custom fetch (tests, proxies, older runtimes). Defaults to global fetch. */
  fetch?: typeof fetch;
  userAgent?: string;
}

type Method = "GET" | "POST" | "PATCH";

export class MerkleScienceClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retry: Required<RetryOptions>;
  private readonly limiter: SlidingWindowLimiter | null;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(opts: MerkleScienceClientOptions) {
    if (!opts?.apiKey) throw new ValidationError("apiKey is required");
    if (typeof window !== "undefined" && typeof (globalThis as { document?: unknown }).document !== "undefined") {
      // eslint-disable-next-line no-console
      console.warn(
        "[merkle-science] MerkleScienceClient is running in a browser. Your API key is exposed. " +
          "Use SecurityClient + createSecurityHandler on your backend instead.",
      );
    }
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/?$/, "/");
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.retry = {
      retries: opts.retry?.retries ?? RETRY_INTERACTIVE.retries!,
      delaysMs: opts.retry?.delaysMs ?? RETRY_INTERACTIVE.delaysMs!,
      jitter: opts.retry?.jitter ?? RETRY_INTERACTIVE.jitter!,
    };
    this.limiter =
      opts.rateLimit === false
        ? null
        : new SlidingWindowLimiter(opts.rateLimit?.windows ?? DEFAULT_RATE_LIMITS, opts.rateLimit?.maxQueueMs ?? 5_000);
    const f = opts.fetch ?? (globalThis.fetch as typeof fetch | undefined);
    if (!f) throw new ValidationError("No fetch implementation available; pass options.fetch");
    this.fetchImpl = f.bind(globalThis);
    this.userAgent = opts.userAgent ?? "merklescience-stellar-security-sdk/0.1.0";
  }

  // ---------------- Addresses ----------------

  /** POST /addresses/ - create or view the risk assessment for an address. */
  screenAddress(req: ScreenAddressRequest): Promise<AddressReport> {
    return this.request("POST", "addresses/", req);
  }
  /** GET /addresses/ */
  listAddresses(q: ListQuery = {}): Promise<Paginated<AddressReport>> {
    return this.request("GET", "addresses/", undefined, q);
  }
  /** POST /addresses/archive/ */
  archiveAddress(ref: ObjectRef): Promise<{ info: string }> {
    return this.request("POST", "addresses/archive/", ref);
  }
  /** POST /addresses/report/ - returns the PDF bytes. */
  addressReportPdf(ref: ObjectRef & { sections?: string }): Promise<ArrayBuffer> {
    return this.request("POST", "addresses/report/", ref, undefined, "binary");
  }
  /** GET /addresses/alerts/ */
  getAddressAlerts(q: AlertQuery = {}): Promise<Paginated<Alert>> {
    return this.request("GET", "addresses/alerts/", undefined, q as ListQuery);
  }
  /** POST /addresses/alerts/resolve/ */
  resolveAddressAlerts(body: ObjectRef & { id?: string }): Promise<{ info: string }> {
    return this.request("POST", "addresses/alerts/resolve/", body);
  }

  // ---------------- Transactions ----------------

  /** POST /transactions/ - create or view the risk assessment for a transaction. */
  screenTransaction(req: ScreenTransactionRequest): Promise<TransactionReport> {
    return this.request("POST", "transactions/", req);
  }
  /** GET /transactions/ */
  listTransactions(q: ListQuery = {}): Promise<Paginated<TransactionReport>> {
    return this.request("GET", "transactions/", undefined, q);
  }
  /** POST /transactions/archive/ */
  archiveTransaction(ref: ObjectRef & { address?: string }): Promise<{ info: string }> {
    return this.request("POST", "transactions/archive/", ref);
  }
  /** POST /transactions/report/ - returns the PDF bytes. */
  transactionReportPdf(ref: ObjectRef & { sections?: string }): Promise<ArrayBuffer> {
    return this.request("POST", "transactions/report/", ref, undefined, "binary");
  }

  // ---------------- Customers ----------------

  /** POST /customers/ - create or view a customer risk profile. */
  screenCustomer(req: { customer_id: string; show_alerts?: boolean }): Promise<CustomerReport> {
    return this.request("POST", "customers/", req);
  }
  /** GET /customers/ */
  listCustomers(q: ListQuery & { q?: string } = {}): Promise<Paginated<CustomerReport>> {
    return this.request("GET", "customers/", undefined, q);
  }
  /** POST /customers/report/ - returns the PDF bytes. */
  customerReportPdf(customer_id: string, sections?: string): Promise<ArrayBuffer> {
    return this.request("POST", "customers/report/", { customer_id }, sections ? { sections } : undefined, "binary");
  }

  // ---------------- Cases ----------------

  listCases(q: ListQuery = {}): Promise<Paginated<Case>> {
    return this.request("GET", "cases/", undefined, q);
  }
  getCase(caseId: string): Promise<Case> {
    return this.request("GET", `cases/${enc(caseId)}/`);
  }
  updateCase(caseId: string, body: { name?: string; status?: number; assigned_to?: string }) {
    return this.request<Pick<Case, "name" | "status" | "status_verbose" | "assigned_to">>(
      "PATCH",
      `cases/${enc(caseId)}/`,
      body,
    );
  }
  getCaseComments(caseId: string): Promise<{ results: CaseComment[] }> {
    return this.request("GET", `cases/${enc(caseId)}/comments/`);
  }
  addCaseComment(caseId: string, body: string): Promise<CaseComment> {
    return this.request("POST", `cases/${enc(caseId)}/comments/`, { body });
  }
  getCaseAddresses(caseId: string): Promise<Paginated<Record<string, unknown>>> {
    return this.request("GET", `cases/${enc(caseId)}/addresses/`);
  }
  addCaseAddress(caseId: string, ref: ObjectRef): Promise<{ message: string }> {
    return this.request("POST", `cases/${enc(caseId)}/addresses/`, ref);
  }
  getCaseTransactions(caseId: string): Promise<Paginated<Record<string, unknown>>> {
    return this.request("GET", `cases/${enc(caseId)}/transactions/`);
  }
  addCaseTransaction(caseId: string, ref: ObjectRef & { address?: string }): Promise<{ message: string }> {
    return this.request("POST", `cases/${enc(caseId)}/transactions/`, ref);
  }
  getCaseCustomers(caseId: string): Promise<Paginated<Record<string, unknown>>> {
    return this.request("GET", `cases/${enc(caseId)}/customers/`);
  }
  addCaseCustomer(caseId: string, customer_id: string): Promise<{ message: string }> {
    return this.request("POST", `cases/${enc(caseId)}/customers/`, { customer_id });
  }

  // ---------------- Reference data ----------------

  getBlockchains(): Promise<{ results: BlockchainInfo[] }> {
    return this.request("GET", "blockchains/");
  }
  getDigitalAssets(blockchain: BlockchainCode): Promise<{ results: DigitalAsset[] }> {
    return this.request("GET", `blockchains/${enc(String(blockchain))}/digital-assets/`);
  }
  getAlertStatuses(): Promise<Paginated<{ id: number; name: string }>> {
    return this.request("GET", "alert-statuses/");
  }
  healthCheck(): Promise<HealthCheck> {
    return this.request("GET", "health-check/");
  }

  // ---------------- Transport ----------------

  /** Low-level escape hatch for endpoints not wrapped above. */
  async request<T>(
    method: Method,
    path: string,
    body?: unknown,
    query?: Record<string, string | number | boolean | undefined>,
    responseType: "json" | "binary" = "json",
  ): Promise<T> {
    const url = new URL(path.replace(/^\//, ""), this.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));

    let attempt = 0;
    for (;;) {
      try {
        if (this.limiter) await this.limiter.acquire();
        return await this.once<T>(method, url, body, responseType);
      } catch (err) {
        const e = err as MerkleScienceError;
        if (!(e instanceof MerkleScienceError) || !e.retryable || attempt >= this.retry.retries) throw err;
        // A locally-refused call (no status) would only wait again; don't retry it.
        if (e instanceof RateLimitError && e.status === undefined) throw err;
        const base = this.retry.delaysMs[Math.min(attempt, this.retry.delaysMs.length - 1)] ?? 1000;
        const hinted = e instanceof RateLimitError && e.retryAfterMs ? e.retryAfterMs : 0;
        const delay = Math.max(base, hinted) * (1 + Math.random() * this.retry.jitter);
        attempt++;
        await sleep(delay);
      }
    }
  }

  private async once<T>(method: Method, url: URL, body: unknown, responseType: "json" | "binary"): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          "X-API-KEY": this.apiKey,
          Accept: responseType === "binary" ? "application/pdf, application/json" : "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          "User-Agent": this.userAgent,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch (err) {
      const aborted = (err as Error)?.name === "AbortError";
      throw new NetworkError(aborted ? `Request timed out after ${this.timeoutMs}ms` : "Network error", err);
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) {
      if (responseType === "binary") return (await res.arrayBuffer()) as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : {}) as T;
    }

    const errBody = await res.text().then(
      (t) => {
        try {
          return JSON.parse(t);
        } catch {
          return t;
        }
      },
      () => undefined,
    );
    if (res.status === 401 || res.status === 403) throw new AuthenticationError(res.status, errBody);
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after"));
      throw new RateLimitError("Merkle Science API rate limit exceeded", Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined, 429, errBody);
    }
    if (res.status === 400 || res.status === 404 || res.status === 422) {
      throw new ValidationError(describe(errBody) ?? `Request rejected (${res.status})`, res.status, errBody);
    }
    throw new MerkleScienceError(`Merkle Science API error ${res.status}`, {
      status: res.status,
      body: errBody,
      retryable: res.status >= 500 || res.status === 408,
    });
  }
}

const enc = encodeURIComponent;

function describe(body: unknown): string | undefined {
  if (!body) return undefined;
  if (typeof body === "string") return body.slice(0, 300);
  if (typeof body === "object") {
    const b = body as Record<string, unknown>;
    const d = b.detail ?? b.message ?? b.error;
    if (typeof d === "string") return d;
    return JSON.stringify(body).slice(0, 300);
  }
  return undefined;
}
