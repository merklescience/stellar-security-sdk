// Live smoke test against the Merkle Science API.
//   cd sdk && npm run build && MERKLE_API_KEY=<sandbox key> node samples/run-samples.mjs
// Note: POST /addresses/ creates or refreshes each address in your Compass workspace.
import {
  MerkleScienceClient,
  StellarSecurityGuard,
  WALLET_POLICY,
  encodeStrKey,
  toBaseAccount,
} from "../dist/index.js";

const apiKey = process.env.MERKLE_API_KEY;
if (!apiKey) {
  console.error("Set MERKLE_API_KEY");
  process.exit(1);
}

const client = new MerkleScienceClient({ apiKey });
const guard = new StellarSecurityGuard({ client });
const walletGuard = new StellarSecurityGuard({ client, policy: WALLET_POLICY });

const A = {
  bybit: "GD6OZZ3VEOQFDGQUJ2DEJUZGSGZTF7ROCVNYSGSAKULTIAIPAYHIZPND", // Critical, KYC'd exchange
  scam: "GCMRRUFXFTXFI5G5O2J522FUYL7LZSRQK6NJ2WSG67C5B22IIWXPUBAJ", // High, impersonation scam
  stellarOrg: "GABMKJM6I25XI4K7U6XWMULOUQIQ27BCTMLS6BYYSOWKTBUXVRJSXHYQ", // No risk
  usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

// Muxed (M...) version of the scam address with memo id 12345 - should still be caught
const ed = (() => {
  const ALPH = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, val = 0; const out = [];
  for (const c of A.scam) { val = (val << 5) | ALPH.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Uint8Array.from(out).subarray(1, 33);
})();
const id = new Uint8Array(8); new DataView(id.buffer).setBigUint64(0, 12345n);
const muxedScam = encodeStrKey(12 << 3, Uint8Array.from([...ed, ...id]));
console.assert(toBaseAccount(muxedScam).account === A.scam, "muxed decode mismatch");

const row = (label, c) =>
  console.log(`${label.padEnd(26)} ${c.decision.padEnd(6)} ${String(c.riskLevelVerbose ?? "-").padEnd(17)} ${c.reasons.map((r) => r.message).join("; ")}`);

console.log("\n== Reference data");
const chains = await client.getBlockchains();
console.log("Stellar entry:", chains.results.find((c) => /stellar/i.test(c.blockchain_verbose)));
const health = await client.healthCheck();
console.log("Health:", health.aggregate_status_verbose, "| Stellar:",
  health.statuses_by_blockchain?.find((s) => s.blockchain === 13));

console.log("\n== Address screening (default policy)");
for (const [k, v] of Object.entries(A)) row(k, await guard.screenAddress(v));
row("scam via muxed M...", await guard.screenAddress(muxedScam));
row("pasted secret seed", await guard.screenAddress(encodeStrKey(18 << 3, new Uint8Array(32))));

console.log("\n== Same addresses, WALLET_POLICY");
for (const [k, v] of Object.entries(A)) row(k, await walletGuard.screenAddress(v));

console.log("\n== Raw report sample (bybit)");
const raw = (await guard.screenAddress(A.bybit)).report;
console.log(JSON.stringify({ ...raw, originator: raw?.originator?.slice(0, 3), beneficiary: raw?.beneficiary?.slice(0, 3) }, null, 2));

console.log("\n== Pre-sign preflight of a 3-op transaction");
const tx = {
  source: A.stellarOrg,
  operations: [
    { type: "payment", destination: A.usdcIssuer, asset: { code: "USDC", issuer: A.usdcIssuer }, amount: "25" },
    { type: "pathPaymentStrictSend", destination: muxedScam, sendAsset: { code: "XLM", isNative: () => true }, destAsset: { code: "USDC", issuer: A.usdcIssuer }, destMin: "10" },
    { type: "createAccount", destination: A.bybit, startingBalance: "5" },
  ],
};
const v = await walletGuard.preflight(tx, { customerId: "sdk-sample-user" });
console.log("Verdict:", v.decision, "| max risk:", v.riskLevel);
for (const c of v.checks) row(`${c.role}`, c);
