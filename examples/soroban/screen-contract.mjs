// Screen a Soroban contract (C...) address through the Merkle Science API.
//   npm run build && MERKLE_API_KEY=<key> node examples/soroban/screen-contract.mjs [C-address]
//
// Default: Circle CCTP V2 bridge contract on Stellar mainnet. Prints the decision and the raw
// Compass v4.2 /addresses/ response so it can be attached as evidence.
import { MerkleScienceClient, StellarSecurityGuard, isContractId } from "../../dist/index.js";

const address = process.argv[2] ?? "CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T";
if (!isContractId(address)) throw new Error(`${address} is not a valid Soroban contract id`);

const client = new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY });
const guard = new StellarSecurityGuard({ client, screenContracts: true });

const t0 = performance.now();
const check = await guard.screenAddress(address, {}, "contract");
const ms = Math.round(performance.now() - t0);

console.log(JSON.stringify({
  address: check.address,
  decision: check.decision,
  riskLevel: check.riskLevel,
  riskLevelVerbose: check.riskLevelVerbose,
  owner: check.report?.tags?.owner ?? null,
  reasons: check.reasons,
  latencyMs: ms,
  screenedAt: new Date().toISOString(),
  rawResponse: check.report,
}, null, 2));
