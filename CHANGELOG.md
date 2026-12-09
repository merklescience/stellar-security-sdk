# Changelog

## 0.1.0 - 2026-12-09

First public release.

- `MerkleScienceClient`: typed client for the Merkle Science Compass API v4.2 (addresses, transactions, customers, cases, alerts, reports, reference data) with retries, `Retry-After` handling and a client-side quota guard
- `StellarSecurityGuard`: allow / warn / block decisions for Stellar addresses (G..., M..., C...), pre-sign `preflight` across every counterparty in a transaction, deposit screening by transaction hash, caching
- `screenAddresses`: batch screening for bulk address checks with dedupe, muxed-account resolution and bounded concurrency
- Stellar utilities: StrKey validation (CRC16), muxed account resolution (SEP-23), secret-seed detection, counterparty extraction for payments, path payments, claimable balances, trustlines, offers, clawback, sponsorship and Soroban `invokeHostFunction`
- `createSecurityHandler`: drop-in backend HTTP API so the API key never reaches the client; `SecurityClient` browser entry
- `createWebhookHandler`: constant-time `X-WEBHOOK-KEY` verification for risk-change webhooks
- Examples: Decaf-style wallet (send flow, backend, deposit monitor), Soroban contract screening, batch screening
- `scripts/perf-report.mjs`: reproducible latency report (P50/P75/P95/P99 plus raw CSV)
