# Merkle Science Security SDK for Stellar - API Reference

Version 0.1.0 - `@merklescience/stellar-security-sdk`

Built on the Merkle Science Compass API v4.2 (`https://api.merklescience.com/api/v4.2/`). Zero runtime dependencies. Works with Node 18+, Deno, Bun, Cloudflare Workers, Next.js, browsers and React Native.

## Contents

1. Architecture
2. Install
3. Quickstart
4. Server: `MerkleScienceClient`
5. Server: `StellarSecurityGuard`
6. Risk policy
7. Server: `createSecurityHandler` (HTTP API for your front-end)
8. Client: `SecurityClient` (`/browser` entry)
9. Stellar utilities
10. Webhooks
11. Errors, retries and rate limits
12. Reference tables
13. Wallet integration guide (Decaf-style wallet)
14. Security checklist

---

## 1. Architecture

```
 Wallet / dApp (browser, mobile)            Your backend                         Merkle Science
 ------------------------------            ----------------------------          ----------------
 SecurityClient  -- POST /screen/* ----->  createSecurityHandler                 Compass API v4.2
   - validates StrKey locally              StellarSecurityGuard  -- X-API-KEY -> /addresses/
   - extracts counterparties on-device       - policy -> allow/warn/block        /transactions/
                                             - cache, rate limit, retries        /customers/ ...
                                           createWebhookHandler  <-- X-WEBHOOK-KEY -- risk updates
```

The Merkle Science API key is a server secret. The SDK is split so the key never ships to users:

| Entry point | Runs on | Holds API key |
|---|---|---|
| `@merklescience/stellar-security-sdk` | Backend | Yes |
| `@merklescience/stellar-security-sdk/browser` | Wallet / dApp | No |

## 2. Install

```bash
npm i @merklescience/stellar-security-sdk
# optional, for XDR parsing and building transactions
npm i @stellar/stellar-sdk
```

Get an API key in Compass: workspace settings > API Keys.

## 3. Quickstart

```ts
import { MerkleScienceClient, StellarSecurityGuard } from "@merklescience/stellar-security-sdk";

const guard = new StellarSecurityGuard({
  client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY! }),
});

const check = await guard.screenAddress("GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");
// { address, decision: "allow" | "warn" | "block", riskLevel, riskLevelVerbose, reasons, report }
```

---

## 4. `MerkleScienceClient`

Typed 1:1 wrapper over the Compass REST API.

```ts
new MerkleScienceClient(options: MerkleScienceClientOptions)
```

| Option | Type | Default | Notes |
|---|---|---|---|
| `apiKey` | `string` | required | Sent as `X-API-KEY`. Server-side only. |
| `baseUrl` | `string` | `https://api.merklescience.com/api/v4.2/` | |
| `timeoutMs` | `number` | `15000` | Per attempt. |
| `retry` | `RetryOptions` | `RETRY_INTERACTIVE` | `{ retries, delaysMs, jitter }`. |
| `rateLimit` | `false \| { windows?, maxQueueMs? }` | 100/min, 1,000/h, 10,000/day, queue up to 5s | Client-side quota guard. |
| `fetch` | `typeof fetch` | global `fetch` | Inject for tests or custom agents. |
| `userAgent` | `string` | SDK name/version | |

### Addresses

| Method | HTTP | Returns |
|---|---|---|
| `screenAddress(req)` | `POST /addresses/` | `AddressReport` |
| `listAddresses(query?)` | `GET /addresses/` | `Paginated<AddressReport>` |
| `archiveAddress(ref)` | `POST /addresses/archive/` | `{ info }` |
| `addressReportPdf(ref & { sections? })` | `POST /addresses/report/` | `ArrayBuffer` (PDF) |
| `getAddressAlerts(query?)` | `GET /addresses/alerts/` | `Paginated<Alert>` |
| `resolveAddressAlerts(ref & { id? })` | `POST /addresses/alerts/resolve/` | `{ info }` |

`ScreenAddressRequest`

| Field | Type | Required | Description |
|---|---|---|---|
| `identifier` | `string` | yes | Address to assess. For Stellar, a `G...` account (resolve `M...` first - the guard does this for you). |
| `blockchain` | `number` | yes | Blockchain code. Stellar = `13`. |
| `customer_id` | `string` | no | Link the address to a customer profile. |
| `type` | `1 \| 2` | no | `1` deposit address of the customer, `2` withdrawal destination. Requires `customer_id`. |
| `show_alerts` | `boolean` | no | Include the top 10 priority alerts in the response. |
| `rule_tags` | `string[]` | no | Compass "Rule Tags". Send `[]` to clear. |

`AddressReport` (abridged)

```ts
{
  identifier, blockchain, blockchain_verbose, customer_id, type, type_verbose,
  total_incoming_value, total_incoming_value_usd, total_outgoing_value, total_outgoing_value_usd,
  balance, earliest_transaction_time, latest_transaction_time,
  risk_level: 0-5, risk_level_verbose,
  originator: Exposure[], beneficiary: Exposure[],   // { tag_type_verbose, tag_subtype_verbose, tag_name_verbose, total_value_usd, exposure_type }
  tags: { owner, user }, custom_tags, digital_assets: [{ name, symbol }],
  alerts?: Alert[], created_at, updated_at
}
```

### Transactions

| Method | HTTP | Returns |
|---|---|---|
| `screenTransaction(req)` | `POST /transactions/` | `TransactionReport` |
| `listTransactions(query?)` | `GET /transactions/` | `Paginated<TransactionReport>` |
| `archiveTransaction(ref)` | `POST /transactions/archive/` | `{ info }` |
| `transactionReportPdf(ref)` | `POST /transactions/report/` | `ArrayBuffer` |

`ScreenTransactionRequest`: `identifier` (tx hash, required), `blockchain` (required), `customer_id`, `address` (customer's deposit/withdrawal address), `type` (`1`/`2`), `show_alerts`, `related_addresses` (enable continuous monitoring for specific addresses).

`TransactionReport` adds `address, value, value_usd, fee, fee_usd, block_timestamp, digital_assets[{ name, symbol, value, value_usd }]`.

### Customers

| Method | HTTP |
|---|---|
| `screenCustomer({ customer_id, show_alerts? })` | `POST /customers/` |
| `listCustomers({ risk_level?, q? })` | `GET /customers/` |
| `customerReportPdf(customer_id, sections?)` | `POST /customers/report/` |

### Cases

| Method | HTTP |
|---|---|
| `listCases()` | `GET /cases/` |
| `getCase(id)` | `GET /cases/{id}/` |
| `updateCase(id, { name?, status?, assigned_to? })` | `PATCH /cases/{id}/` |
| `getCaseComments(id)` / `addCaseComment(id, body)` | `GET` / `POST /cases/{id}/comments/` |
| `getCaseAddresses(id)` / `addCaseAddress(id, ref)` | `GET` / `POST /cases/{id}/addresses/` |
| `getCaseTransactions(id)` / `addCaseTransaction(id, ref)` | `GET` / `POST /cases/{id}/transactions/` |
| `getCaseCustomers(id)` / `addCaseCustomer(id, customer_id)` | `GET` / `POST /cases/{id}/customers/` |

### Reference data

| Method | HTTP |
|---|---|
| `getBlockchains()` | `GET /blockchains/` |
| `getDigitalAssets(blockchain)` | `GET /blockchains/{blockchain}/digital-assets/` |
| `getAlertStatuses()` | `GET /alert-statuses/` |
| `healthCheck()` | `GET /health-check/` - per-chain sync status |

### Low-level

```ts
client.request<T>(method: "GET" | "POST" | "PATCH", path: string, body?, query?, responseType?: "json" | "binary"): Promise<T>
```

---

## 5. `StellarSecurityGuard`

Turns Merkle Science reports into wallet decisions.

```ts
new StellarSecurityGuard(options: StellarSecurityGuardOptions)
```

| Option | Type | Default |
|---|---|---|
| `client` | `MerkleScienceClient` | required |
| `policy` | `RiskPolicy` | see section 6 |
| `cacheTtlMs` | `number` | `600000` (10 min). `0` disables. |
| `concurrency` | `number` | `4` parallel screens per preflight |
| `showAlerts` | `boolean` | `true` |
| `screenRoles` | `CounterpartyRole[]` | all except `operation_source` |
| `screenContracts` | `boolean` | `false` (enable if your plan covers Soroban contract ids) |
| `blockchain` | `number` | `13` (Stellar) |

### `screenAddress(address, ctx?, role?) => Promise<AddressCheck>`

Accepts `G...`, `M...` (resolved to base account) or `C...`. Rejects secret seeds (`S...`) and malformed keys locally without calling the API. Never throws on API failure - returns `policy.onError`.

`ctx: { customerId?: string; direction?: "incoming" | "outgoing" }` - with `customerId`, `outgoing` maps to `type: 2`, `incoming` to `type: 1`.

```ts
interface AddressCheck {
  address: string;              // normalised G.../C...
  role?: CounterpartyRole;
  decision: "allow" | "warn" | "block";
  riskLevel: number | null;     // 0-5
  riskLevelVerbose: string | null;
  reasons: Reason[];
  report?: AddressReport;       // server-side only
  cached?: boolean;
}
```

### `preflight(tx, ctx?, extract?) => Promise<Verdict>`

Pre-sign check. Extracts every counterparty from a parsed `Transaction` / `FeeBumpTransaction` (see `extractCounterparties`), screens them in parallel and returns the worst decision.

```ts
interface Verdict {
  decision: "allow" | "warn" | "block";
  riskLevel: number | null;   // max across checks
  reasons: Reason[];
  checks: AddressCheck[];
  screenedAt: string;          // ISO timestamp - store for audit
}
```

### `screenCounterparties(list, ctx?) => Promise<Verdict>`

Same as `preflight` for a pre-extracted `{ address, role }[]`. Only `destination` entries are linked to the customer; issuers/contracts are screened unlinked.

### `screenAddresses(addresses, ctx?) => Promise<{ checks, summary }>`

Batch screening for bulk address checks (onboarding backfills, periodic rescreens, list imports). Accepts `G...`, `M...` and `C...`; dedupes after resolving muxed accounts; screens with bounded concurrency through the client quota guard. `ctx` adds `concurrency` and `onProgress(done, total)`. Returns one `AddressCheck` per unique address in input order and `summary: { allow, warn, block, total, durationMs }`. Never throws.

### `screenTransaction(hash, ctx?) => Promise<TransactionCheck>`

Screen a settled transaction (deposit monitoring). `ctx` adds `customerAddress`. Also registers the transaction in Compass for continuous monitoring.

### `invalidate(address?)`

Drop cached results for one address (or all). Call from your webhook handler.

---

## 6. Risk policy

```ts
interface RiskPolicy {
  blockAtRiskLevel?: number;   // default 4 (High)
  warnAtRiskLevel?: number;    // default 3 (Medium)
  blockAtAlertLevel?: number;  // default 4
  warnAtAlertLevel?: number;   // default 3
  blockEntityTypes?: string[]; // default ["sanction"] - matched against the owner entity type/subtype
  onError?: Decision;          // default "warn"
  allowlist?: string[];        // always allow (your hot wallets, trusted anchors)
  denylist?: string[];         // always block
  entityCaps?: { ownerType: string; ownerSubtype?: string; maxDecision: Decision }[]; // default []
}
```

`WALLET_POLICY` caps KYC'd exchanges (owner type "Exchange", subtype "Mandatory KYC and AML") at `warn`. Large regulated exchanges often score High or Critical from indirect exposure, and a self-custody user sending to one is usually funding their own exchange account. Applied to a Compass export of 26 screened Stellar addresses, the default policy blocked OKX, Nexo, Bybit and Crypto.com hot wallets; `WALLET_POLICY` turns those into warnings while scam, phishing and high-risk-organization addresses still block. Caps never apply when the owner itself matches `blockEntityTypes` (e.g. a sanctioned entity).

```ts
new StellarSecurityGuard({ client, policy: { ...WALLET_POLICY, onError: "warn" } });
```

Evaluation order: secret seed / invalid -> denylist -> allowlist -> risk level -> alerts -> entity type. The final decision is the most severe reason.

`Reason.code`: `risk_level | alert | entity_type | entity_cap | denylist | allowlist | invalid_address | secret_seed | screening_unavailable`.

Helpers: `evaluateReport(report, resolvePolicy(p))`, `worst(...decisions)`, `DEFAULT_POLICY`, `WALLET_POLICY`.

---

## 7. `createSecurityHandler` - HTTP API for your front-end

A Fetch-API handler `(Request) => Promise<Response>`. Mount it in Next.js, Workers, Hono, Bun, Deno, or Express via `toNodeHandler`.

```ts
createSecurityHandler({
  guard,
  basePath: "/api/security",
  authorize: async (req) => ({ customerId: (await session(req)).userId }), // null => 401
  parseTransaction: (xdr, np) => TransactionBuilder.fromXDR(xdr, np),       // enables { xdr } preflight
  allowedOrigins: ["https://app.yourwallet.com"],
  exposeReports: false,       // default - entity attribution stays on the server
  maxCounterparties: 25,
});
```

### Endpoints

All `POST`, JSON in/out, `Cache-Control: no-store`.

`POST {basePath}/screen/address`

```json
{ "address": "G...", "direction": "outgoing" }
```

Response: `AddressCheck` (without `report`).

```json
{
  "address": "GBAD...",
  "role": null,
  "decision": "block",
  "riskLevel": 5,
  "riskLevelVerbose": "Critical",
  "reasons": [{ "code": "risk_level", "decision": "block", "address": "GBAD...", "message": "Risk level Critical (5)" }],
  "cached": false
}
```

`POST {basePath}/screen/transaction`

```json
{ "hash": "3389e9f0f1a65f19736cacf544c2e825313e8447f569233bb8db39aa607c8889", "direction": "incoming", "customerAddress": "G..." }
```

Response: `TransactionCheck` - `{ hash, decision, riskLevel, riskLevelVerbose, reasons }`.

`POST {basePath}/preflight`

```json
{ "xdr": "AAAAAgAAAAB...", "networkPassphrase": "Public Global Stellar Network ; September 2015" }
```

or

```json
{ "counterparties": [{ "address": "G...", "role": "destination" }, { "address": "G...", "role": "asset_issuer" }] }
```

Response: `Verdict`.

| Status | Body | When |
|---|---|---|
| 200 | result | Screened (including policy-driven failures, which come back as `decision` + `screening_unavailable`) |
| 400 | `{ "error": "invalid_json" \| "address_required" \| "hash_required" \| "invalid_xdr" \| "xdr_not_supported" \| "xdr_or_counterparties_required" }` | Bad request |
| 401 | `{ "error": "unauthorized" }` | `authorize` returned falsy |
| 404 / 405 | `not_found` / `method_not_allowed` | |

---

## 8. `SecurityClient` (`/browser`)

```ts
import { SecurityClient, describeDecision } from "@merklescience/stellar-security-sdk/browser";

const security = new SecurityClient({
  endpoint: "https://api.yourwallet.com/api/security",
  getHeaders: async () => ({ Authorization: `Bearer ${token}` }),
  onError: "warn",      // decision if your backend is unreachable
  timeoutMs: 10000,
});
```

| Method | Description |
|---|---|
| `screenAddress(address, direction?)` | Local StrKey validation first (secret seeds and typos never leave the device), then `/screen/address`. |
| `screenTransaction(hash, customerAddress?)` | `/screen/transaction`. |
| `preflight({ xdr, networkPassphrase })` | Server parses the XDR. |
| `preflight({ transaction, extract? })` | Counterparties extracted on-device; only addresses are sent. |
| `describeDecision(decision)` | Default user-facing copy `{ title, body }`. |

The browser entry also re-exports the Stellar utilities in section 9. Methods never throw; failures resolve to `onError`.

---

## 9. Stellar utilities

| Function | Description |
|---|---|
| `strKeyKind(key)` | `"account" \| "muxed" \| "contract" \| "secret" \| "unknown"` - full CRC16 + canonical encoding check. |
| `isAccountId` / `isMuxedAccount` / `isContractId` / `isSecretSeed` | Predicates. |
| `toBaseAccount(key)` | `M...` -> `{ account: "G...", muxedId }`; `G...` -> `{ account }`; else `null`. |
| `encodeStrKey(version, payload)` | Low-level encoder. |
| `isTransactionHash(hash)` | 64 hex chars. |
| `extractCounterparties(tx, opts?)` | See below. |

### `extractCounterparties(tx, { includeAssetIssuers = true, resolveContract? })`

Returns `Counterparty[]` - `{ address, raw, muxedId?, role, operationIndex, operationType, asset?, amount? }`, deduplicated by address and role, excluding the transaction's own source.

| Operation | Roles extracted |
|---|---|
| `payment` | destination, asset_issuer |
| `pathPaymentStrictSend` / `pathPaymentStrictReceive` | destination, issuers of send/dest/path assets |
| `createAccount`, `accountMerge` | destination |
| `createClaimableBalance` | every claimant as destination, asset_issuer |
| `changeTrust` | asset_issuer (incl. both legs of a liquidity pool share) |
| `allowTrust`, `setTrustLineFlags` | trustor, asset_issuer |
| `beginSponsoringFutureReserves` | sponsored |
| `clawback` | clawback_from |
| `manageSellOffer`, `manageBuyOffer`, `createPassiveSellOffer` | issuers of selling/buying assets |
| `invokeHostFunction` | contract (when `resolveContract` is supplied) |
| any op with a different `source` | operation_source |

Fee-bump transactions are unwrapped to the inner transaction.

---

## 10. Webhooks

Configure in Compass: Settings > Notifications. Merkle Science sends a JSON `POST` when the risk level of a transaction, address or customer changes, with your static key in `X-WEBHOOK-KEY`.

```ts
import { createWebhookHandler } from "@merklescience/stellar-security-sdk";

export const POST = createWebhookHandler({
  webhookKey: process.env.MERKLE_WEBHOOK_KEY!,
  onAddress: async (a) => { guard.invalidate(a.identifier); /* hold accounts, alert ops */ },
  onTransaction: async (t) => {},
  onCustomer: async (c) => {},
});
```

Payload:

```json
{ "object": { "entity_type": "address", "url": "https://..." }, "data": { "identifier": "G...", "blockchain": 13, "risk_level": 4, "...": "..." } }
```

`verifyWebhook(headers, rawBody, key)` is available for custom frameworks. The key is compared in constant time; failures throw `WebhookVerificationError` (handler returns 401).

---

## 11. Errors, retries and rate limits

| Error | When | `retryable` |
|---|---|---|
| `AuthenticationError` | 401 / 403 | no |
| `ValidationError` | 400 / 404 / 422, or bad SDK config | no |
| `RateLimitError` | 429, or local quota guard would wait longer than `maxQueueMs` (`retryAfterMs` set) | yes (API 429 only) |
| `NetworkError` | timeout, DNS, connection reset | yes |
| `MerkleScienceError` | base class; 5xx are retryable | 5xx / 408 |

Retry presets:

| Preset | Delays | Use for |
|---|---|---|
| `RETRY_INTERACTIVE` (default) | 500ms, 2s | user is waiting on "Send" |
| `RETRY_BACKGROUND` | 30s, 300s, 3,000s, 30,000s (Merkle Science recommendation) | deposit workers, batch rescreens |

`Retry-After` on 429 is honoured. Default API quota: 100 calls/min, 1,000/hour, 10,000/day (contact your account manager for more). The guard's cache (10 min default) keeps repeat screens of the same address off your quota.

---

## 12. Reference tables

Risk levels (`risk_level`): 0 No Risk Detected, 1 Info, 2 Caution, 3 Medium, 4 High, 5 Critical.

Alert levels (`level`): 1 Info, 2 Caution, 3 Medium, 4 High, 5 Critical.

Direction (`type`): 1 Deposit, 2 Withdrawal.

Blockchain codes (subset; call `getBlockchains()` for the live list): Bitcoin 0, Ethereum 1, Bitcoin SV 5, Dogecoin 6, Zilliqa 7, BNB Smart Chain 8, Polygon 9, Tron 10, Cardano 11, Polkadot 12, Stellar 13, Hedera 14, Cronos 15, Optimism 16, Arbitrum 17.

Constants exported: `Blockchain`, `RiskLevel`, `AlertLevel`, `Direction`.

---

## 13. Wallet integration guide (Decaf-style wallet)

A consumer Stellar wallet (USDC payments, cash in/out through anchors, dApp signing) has four touch points. Full code in `examples/decaf-style-wallet/`.

| # | Moment | SDK call | Typical UX |
|---|---|---|---|
| 1 | User enters / pastes / scans a recipient | `security.screenAddress(addr)` | Inline badge under the field |
| 2 | Right before signing any transaction | `security.preflight({ transaction })` | Block, or warn with "Send anyway" |
| 3 | dApp / SEP-7 / WalletConnect signing request | `security.preflight({ xdr, networkPassphrase })` | Show risk on the approval sheet |
| 4 | Funds arrive | `guard.screenTransaction(hash, { direction: "incoming" })` in a worker | Hold or clear the deposit |
| + | Merkle re-scores a counterparty later | `createWebhookHandler` | Freeze, notify, invalidate cache |

### Backend

```ts
const guard = new StellarSecurityGuard({
  client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY! }),
  policy: { ...WALLET_POLICY, blockEntityTypes: ["sanction", "darknet", "ransomware", "terror"], onError: "warn", allowlist: [ANCHOR_ACCOUNT] },
});

app.use("/api/security", toNodeHandler(createSecurityHandler({
  guard,
  basePath: "/api/security",
  authorize: async (req) => { const s = await verifySession(req.headers.get("authorization")); return s ? { customerId: s.userId } : null; },
  parseTransaction: (x, np) => TransactionBuilder.fromXDR(x, np),
})));
```

### Send flow

```ts
const tx = new TransactionBuilder(account, { fee: "1000", networkPassphrase: Networks.PUBLIC })
  .addOperation(Operation.payment({ destination: to, asset: USDC, amount }))
  .setTimeout(120).build();

const verdict = await security.preflight({ transaction: tx });
if (verdict.decision === "block") return showBlocked(verdict);
if (verdict.decision === "warn" && !(await userConfirms(verdict.reasons))) return;
tx.sign(keypair);
await horizon.submitTransaction(tx);
```

### Deposit monitoring

```ts
horizon.payments().forAccount(userAccount).cursor("now").stream({
  onmessage: async (p) => {
    if (p.to !== userAccount) return;
    const c = await guard.screenTransaction(p.transaction_hash, { customerId, direction: "incoming", customerAddress: userAccount });
    if (c.decision === "block") await holdDeposit(customerId, p.transaction_hash, c.reasons);
  },
});
```

### Recommended policy by flow

| Flow | `onError` | Block at | Notes |
|---|---|---|---|
| Self-custody send | `warn` | High (4) | Warn on Medium; let users proceed with an explicit confirmation. |
| Custodial withdrawal / anchor cash-out | `block` | High (4) | Regulated flow - fail closed, route to manual review. |
| dApp signing | `warn` | High (4) | Also enable `screenContracts` if covered by your plan. |
| Deposits | `warn` | High (4) | Hold rather than reject - funds already on-chain. |

---

## 14. Security checklist

- API key only on the server; the browser entry has no key parameter.
- `authorize` derives `customerId` from your session - clients can't attribute screens to other users.
- Raw reports (entity names, exposures) are stripped from HTTP responses unless `exposeReports: true`.
- Secret seeds pasted into an address field are detected and never sent anywhere.
- Muxed accounts are resolved to the on-chain account before screening, so a memo id can't hide a flagged account.
- Verify `X-WEBHOOK-KEY` on every webhook (the handler does it in constant time).
- Log `Verdict.screenedAt` and `reasons` with the transaction hash for audit.
