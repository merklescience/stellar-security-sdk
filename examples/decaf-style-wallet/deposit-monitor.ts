/**
 * Incoming-funds screening (backend worker). Streams payments to your users' Stellar
 * accounts from Horizon and screens each settled transaction with Merkle Science.
 * Also registers the transaction for continuous monitoring, so later re-scores arrive by webhook.
 */
import { Horizon } from "@stellar/stellar-sdk";
import { MerkleScienceClient, StellarSecurityGuard, RETRY_BACKGROUND } from "@merklescience/stellar-security-sdk";
import { userIdForAccount, markDepositHeld, markDepositCleared, listUserAccounts } from "./your-app.js";

// Background jobs can afford Merkle Science's recommended long backoff (30s, 300s, 3,000s, 30,000s).
const guard = new StellarSecurityGuard({
  client: new MerkleScienceClient({ apiKey: process.env.MERKLE_API_KEY!, retry: RETRY_BACKGROUND, rateLimit: { maxQueueMs: 60 * 60_000 } }),
  policy: { onError: "warn" },
});

const horizon = new Horizon.Server("https://horizon.stellar.org");

for (const account of await listUserAccounts()) {
  horizon
    .payments()
    .forAccount(account)
    .cursor("now")
    .stream({
      onmessage: async (p: any) => {
        if (p.type !== "payment" && !String(p.type).startsWith("path_payment") && p.type !== "create_account") return;
        const to = p.to ?? p.account;
        if (to !== account) return; // outgoing - already preflighted at send time
        const customerId = await userIdForAccount(account);
        const check = await guard.screenTransaction(p.transaction_hash, {
          customerId,
          direction: "incoming",
          customerAddress: account,
        });
        if (check.decision === "block") await markDepositHeld(customerId, p.transaction_hash, check.reasons);
        else await markDepositCleared(customerId, p.transaction_hash, check.decision);
      },
    });
}
