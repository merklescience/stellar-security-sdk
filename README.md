# Merkle Science Security SDK for Stellar

[![ci](https://github.com/merklescience/stellar-security-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/merklescience/stellar-security-sdk/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@merklescience/stellar-security-sdk.svg)](https://www.npmjs.com/package/@merklescience/stellar-security-sdk)

Plug Stellar wallets and dApps into Merkle Science risk intelligence: screen recipients as they're typed, preflight every transaction before it's signed, screen Soroban contracts and incoming deposits, batch-screen address lists, and react to risk changes by webhook.

Built on the Merkle Science Compass API v4.2 (Stellar = blockchain code `13`). Zero runtime dependencies. Node 18+, Deno, Bun, Cloudflare Workers, Next.js, browsers and React Native.

- Pre-sign counterparty screening for payments, path payments, claimable balances, account merges, trustlines, offers, clawback, sponsorships, asset issuers and Soroban `invokeHostFunction` contracts
- G... accounts, M... muxed accounts (resolved to the base account) and C... Soroban contract ids
- Batch screening for bulk address checks
- Allow / warn / block policy engine on Merkle Science risk levels, alerts and entity types
- Backend HTTP handler so the API key never reaches the client
- Retries with backoff, client-side quota guard, caching, constant-time webhook verification

Developed with support from the Stellar Community Fund (SCF #41, "Security Layer for Soroban Growth").

## Install

```bash
npm i @merklescience/stellar-security-sdk
# optional, to parse XDR and build transactions
npm i @stellar/stellar-sdk
```

You need a Merkle Science API key (Compass > workspace settings > API Keys). Stellar builders can get a complimentary key through the SDF grant programme: https://events.merklescience.com/freemium-transaction-monitoring

## Quickstart

```ts
import { MerkleScienceClient, StellarSecurityGuard } from "@merklescience/stellar-security-sdk";

const guard = new StellarSecurityGuard({
  client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY! }),
});

const check = await guard.screenAddress("GCMRRUFXFTXFI5G5O2J522FUYL7LZSRQK6NJ2WSG67C5B22IIWXPUBAJ");
// { address, decision: "allow" | "warn" | "block", riskLevel, riskLevelVerbose, reasons, report }
```

## Wallet integration (backend + wallet)

```ts
// backend - holds the API key
import { MerkleScienceClient, StellarSecurityGuard, createSecurityHandler, WALLET_POLICY } from "@merklescience/stellar-security-sdk";
const guard = new StellarSecurityGuard({ client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY! }), policy: WALLET_POLICY });
export const POST = createSecurityHandler({ guard, basePath: "/api/security", authorize });

// wallet - no API key
import { SecurityClient } from "@merklescience/stellar-security-sdk/browser";
const security = new SecurityClient({ endpoint: "/api/security" });
const verdict = await security.preflight({ transaction: tx }); // decision: "allow" | "warn" | "block"
```

| Moment | SDK call | Typical UX |
|---|---|---|
| Recipient entered, pasted or scanned | `security.screenAddress(addr)` | Inline risk badge |
| Right before signing | `security.preflight({ transaction })` | Block, or warn with "Send anyway" |
| dApp, SEP-7 or WalletConnect signing request | `security.preflight({ xdr, networkPassphrase })` | Risk shown on the approval sheet |
| Funds arrive | `guard.screenTransaction(hash, { direction: "incoming" })` | Hold or clear the deposit |
| Merkle Science re-scores a counterparty | `createWebhookHandler` | Freeze, notify, invalidate cache |

## Soroban contracts

```ts
const guard = new StellarSecurityGuard({ client, screenContracts: true });
const c = await guard.screenAddress("CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T", {}, "contract");
// Circle CCTP V2 bridge contract: owner DeFi / Bridges
```

With `screenContracts: true`, `preflight` also screens the contract invoked by `invokeHostFunction` operations (pass `{ resolveContract }` as the third argument to `preflight`).

## Batch screening

```ts
const { checks, summary } = await guard.screenAddresses(addresses, { concurrency: 4 });
// summary: { allow, warn, block, total, durationMs }
```

Dedupes (including muxed variants of the same account), respects the client quota guard and never throws: per-address failures resolve to `policy.onError`. CLI version: `examples/batch-screening/batch-screen.mjs`.

## Examples

| Path | What it shows |
|---|---|
| [examples/decaf-style-wallet](examples/decaf-style-wallet) | Consumer wallet: backend handler, send flow with pre-sign preflight, deposit monitor |
| [examples/soroban/screen-contract.mjs](examples/soroban/screen-contract.mjs) | Screen a Soroban C... contract and print the raw API response |
| [examples/batch-screening/batch-screen.mjs](examples/batch-screening/batch-screen.mjs) | Screen a list of addresses and write a CSV |
| [samples/run-samples.mjs](samples/run-samples.mjs) | Live smoke test across risk levels, muxed accounts and policies |
| [scripts/perf-report.mjs](scripts/perf-report.mjs) | Latency report: P50/P75/P95/P99 plus raw per-request CSV |

```bash
npm install && npm run build
MERKLE_API_KEY=... node examples/soroban/screen-contract.mjs
MERKLE_API_KEY=... node examples/batch-screening/batch-screen.mjs examples/batch-screening/sample-addresses.txt results.csv
MERKLE_API_KEY=... node scripts/perf-report.mjs 500 2
```

## Documentation

- Full SDK reference: [docs/API_REFERENCE.md](docs/API_REFERENCE.md)
- Merkle Science API reference: https://docs.merklescience.com

## Development

```bash
npm install
npm test     # builds with tsc, then runs the node:test suite against a mocked API
```

## Security

The API key is a server secret: the `/browser` entry has no key parameter, raw reports (entity names, exposures) are stripped from HTTP responses unless `exposeReports: true`, secret seeds pasted into an address field are detected locally and never sent. See [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

Apache-2.0. See [LICENSE](LICENSE).
