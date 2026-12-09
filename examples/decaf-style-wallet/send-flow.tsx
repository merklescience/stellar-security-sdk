/**
 * Wallet front-end (React / React Native). Two touch points:
 *   1. Screen the recipient as soon as it's entered (fast feedback, cached server-side).
 *   2. Preflight the fully-built transaction right before signing (catches path payments,
 *      claimable balances, account merges, asset issuers - not just the typed address).
 */
import { useEffect, useState } from "react";
import { Asset, Horizon, Networks, Operation, TransactionBuilder, Keypair } from "@stellar/stellar-sdk";
import { SecurityClient, describeDecision, type AddressCheck, type Verdict } from "@merklescience/stellar-security-sdk/browser";
import { getAuthToken, getKeypair, confirmDialog } from "./your-app"; // your own code

const security = new SecurityClient({
  endpoint: "https://api.yourwallet.com/api/security",
  getHeaders: async () => ({ Authorization: `Bearer ${await getAuthToken()}` }),
  onError: "warn",
});

const horizon = new Horizon.Server("https://horizon.stellar.org");
const USDC = new Asset("USDC", "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");

/** 1. Live recipient check while the user types / pastes / scans a QR code. */
export function useRecipientCheck(recipient: string) {
  const [check, setCheck] = useState<AddressCheck | null>(null);
  useEffect(() => {
    if (recipient.length < 56) return setCheck(null);
    let live = true;
    const t = setTimeout(async () => {
      const r = await security.screenAddress(recipient, "outgoing");
      if (live) setCheck(r);
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [recipient]);
  return check;
}

/** 2. Build -> preflight -> (maybe confirm) -> sign -> submit. */
export async function sendUsdc(from: string, to: string, amount: string): Promise<"sent" | "blocked" | "cancelled"> {
  const account = await horizon.loadAccount(from);
  const tx = new TransactionBuilder(account, { fee: "1000", networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.payment({ destination: to, asset: USDC, amount }))
    .setTimeout(120)
    .build();

  // Counterparties are extracted on-device; only addresses go to your backend.
  const verdict: Verdict = await security.preflight({ transaction: tx });

  if (verdict.decision === "block") {
    const { title, body } = describeDecision("block");
    await confirmDialog({ title, body, actions: ["OK"] });
    return "blocked";
  }
  if (verdict.decision === "warn") {
    const { title, body } = describeDecision("warn");
    const ok = await confirmDialog({
      title,
      body: `${body}\n\n${verdict.reasons.map((r) => `- ${r.message}`).join("\n")}`,
      actions: ["Cancel", "Send anyway"],
    });
    if (ok !== "Send anyway") return "cancelled";
  }

  tx.sign((await getKeypair()) as Keypair);
  await horizon.submitTransaction(tx);
  return "sent";
}

/** Simple UI badge for the recipient field. */
export function RecipientBadge({ check }: { check: AddressCheck | null }) {
  if (!check) return null;
  const color = { allow: "#1a7f37", warn: "#9a6700", block: "#cf222e" }[check.decision];
  const label = { allow: "No risk detected", warn: "Review recipient", block: "High-risk recipient" }[check.decision];
  return <span style={{ color }}>{label}{check.riskLevelVerbose ? ` - ${check.riskLevelVerbose}` : ""}</span>;
}

/** dApp / WalletConnect / SEP-7: preflight an XDR you were asked to sign. */
export async function preflightSigningRequest(envelopeXdr: string) {
  return security.preflight({ xdr: envelopeXdr, networkPassphrase: Networks.PUBLIC });
}
