// Latency report for the Merkle Science address-screening API on Stellar (blockchain 13).
//   npm run build && MERKLE_API_KEY=<key> node scripts/perf-report.mjs [requests=500] [concurrency=2]
//
// Measures client-observed round-trip time of POST /addresses/ (includes network, so it is an
// upper bound on server time). Writes every request to perf-raw.csv and prints P50/P75/P95/P99.
// Note: each call creates/refreshes the address in your Compass workspace and counts against quota.
import { writeFileSync } from "node:fs";
import { MerkleScienceClient, RETRY_INTERACTIVE } from "../dist/index.js";

const N = Number(process.argv[2] ?? 500);
const C = Number(process.argv[3] ?? 2);
const ADDRS = [
  "GCWPECWTFLMUYWCYYODMB7JNLDGWM5UQENFRMO76GAPER6MYA3ITYO6J", "GD6OZZ3VEOQFDGQUJ2DEJUZGSGZTF7ROCVNYSGSAKULTIAIPAYHIZPND",
  "GB33O7V4PSLEV5Y725V3CBCM4WPW6YYJIDA27YUYRKA76LK2ZBNMJREW", "GDQJTJKO6NIR7JEBW3Z37JXVGN5OAKFFYGVFSQYVPUWJNFMPGB24WJID",
  "GCGAMOJOWKGXWP5QS34NAY24AXN57G3ZCVQGSSO6MSDMKESUB66V4YV5", "GABMKJM6I25XI4K7U6XWMULOUQIQ27BCTMLS6BYYSOWKTBUXVRJSXHYQ",
  "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN", "CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T",
];
const client = new MerkleScienceClient({
  apiKey: process.env.MERKLE_API_KEY,
  retry: { ...RETRY_INTERACTIVE, retries: 0 }, // measure raw calls, no retries
  rateLimit: { windows: [{ limit: 100, windowMs: 60_000 }], maxQueueMs: 120_000 },
});

const rows = [];
let i = 0;
async function worker() {
  while (i < N) {
    const n = i++;
    const identifier = ADDRS[n % ADDRS.length];
    const started = new Date().toISOString();
    const t0 = performance.now();
    let status = "ok", err = "";
    try { await client.screenAddress({ identifier, blockchain: 13 }); }
    catch (e) { status = e.status ?? e.name ?? "error"; err = String(e.message).slice(0, 120); }
    rows.push({ n, started, identifier, ms: performance.now() - t0, status, err });
    process.stderr.write(`\r${rows.length}/${N}`);
  }
}
await Promise.all(Array.from({ length: C }, worker));
process.stderr.write("\n");

const ok = rows.filter((r) => r.status === "ok").map((r) => r.ms).sort((a, b) => a - b);
const pct = (p) => ok.length ? Math.round(ok[Math.min(ok.length - 1, Math.ceil((p / 100) * ok.length) - 1)]) : null;
writeFileSync("perf-raw.csv", "n,started_at,identifier,latency_ms,status,error\n" +
  rows.sort((a, b) => a.n - b.n).map((r) => [r.n, r.started, r.identifier, r.ms.toFixed(1), r.status, JSON.stringify(r.err)].join(",")).join("\n") + "\n");
console.log(JSON.stringify({
  endpoint: "POST /api/v4.2/addresses/", blockchain: 13, method: "client-observed round trip, nearest-rank percentiles",
  requests: rows.length, succeeded: ok.length, failed: rows.length - ok.length,
  p50_ms: pct(50), p75_ms: pct(75), p95_ms: pct(95), p99_ms: pct(99), max_ms: ok.length ? Math.round(ok.at(-1)) : null,
  window: { from: rows.map((r) => r.started).sort()[0], to: new Date().toISOString() }, raw: "perf-raw.csv",
}, null, 2));
