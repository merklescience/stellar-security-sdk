// Batch screening: screen a list of Stellar addresses (G..., M..., C...) from a file, one per line
// (or the first column of a CSV), and write results to CSV.
//   npm run build && MERKLE_API_KEY=<key> node examples/batch-screening/batch-screen.mjs addresses.txt results.csv
//
// Uses StellarSecurityGuard.screenAddresses: dedupes, resolves muxed accounts, bounded concurrency,
// and the client-side quota guard (default 100/min) so a large list doesn't trip API rate limits.
import { readFileSync, writeFileSync } from "node:fs";
import { MerkleScienceClient, StellarSecurityGuard, WALLET_POLICY } from "../../dist/index.js";

const [input = "examples/batch-screening/sample-addresses.txt", output = "batch-results.csv"] = process.argv.slice(2);
const addresses = readFileSync(input, "utf8").split(/\r?\n/).map((l) => l.split(",")[0].trim()).filter((l) => /^[GMC][A-Z2-7]{55,68}$/.test(l));

const guard = new StellarSecurityGuard({
  client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY }),
  policy: WALLET_POLICY,
  screenContracts: true,
});

const { checks, summary } = await guard.screenAddresses(addresses, {
  concurrency: 4,
  onProgress: (d, t) => process.stderr.write(`\rscreened ${d}/${t}`),
});
process.stderr.write("\n");

const esc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
const rows = [["address", "decision", "risk_level", "risk_level_verbose", "owner_name", "owner_type", "owner_subtype", "reasons"]];
for (const c of checks) {
  const o = c.report?.tags?.owner ?? {};
  rows.push([c.address, c.decision, c.riskLevel, c.riskLevelVerbose, o.tag_name_verbose, o.tag_type_verbose, o.tag_subtype_verbose, c.reasons.map((r) => r.message).join("; ")]);
}
writeFileSync(output, rows.map((r) => r.map(esc).join(",")).join("\n") + "\n");
console.log(JSON.stringify(summary), `-> ${output}`);
