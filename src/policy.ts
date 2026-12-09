import type { AddressReport, Alert, TransactionReport } from "./types.js";

export type Decision = "allow" | "warn" | "block";

export type ReasonCode =
  | "risk_level"
  | "alert"
  | "entity_type"
  | "denylist"
  | "allowlist"
  | "invalid_address"
  | "secret_seed"
  | "screening_unavailable"
  | "entity_cap";

export interface Reason {
  code: ReasonCode;
  decision: Decision;
  message: string;
  address?: string;
}

export interface RiskPolicy {
  /** risk_level at or above which to block. Default 4 (High). */
  blockAtRiskLevel?: number;
  /** risk_level at or above which to warn. Default 3 (Medium). */
  warnAtRiskLevel?: number;
  /** Alert level at or above which to block. Default 4 (High). */
  blockAtAlertLevel?: number;
  /** Alert level at or above which to warn. Default 3 (Medium). */
  warnAtAlertLevel?: number;
  /**
   * Entity types (owner tag type/subtype, case-insensitive substring) that always block,
   * regardless of score. Default ["sanction"].
   */
  blockEntityTypes?: string[];
  /** What to do when screening fails (timeout, outage, quota). Default "warn". */
  onError?: Decision;
  /** Addresses that always pass (e.g. your own hot wallets, known anchors). */
  allowlist?: string[];
  /** Addresses that always block (internal intel). */
  denylist?: string[];
  /**
   * Cap the decision for addresses owned by certain entity types (case-insensitive substring
   * match on owner type/subtype). Use it for regulated, KYC'd exchanges whose hot wallets score
   * High/Critical from indirect exposure: sending to them is usually a user funding their own
   * exchange account. Never caps an entity_type (e.g. sanctions) block. Default [].
   */
  entityCaps?: { ownerType: string; ownerSubtype?: string; maxDecision: Decision }[];
}

export const DEFAULT_POLICY: Required<RiskPolicy> = {
  blockAtRiskLevel: 4,
  warnAtRiskLevel: 3,
  blockAtAlertLevel: 4,
  warnAtAlertLevel: 3,
  blockEntityTypes: ["sanction"],
  onError: "warn",
  allowlist: [],
  denylist: [],
  entityCaps: [],
};

/** Suggested starting point for self-custody wallets: KYC'd exchanges warn instead of block. */
export const WALLET_POLICY: RiskPolicy = {
  entityCaps: [{ ownerType: "exchange", ownerSubtype: "mandatory kyc", maxDecision: "warn" }],
};

export function resolvePolicy(p?: RiskPolicy): Required<RiskPolicy> {
  return { ...DEFAULT_POLICY, ...(p ?? {}) };
}

const rank: Record<Decision, number> = { allow: 0, warn: 1, block: 2 };
export const worst = (...d: Decision[]): Decision => d.reduce((a, b) => (rank[b] > rank[a] ? b : a), "allow" as Decision);

/** Apply a policy to a Merkle Science address or transaction report. */
export function evaluateReport(
  report: AddressReport | TransactionReport,
  policy: Required<RiskPolicy>,
  address?: string,
): { decision: Decision; reasons: Reason[] } {
  const reasons: Reason[] = [];
  const lvl = report.risk_level;
  if (lvl >= policy.blockAtRiskLevel)
    reasons.push({ code: "risk_level", decision: "block", address, message: `Risk level ${report.risk_level_verbose} (${lvl})` });
  else if (lvl >= policy.warnAtRiskLevel)
    reasons.push({ code: "risk_level", decision: "warn", address, message: `Risk level ${report.risk_level_verbose} (${lvl})` });

  for (const a of (report.alerts ?? []) as Alert[]) {
    if (a.level >= policy.blockAtAlertLevel)
      reasons.push({ code: "alert", decision: "block", address, message: `${a.level_verbose} alert: ${a.rule_triggered}` });
    else if (a.level >= policy.warnAtAlertLevel)
      reasons.push({ code: "alert", decision: "warn", address, message: `${a.level_verbose} alert: ${a.rule_triggered}` });
  }

  const owner = "tags" in report ? report.tags?.owner : undefined;
  const ownerText = `${owner?.tag_type_verbose ?? ""} ${owner?.tag_subtype_verbose ?? ""}`.toLowerCase();
  const hit = policy.blockEntityTypes.find((t) => t && ownerText.includes(t.toLowerCase()));
  if (hit)
    reasons.push({
      code: "entity_type",
      decision: "block",
      address,
      message: `Attributed to ${owner?.tag_name_verbose ?? "an entity"} (${owner?.tag_type_verbose ?? hit})`,
    });

  let decision = worst(...reasons.map((r) => r.decision));
  const type = (owner?.tag_type_verbose ?? "").toLowerCase();
  const sub = (owner?.tag_subtype_verbose ?? "").toLowerCase();
  const cap = policy.entityCaps.find(
    (c) => type.includes(c.ownerType.toLowerCase()) && (!c.ownerSubtype || sub.includes(c.ownerSubtype.toLowerCase())),
  );
  if (cap && !hit && rank[decision] > rank[cap.maxDecision]) {
    decision = cap.maxDecision;
    for (const r of reasons) if (rank[r.decision] > rank[cap.maxDecision]) r.decision = cap.maxDecision;
    reasons.push({
      code: "entity_cap",
      decision: cap.maxDecision,
      address,
      message: `Owned by ${owner?.tag_name_verbose ?? "a regulated entity"} (${owner?.tag_type_verbose}, ${owner?.tag_subtype_verbose}) - capped at ${cap.maxDecision}`,
    });
  }
  return { decision, reasons };
}
