/**
 * Wallet backend (Node 18+ / Express). Holds the Merkle Science API key and exposes
 * a narrow screening API to the mobile/web wallet.
 *
 *   npm i express @stellar/stellar-sdk @merklescience/stellar-security-sdk
 *   MERKLE_API_KEY=... MERKLE_WEBHOOK_KEY=... node server.js
 */
import express from "express";
import { TransactionBuilder, Address, xdr } from "@stellar/stellar-sdk";
import {
  MerkleScienceClient,
  StellarSecurityGuard,
  createSecurityHandler,
  createWebhookHandler,
  toNodeHandler,
  RiskLevel,
} from "@merklescience/stellar-security-sdk";
import { verifySession, holdAccount, notifyUser, auditLog } from "./your-app.js"; // your own code

const client = new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY! });

export const guard = new StellarSecurityGuard({
  client,
  policy: {
    blockAtRiskLevel: RiskLevel.High, // 4
    warnAtRiskLevel: RiskLevel.Medium, // 3
    blockEntityTypes: ["sanction", "darknet", "ransomware", "terror"],
    onError: "warn", // don't strand user funds during an outage; flip to "block" for regulated flows
    allowlist: [
      // Your own hot/treasury wallets and trusted anchors (e.g. your SEP-24 / cash-out partner)
    ],
  },
  cacheTtlMs: 10 * 60_000,
});

const security = createSecurityHandler({
  guard,
  basePath: "/api/security",
  allowedOrigins: ["https://app.yourwallet.com"],
  // The customer id comes from YOUR session, never from the request body.
  authorize: async (req) => {
    const session = await verifySession(req.headers.get("authorization"));
    return session ? { customerId: session.userId } : null;
  },
  parseTransaction: (envelope, passphrase) => TransactionBuilder.fromXDR(envelope, passphrase) as any,
  extract: {
    // Soroban: screen the contract being invoked (enable screenContracts on the guard to use it)
    resolveContract: (op) => {
      const f = op.func as xdr.HostFunction | undefined;
      return f?.switch().name === "hostFunctionTypeInvokeContract"
        ? Address.fromScAddress(f.invokeContract().contractAddress()).toString()
        : undefined;
    },
  },
});

const webhooks = createWebhookHandler({
  webhookKey: process.env.MERKLE_WEBHOOK_KEY!,
  // Continuous monitoring: Merkle Science re-scores addresses as new intel lands.
  onAddress: async (a) => {
    guard.invalidate(a.identifier);
    await auditLog("merkle.address.updated", a);
    if (a.customer_id && a.risk_level >= RiskLevel.High) {
      await holdAccount(a.customer_id, `Counterparty ${a.identifier} re-scored ${a.risk_level_verbose}`);
    }
  },
  onTransaction: async (t) => {
    await auditLog("merkle.transaction.updated", t);
    if (t.customer_id && t.risk_level >= RiskLevel.High) await notifyUser(t.customer_id, "deposit_under_review");
  },
});

const app = express();
// Note: no express.json() on these routes - the handlers read the raw body themselves.
app.use("/api/security", toNodeHandler(security));
app.post("/webhooks/merkle", toNodeHandler(webhooks));
app.listen(8080, () => console.log("wallet backend on :8080"));

/*
 * Next.js App Router alternative (app/api/security/[...path]/route.ts):
 *   export const POST = security;
 *   export const OPTIONS = security;
 */
