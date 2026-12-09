/**
 * Types mirroring the Merkle Science Compass API v4.2
 * (https://docs.merklescience.com/reference/introduction).
 */

/** Blockchain codes used by the `blockchain` field. Call `client.getBlockchains()` for the live list. */
export const Blockchain = {
  Bitcoin: 0,
  Ethereum: 1,
  BitcoinSV: 5,
  Dogecoin: 6,
  Zilliqa: 7,
  BinanceSmartChain: 8,
  Polygon: 9,
  Tron: 10,
  Cardano: 11,
  Polkadot: 12,
  Stellar: 13,
  Hedera: 14,
  Cronos: 15,
  Optimism: 16,
  Arbitrum: 17,
} as const;
export type BlockchainCode = number;

/** `risk_level` -> `risk_level_verbose` */
export const RiskLevel = {
  NoRiskDetected: 0,
  Info: 1,
  Caution: 2,
  Medium: 3,
  High: 4,
  Critical: 5,
} as const;
export type RiskLevelValue = 0 | 1 | 2 | 3 | 4 | 5;

/** Alert `level` -> `level_verbose` */
export const AlertLevel = {
  Info: 1,
  Caution: 2,
  Medium: 3,
  High: 4,
  Critical: 5,
} as const;

/** Address / transaction direction relative to your customer. */
export const Direction = {
  /** Address received a deposit for the customer (customer's own deposit address). */
  Deposit: 1,
  /** Address was sent a withdrawal by the customer (external destination). */
  Withdrawal: 2,
} as const;
export type DirectionValue = 1 | 2;

export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface EntityTag {
  tag_type_verbose: string;
  tag_subtype_verbose: string;
  tag_name_verbose: string;
}

export interface Exposure extends EntityTag {
  total_value_usd: string | number;
  /** e.g. "direct" | "indirect" */
  exposure_type: string;
}

export interface Alert {
  id: string;
  level: number;
  level_verbose: string;
  status: number;
  status_verbose: string;
  customer_id: string | null;
  rule_triggered: string;
  policy_category: number;
  policy_category_verbose: string;
  risk_types: number[];
  risk_type_verboses: string[];
  description: string[];
  identifier: string;
  blockchain: number;
  type: number | null;
  action: string;
}

export interface AddressReport {
  identifier: string;
  blockchain: number;
  blockchain_verbose: string;
  customer_id: string | null;
  type: number | null;
  type_verbose: string | null;
  total_incoming_value: string;
  total_incoming_value_usd: string;
  total_outgoing_value: string;
  total_outgoing_value_usd: string;
  balance: number | string;
  earliest_transaction_time: string | null;
  latest_transaction_time: string | null;
  risk_level: RiskLevelValue;
  risk_level_verbose: string;
  created_at: string;
  updated_at: string;
  originator: Exposure[];
  beneficiary: Exposure[];
  tags: { owner?: Partial<EntityTag>; user?: Partial<EntityTag> };
  custom_tags: string[];
  digital_assets: { name: string; symbol: string }[];
  /** Present when `show_alerts: true` (top 10 priority alerts). */
  alerts?: Alert[];
}

export interface TransactionReport {
  identifier: string;
  blockchain: number;
  blockchain_verbose: string;
  customer_id: string | null;
  type: number | null;
  type_verbose: string | null;
  address: string | null;
  value: string;
  value_usd: string;
  fee: string;
  fee_usd: string;
  risk_level: RiskLevelValue;
  risk_level_verbose: string;
  block_timestamp: string;
  created_at: string;
  updated_at: string;
  digital_assets: { name: string; symbol: string; value: string; value_usd: string }[];
  originator: Exposure[];
  beneficiary: Exposure[];
  alerts?: Alert[];
}

export interface CustomerReport {
  customer_id: string;
  deposit_amount_usd: number;
  withdrawal_amount_usd: number;
  earliest_transaction_time: string | null;
  latest_transaction_time: string | null;
  risk_level: RiskLevelValue;
  risk_level_verbose: string;
  alerts?: Alert[];
}

export interface BlockchainInfo {
  blockchain: number;
  blockchain_verbose: string;
  blockchain_short: string;
  included_in_billing_plan: boolean;
}

export interface DigitalAsset {
  name: string;
  symbol: string;
  contracts: string[];
  type: string;
}

export interface HealthCheck {
  aggregate_status: number;
  aggregate_status_verbose: string;
  statuses_by_blockchain: {
    blockchain: number;
    blockchain_verbose: string;
    status: number;
    status_verbose: string;
    last_synced_block: number;
    last_synced_block_timestamp: string;
    [k: string]: unknown;
  }[];
}

export interface Case {
  id: string;
  name: string;
  status: number;
  status_verbose: string;
  risk_level: number;
  risk_level_verbose: string;
  assigned_to: string;
  open_alerts_count: number;
  is_auto_created_case: boolean;
  updated_at: string;
  created_at: string;
}

export interface CaseComment {
  body: string;
  comment_files: unknown[];
  commenter: string;
  created_at: string;
}

// ---------- Request bodies ----------

export interface ScreenAddressRequest {
  identifier: string;
  blockchain: BlockchainCode;
  customer_id?: string;
  type?: DirectionValue;
  show_alerts?: boolean;
  /** "Rule Tags" in Compass (formerly custom_tags). Send [] to clear. */
  rule_tags?: string[];
}

export interface ScreenTransactionRequest {
  identifier: string;
  blockchain: BlockchainCode;
  customer_id?: string;
  /** Deposit or withdrawal address of the customer. */
  address?: string;
  type?: DirectionValue;
  show_alerts?: boolean;
  /** Enable continuous monitoring for specific addresses in the transaction. */
  related_addresses?: string[];
}

export interface ObjectRef {
  identifier: string;
  blockchain: BlockchainCode;
  customer_id?: string;
  type?: DirectionValue;
}

export interface AlertQuery {
  identifier?: string;
  blockchain?: BlockchainCode;
  customer_id?: string;
  type?: DirectionValue;
  status?: number;
  level?: number;
}

export interface ListQuery {
  risk_level?: number | string;
  page?: number;
  [k: string]: string | number | undefined;
}

// ---------- Webhooks ----------

export type WebhookEvent =
  | { object: { entity_type: "address"; url: string }; data: AddressReport }
  | { object: { entity_type: "transaction"; url: string }; data: TransactionReport }
  | { object: { entity_type: "customer"; url: string }; data: CustomerReport };
