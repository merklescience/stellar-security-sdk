import { MerkleScienceClient } from "./client.js";
import { TtlCache } from "./internal.js";
import { Decision, Reason, RiskPolicy, evaluateReport, resolvePolicy, worst } from "./policy.js";
import {
  Counterparty,
  CounterpartyRole,
  ExtractOptions,
  TransactionLike,
  extractCounterparties,
} from "./stellar/counterparties.js";
import { isContractId, isSecretSeed, isTransactionHash, toBaseAccount } from "./stellar/strkey.js";
import { AddressReport, Blockchain, Direction, DirectionValue, TransactionReport } from "./types.js";

export interface AddressCheck {
  address: string;
  role?: CounterpartyRole;
  decision: Decision;
  riskLevel: number | null;
  riskLevelVerbose: string | null;
  reasons: Reason[];
  /** Full Merkle Science report (server-side only; stripped by the HTTP handler unless exposeReports). */
  report?: AddressReport;
  cached?: boolean;
}

export interface Verdict {
  decision: Decision;
  /** Highest risk_level seen across all checks (null if nothing scored). */
  riskLevel: number | null;
  reasons: Reason[];
  checks: AddressCheck[];
  screenedAt: string;
}

export interface TransactionCheck {
  hash: string;
  decision: Decision;
  riskLevel: number | null;
  riskLevelVerbose: string | null;
  reasons: Reason[];
  report?: TransactionReport;
}

export interface StellarSecurityGuardOptions {
  client: MerkleScienceClient;
  policy?: RiskPolicy;
  /** Cache address screens to save quota. Default 10 minutes. 0 disables. */
  cacheTtlMs?: number;
  /** Parallel screens during preflight. Default 4. */
  concurrency?: number;
  /** Ask the API for top alerts (needed for alert-based rules). Default true. */
  showAlerts?: boolean;
  /** Roles to screen during preflight. Default: all except operation_source. */
  screenRoles?: CounterpartyRole[];
  /** Screen C... contract ids (requires your Merkle plan to cover Soroban contracts). Default false. */
  screenContracts?: boolean;
  /** Default Merkle blockchain code. Default 13 (Stellar). */
  blockchain?: number;
}

export interface ScreenContext {
  /** Your customer/user id - links the screen to a customer profile in Compass. */
  customerId?: string;
  direction?: "incoming" | "outgoing";
}

const DEFAULT_ROLES: CounterpartyRole[] = ["destination", "asset_issuer", "trustor", "sponsored", "clawback_from", "contract"];

/**
 * High-level wallet/dApp security layer for Stellar on top of the Merkle Science API.
 * Run on your backend (it holds the API key).
 */
export class StellarSecurityGuard {
  readonly client: MerkleScienceClient;
  private readonly policy: Required<RiskPolicy>;
  private readonly cache: TtlCache<AddressReport>;
  private readonly concurrency: number;
  private readonly showAlerts: boolean;
  private readonly roles: Set<CounterpartyRole>;
  private readonly screenContracts: boolean;
  private readonly chain: number;
  private readonly allow: Set<string>;
  private readonly deny: Set<string>;

  constructor(opts: StellarSecurityGuardOptions) {
    this.client = opts.client;
    this.policy = resolvePolicy(opts.policy);
    this.cache = new TtlCache(opts.cacheTtlMs ?? 600_000);
    this.concurrency = Math.max(1, opts.concurrency ?? 4);
    this.showAlerts = opts.showAlerts ?? true;
    this.roles = new Set(opts.screenRoles ?? DEFAULT_ROLES);
    this.screenContracts = opts.screenContracts ?? false;
    this.chain = opts.blockchain ?? Blockchain.Stellar;
    const norm = (a: string) => toBaseAccount(a)?.account ?? a;
    this.allow = new Set(this.policy.allowlist.map(norm));
    this.deny = new Set(this.policy.denylist.map(norm));
  }

  /** Screen a single Stellar address (G..., M... or C...). Never throws for screening failures - see policy.onError. */
  async screenAddress(address: string, ctx: ScreenContext = {}, role?: CounterpartyRole): Promise<AddressCheck> {
    if (isSecretSeed(address)) {
      return this.fail(address, role, "secret_seed", "block", "That is a secret key, not an address. Never share it.");
    }
    const base = isContractId(address) ? address : toBaseAccount(address)?.account;
    if (!base) return this.fail(address, role, "invalid_address", "block", "Not a valid Stellar address");

    if (this.deny.has(base)) return this.fail(base, role, "denylist", "block", "Address is on your denylist");
    if (this.allow.has(base))
      return { address: base, role, decision: "allow", riskLevel: null, riskLevelVerbose: null, reasons: [{ code: "allowlist", decision: "allow", address: base, message: "Allowlisted" }] };

    const type: DirectionValue | undefined = ctx.customerId
      ? ctx.direction === "incoming"
        ? Direction.Deposit
        : ctx.direction === "outgoing"
          ? Direction.Withdrawal
          : undefined
      : undefined;
    const key = `${this.chain}|${base}|${ctx.customerId ?? ""}|${type ?? ""}`;

    let report = this.cache.get(key);
    const cached = !!report;
    if (!report) {
      try {
        report = await this.client.screenAddress({
          identifier: base,
          blockchain: this.chain,
          customer_id: ctx.customerId,
          type,
          show_alerts: this.showAlerts,
        });
        this.cache.set(key, report);
      } catch (err) {
        return this.fail(base, role, "screening_unavailable", this.policy.onError, `Screening unavailable: ${(err as Error).message}`);
      }
    }
    const { decision, reasons } = evaluateReport(report, this.policy, base);
    return { address: base, role, decision, riskLevel: report.risk_level, riskLevelVerbose: report.risk_level_verbose, reasons, report, cached };
  }

  /**
   * Pre-sign check: screen every counterparty in a Stellar transaction before the user signs.
   * Pass a parsed @stellar/stellar-sdk Transaction/FeeBumpTransaction (or any TransactionLike).
   */
  async preflight(tx: TransactionLike, ctx: ScreenContext = {}, extract?: ExtractOptions): Promise<Verdict> {
    const parties = extractCounterparties(tx, extract).filter(
      (c) => this.roles.has(c.role) && (c.role !== "contract" || this.screenContracts),
    );
    return this.screenCounterparties(parties, { ...ctx, direction: ctx.direction ?? "outgoing" });
  }

  /** Screen an explicit list of counterparties (e.g. extracted client-side). */
  async screenCounterparties(parties: Pick<Counterparty, "address" | "role">[], ctx: ScreenContext = {}): Promise<Verdict> {
    // dedupe by address, keep the first role
    const uniq = new Map<string, Pick<Counterparty, "address" | "role">>();
    for (const p of parties) if (!uniq.has(p.address)) uniq.set(p.address, p);
    const list = [...uniq.values()];
    const checks: AddressCheck[] = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        const p = list[i]!;
        // Only destinations carry the customer's withdrawal direction.
        const c = p.role === "destination" ? ctx : { customerId: undefined };
        checks[i] = await this.screenAddress(p.address, c, p.role);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, list.length) }, worker));
    return aggregate(checks);
  }

  /**
   * Batch screening for bulk address checks (onboarding backfills, periodic rescreens, list imports).
   * Accepts G..., M... and C... addresses, dedupes after resolving muxed accounts, screens with bounded
   * concurrency through the client's quota guard, and returns one AddressCheck per unique address in
   * input order plus a summary. Never throws: per-address failures resolve to `policy.onError`.
   */
  async screenAddresses(
    addresses: string[],
    ctx: ScreenContext & { concurrency?: number; onProgress?: (done: number, total: number) => void } = {},
  ): Promise<{ checks: AddressCheck[]; summary: Record<Decision, number> & { total: number; durationMs: number } }> {
    const started = Date.now();
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of addresses) {
      const a = raw.trim();
      if (!a) continue;
      const key = isContractId(a) ? a : (toBaseAccount(a)?.account ?? a);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(a);
    }
    const checks: AddressCheck[] = new Array(list.length);
    let next = 0;
    let done = 0;
    const { concurrency, onProgress, ...screenCtx } = ctx;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        checks[i] = await this.screenAddress(list[i]!, screenCtx);
        onProgress?.(++done, list.length);
      }
    };
    const n = Math.max(1, Math.min(concurrency ?? this.concurrency, list.length));
    await Promise.all(Array.from({ length: n }, worker));
    const summary = { allow: 0, warn: 0, block: 0, total: checks.length, durationMs: Date.now() - started };
    for (const c of checks) summary[c.decision]++;
    return { checks, summary };
  }

  /** Screen a settled transaction by hash (deposit monitoring, post-trade review). */
  async screenTransaction(
    hash: string,
    ctx: ScreenContext & { customerAddress?: string } = {},
  ): Promise<TransactionCheck> {
    if (!isTransactionHash(hash))
      return { hash, decision: "block", riskLevel: null, riskLevelVerbose: null, reasons: [{ code: "invalid_address", decision: "block", message: "Not a valid Stellar transaction hash" }] };
    const type = ctx.customerId
      ? ctx.direction === "incoming"
        ? Direction.Deposit
        : ctx.direction === "outgoing"
          ? Direction.Withdrawal
          : undefined
      : undefined;
    const address = ctx.customerAddress ? (toBaseAccount(ctx.customerAddress)?.account ?? ctx.customerAddress) : undefined;
    try {
      const report = await this.client.screenTransaction({
        identifier: hash.toLowerCase(),
        blockchain: this.chain,
        customer_id: ctx.customerId,
        address,
        type,
        show_alerts: this.showAlerts,
      });
      const { decision, reasons } = evaluateReport(report, this.policy);
      return { hash, decision, riskLevel: report.risk_level, riskLevelVerbose: report.risk_level_verbose, reasons, report };
    } catch (err) {
      const d = this.policy.onError;
      return { hash, decision: d, riskLevel: null, riskLevelVerbose: null, reasons: [{ code: "screening_unavailable", decision: d, message: `Screening unavailable: ${(err as Error).message}` }] };
    }
  }

  /** Drop cached results (e.g. after a webhook says an address's risk changed). */
  invalidate(address?: string): void {
    if (!address) return this.cache.clear();
    const base = toBaseAccount(address)?.account ?? address;
    this.cache.deleteWhere((k) => k.split("|")[1] === base);
  }

  private fail(address: string, role: CounterpartyRole | undefined, code: Reason["code"], decision: Decision, message: string): AddressCheck {
    return { address, role, decision, riskLevel: null, riskLevelVerbose: null, reasons: [{ code, decision, address, message }] };
  }
}

export function aggregate(checks: AddressCheck[]): Verdict {
  const levels = checks.map((c) => c.riskLevel).filter((x): x is number => x !== null);
  return {
    decision: worst(...checks.map((c) => c.decision)),
    riskLevel: levels.length ? Math.max(...levels) : null,
    reasons: checks.flatMap((c) => c.reasons.filter((r) => r.code !== "allowlist")),
    checks,
    screenedAt: new Date().toISOString(),
  };
}
