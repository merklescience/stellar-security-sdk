import { isAccountId, isContractId, toBaseAccount } from "./strkey.js";

/**
 * Role a counterparty plays in a Stellar transaction.
 * - destination: receives value (payment, path payment, create account, merge, claimable balance claimant)
 * - asset_issuer: issuer of an asset being sent, received or trusted (catches malicious/sanctioned tokens)
 * - trustor / sponsored / clawback_from: other accounts the operation touches
 * - contract: Soroban contract invoked (only when a resolver is supplied)
 * - operation_source: an op-level source different from the transaction source
 */
export type CounterpartyRole =
  | "destination"
  | "asset_issuer"
  | "trustor"
  | "sponsored"
  | "clawback_from"
  | "contract"
  | "operation_source";

export interface Counterparty {
  /** G... (muxed accounts are resolved) or C... */
  address: string;
  /** Original value as it appeared in the transaction (may be M...). */
  raw: string;
  muxedId?: string;
  role: CounterpartyRole;
  operationIndex: number;
  operationType: string;
  /** Asset involved, as CODE:ISSUER or "native". */
  asset?: string;
  amount?: string;
}

/** Minimal structural types so the SDK works with @stellar/stellar-sdk without depending on it. */
export interface AssetLike {
  code?: string;
  issuer?: string;
  isNative?: () => boolean;
  assetA?: AssetLike;
  assetB?: AssetLike;
}
export interface OperationLike {
  type: string;
  source?: string;
  destination?: string;
  asset?: AssetLike;
  sendAsset?: AssetLike;
  destAsset?: AssetLike;
  path?: AssetLike[];
  line?: AssetLike;
  amount?: string;
  destAmount?: string;
  sendAmount?: string;
  claimants?: { destination: string }[];
  trustor?: string;
  sponsoredId?: string;
  from?: string;
  func?: unknown;
  [k: string]: unknown;
}
export interface TransactionLike {
  source?: string;
  operations?: OperationLike[];
  /** FeeBumpTransaction */
  innerTransaction?: TransactionLike;
  feeSource?: string;
}

export interface ExtractOptions {
  /** Include asset issuers as counterparties. Default true. */
  includeAssetIssuers?: boolean;
  /**
   * Soroban: turn an InvokeHostFunction op into a contract id (C...).
   * With @stellar/stellar-sdk:
   *   (op) => { const f = op.func as xdr.HostFunction;
   *             return f.switch().name === "hostFunctionTypeInvokeContract"
   *               ? Address.fromScAddress(f.invokeContract().contractAddress()).toString() : undefined }
   */
  resolveContract?: (op: OperationLike) => string | undefined;
}

function assetId(a?: AssetLike): string | undefined {
  if (!a) return undefined;
  if (a.isNative?.() || (!a.issuer && (a.code === "XLM" || a.code === undefined))) return "native";
  return a.issuer ? `${a.code}:${a.issuer}` : a.code;
}

/** Extract every on-chain party a transaction would send value to or interact with. Deduplicated by (address, role). */
export function extractCounterparties(tx: TransactionLike, opts: ExtractOptions = {}): Counterparty[] {
  const includeIssuers = opts.includeAssetIssuers ?? true;
  const inner = tx.innerTransaction ?? tx;
  const txSource = inner.source ? (toBaseAccount(inner.source)?.account ?? inner.source) : undefined;
  const out: Counterparty[] = [];
  const seen = new Set<string>();

  const push = (raw: string | undefined, role: CounterpartyRole, i: number, op: OperationLike, asset?: string, amount?: string) => {
    if (!raw) return;
    let address = raw;
    let muxedId: string | undefined;
    if (isContractId(raw)) address = raw;
    else {
      const base = toBaseAccount(raw);
      if (!base) return; // ignore malformed
      address = base.account;
      muxedId = base.muxedId;
    }
    if (role !== "asset_issuer" && role !== "contract" && address === txSource) return; // self
    const key = `${address}|${role}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ address, raw, muxedId, role, operationIndex: i, operationType: op.type, asset, amount });
  };
  const issuer = (a: AssetLike | undefined, i: number, op: OperationLike) => {
    if (!includeIssuers || !a) return;
    if (a.assetA || a.assetB) {
      issuer(a.assetA, i, op);
      issuer(a.assetB, i, op);
      return;
    }
    if (a.issuer && isAccountId(a.issuer)) push(a.issuer, "asset_issuer", i, op, assetId(a));
  };

  (inner.operations ?? []).forEach((op, i) => {
    if (op.source) {
      const s = toBaseAccount(op.source)?.account;
      if (s && s !== txSource) push(op.source, "operation_source", i, op);
    }
    switch (op.type) {
      case "payment":
        push(op.destination, "destination", i, op, assetId(op.asset), op.amount);
        issuer(op.asset, i, op);
        break;
      case "pathPaymentStrictReceive":
      case "pathPaymentStrictSend":
        push(op.destination, "destination", i, op, assetId(op.destAsset), op.destAmount ?? op.destMin as string | undefined);
        issuer(op.sendAsset, i, op);
        issuer(op.destAsset, i, op);
        op.path?.forEach((a) => issuer(a, i, op));
        break;
      case "createAccount":
        push(op.destination, "destination", i, op, "native", op.startingBalance as string | undefined);
        break;
      case "accountMerge":
        push(op.destination, "destination", i, op, "native");
        break;
      case "createClaimableBalance":
        op.claimants?.forEach((c) => push(c.destination, "destination", i, op, assetId(op.asset), op.amount));
        issuer(op.asset, i, op);
        break;
      case "changeTrust":
        issuer(op.line, i, op);
        break;
      case "allowTrust":
      case "setTrustLineFlags":
        push(op.trustor, "trustor", i, op);
        issuer(op.asset, i, op);
        break;
      case "beginSponsoringFutureReserves":
        push(op.sponsoredId, "sponsored", i, op);
        break;
      case "clawback":
        push(op.from, "clawback_from", i, op, assetId(op.asset), op.amount);
        break;
      case "manageSellOffer":
      case "manageBuyOffer":
      case "createPassiveSellOffer":
        issuer(op.selling as AssetLike, i, op);
        issuer(op.buying as AssetLike, i, op);
        break;
      case "invokeHostFunction": {
        const c = opts.resolveContract?.(op);
        if (c) push(c, "contract", i, op);
        break;
      }
      default:
        break;
    }
  });
  return out;
}
