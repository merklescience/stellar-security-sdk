import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MerkleScienceClient,
  StellarSecurityGuard,
  createSecurityHandler,
  createWebhookHandler,
  extractCounterparties,
  toBaseAccount,
  strKeyKind,
  encodeStrKey,
  isTransactionHash,
  RateLimitError,
  AuthenticationError,
} from "../dist/index.js";
import { SecurityClient } from "../dist/browser.js";

// SEP-23 test vector
const MUXED = "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK";
const BASE = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";

const acct = (n) => encodeStrKey(6 << 3, new Uint8Array(32).fill(n));
const SELF = acct(1), BAD = acct(2), GOOD = acct(3), ISSUER = acct(4);
const SECRET = encodeStrKey(18 << 3, new Uint8Array(32).fill(9));

function report(identifier, risk_level, extra = {}) {
  const v = ["No Risk Detected", "Info", "Caution", "Medium", "High", "Critical"][risk_level];
  return { identifier, blockchain: 13, risk_level, risk_level_verbose: v, tags: { owner: {}, user: {} }, alerts: [], originator: [], beneficiary: [], ...extra };
}

function mockFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    const [status, json, headers] = await handler(url, body, init, calls.length);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json", ...(headers ?? {}) } });
  };
  f.calls = calls;
  return f;
}

test("strkey: SEP-23 muxed vector resolves to base account", () => {
  assert.equal(strKeyKind(BASE), "account");
  assert.equal(strKeyKind(MUXED), "muxed");
  assert.deepEqual(toBaseAccount(MUXED), { account: BASE, muxedId: "9223372036854775808" });
  assert.equal(strKeyKind(SECRET), "secret");
  assert.equal(strKeyKind(BASE.slice(0, -1) + "A"), "unknown"); // bad checksum
  assert.equal(strKeyKind(BASE.toLowerCase()), "unknown");
  assert.equal(toBaseAccount("0xabc"), null);
  assert.ok(isTransactionHash("a".repeat(64)));
  assert.ok(!isTransactionHash("a".repeat(63)));
});

test("client: sends X-API-KEY, correct URL/body, parses JSON", async () => {
  const f = mockFetch(() => [200, report(BAD, 0)]);
  const c = new MerkleScienceClient({ apiKey: "k", fetch: f, rateLimit: false });
  const r = await c.screenAddress({ identifier: BAD, blockchain: 13 });
  assert.equal(r.risk_level, 0);
  assert.equal(f.calls[0].url, "https://api.merklescience.com/api/v4.2/addresses/");
  assert.equal(f.calls[0].init.headers["X-API-KEY"], "k");
  assert.deepEqual(f.calls[0].body, { identifier: BAD, blockchain: 13 });
});

test("client: query params and path encoding", async () => {
  const f = mockFetch(() => [200, { results: [] }]);
  const c = new MerkleScienceClient({ apiKey: "k", fetch: f, rateLimit: false });
  await c.listAddresses({ risk_level: 4, page: 2 });
  assert.equal(f.calls[0].url, "https://api.merklescience.com/api/v4.2/addresses/?risk_level=4&page=2");
  await c.getDigitalAssets(13);
  assert.equal(f.calls[1].url, "https://api.merklescience.com/api/v4.2/blockchains/13/digital-assets/");
});

test("client: retries 5xx then succeeds; maps 401 and 429", async () => {
  const f = mockFetch((_u, _b, _i, n) => (n === 1 ? [503, {}] : [200, report(BAD, 1)]));
  const c = new MerkleScienceClient({ apiKey: "k", fetch: f, rateLimit: false, retry: { retries: 2, delaysMs: [1] } });
  assert.equal((await c.screenAddress({ identifier: BAD, blockchain: 13 })).risk_level, 1);
  assert.equal(f.calls.length, 2);

  const c401 = new MerkleScienceClient({ apiKey: "k", fetch: mockFetch(() => [401, { detail: "no" }]), rateLimit: false });
  await assert.rejects(c401.healthCheck(), AuthenticationError);

  const f429 = mockFetch(() => [429, {}, { "retry-after": "0" }]);
  const c429 = new MerkleScienceClient({ apiKey: "k", fetch: f429, rateLimit: false, retry: { retries: 1, delaysMs: [1] } });
  await assert.rejects(c429.healthCheck(), RateLimitError);
  assert.equal(f429.calls.length, 2);
});

test("client: local rate limiter refuses beyond quota", async () => {
  const c = new MerkleScienceClient({
    apiKey: "k",
    fetch: mockFetch(() => [200, {}]),
    rateLimit: { windows: [{ limit: 2, windowMs: 60_000 }], maxQueueMs: 10 },
  });
  await c.healthCheck();
  await c.healthCheck();
  await assert.rejects(c.healthCheck(), RateLimitError);
});

const tx = {
  source: SELF,
  operations: [
    { type: "payment", destination: GOOD, asset: { code: "USDC", issuer: ISSUER }, amount: "10" },
    { type: "payment", destination: BAD, asset: { code: "XLM", isNative: () => true }, amount: "5" },
    { type: "payment", destination: MUXED, asset: { isNative: () => true }, amount: "1" },
    { type: "payment", destination: SELF, asset: { isNative: () => true }, amount: "1" },
    { type: "createClaimableBalance", asset: { isNative: () => true }, amount: "2", claimants: [{ destination: BAD }] },
  ],
};

test("extractCounterparties: destinations, issuers, muxed, skips self, dedupes", () => {
  const cps = extractCounterparties(tx);
  const keys = cps.map((c) => `${c.role}:${c.address}`);
  assert.deepEqual(keys, [`destination:${GOOD}`, `asset_issuer:${ISSUER}`, `destination:${BAD}`, `destination:${BASE}`]);
  assert.equal(cps.find((c) => c.address === BASE).raw, MUXED);
  // fee bump unwraps
  assert.equal(extractCounterparties({ innerTransaction: tx, feeSource: GOOD }).length, 4);
});

function guardWith(levels, policy) {
  const f = mockFetch((_u, b) => [200, report(b.identifier, levels[b.identifier] ?? 0)]);
  const client = new MerkleScienceClient({ apiKey: "k", fetch: f, rateLimit: false, retry: { retries: 0 } });
  return { guard: new StellarSecurityGuard({ client, policy }), f };
}

test("guard.preflight: blocks when any destination is High", async () => {
  const { guard, f } = guardWith({ [BAD]: 4, [GOOD]: 1 });
  const v = await guard.preflight(tx, { customerId: "u1" });
  assert.equal(v.decision, "block");
  assert.equal(v.riskLevel, 4);
  assert.equal(v.checks.length, 4);
  const badCall = f.calls.find((c) => c.body.identifier === BAD).body;
  assert.equal(badCall.type, 2); // withdrawal
  assert.equal(badCall.customer_id, "u1");
  const issuerCall = f.calls.find((c) => c.body.identifier === ISSUER).body;
  assert.equal(issuerCall.customer_id, undefined); // issuers aren't linked to the customer
});

test("guard: warn on Medium, sanctions entity always blocks, alerts, cache", async () => {
  const { guard, f } = guardWith({ [GOOD]: 3 });
  assert.equal((await guard.screenAddress(GOOD)).decision, "warn");
  assert.equal((await guard.screenAddress(GOOD)).cached, true);
  assert.equal(f.calls.length, 1);

  const f2 = mockFetch((_u, b) => [200, report(b.identifier, 1, {
    tags: { owner: { tag_type_verbose: "Sanctions", tag_name_verbose: "OFAC SDN" } },
  })]);
  const g2 = new StellarSecurityGuard({ client: new MerkleScienceClient({ apiKey: "k", fetch: f2, rateLimit: false }) });
  const r = await g2.screenAddress(BAD);
  assert.equal(r.decision, "block");
  assert.equal(r.reasons[0].code, "entity_type");

  const f3 = mockFetch((_u, b) => [200, report(b.identifier, 0, { alerts: [{ level: 5, level_verbose: "Critical", rule_triggered: "Ransomware exposure" }] })]);
  const g3 = new StellarSecurityGuard({ client: new MerkleScienceClient({ apiKey: "k", fetch: f3, rateLimit: false }) });
  assert.equal((await g3.screenAddress(BAD)).decision, "block");
});

test("guard: fail mode, secret seeds, invalid, allow/deny lists", async () => {
  const down = new MerkleScienceClient({ apiKey: "k", fetch: mockFetch(() => [500, {}]), rateLimit: false, retry: { retries: 0 } });
  assert.equal((await new StellarSecurityGuard({ client: down }).screenAddress(GOOD)).decision, "warn");
  assert.equal((await new StellarSecurityGuard({ client: down, policy: { onError: "block" } }).screenAddress(GOOD)).decision, "block");
  const g = new StellarSecurityGuard({ client: down, policy: { allowlist: [GOOD], denylist: [MUXED] } });
  assert.equal((await g.screenAddress(SECRET)).reasons[0].code, "secret_seed");
  assert.equal((await g.screenAddress("nope")).reasons[0].code, "invalid_address");
  assert.equal((await g.screenAddress(GOOD)).decision, "allow");
  assert.equal((await g.screenAddress(BASE)).decision, "block"); // denylisted via muxed form
});

test("server handler + browser client end-to-end; reports stripped; auth enforced", async () => {
  const { guard, f } = guardWith({ [BAD]: 5 });
  const handler = createSecurityHandler({
    guard,
    basePath: "/api/security",
    authorize: (req) => (req.headers.get("authorization") === "Bearer ok" ? { customerId: "cust-9" } : null),
  });
  const browserFetch = (url, init) => handler(new Request(url, init));
  const sc = new SecurityClient({ endpoint: "https://w.example/api/security", fetch: browserFetch, getHeaders: () => ({ Authorization: "Bearer ok" }) });

  const r = await sc.screenAddress(BAD);
  assert.equal(r.decision, "block");
  assert.equal(r.report, undefined);
  assert.equal(f.calls.at(-1).body.customer_id, "cust-9");

  const v = await sc.preflight({ transaction: tx });
  assert.equal(v.decision, "block");
  assert.ok(v.checks.every((c) => c.report === undefined));

  // invalid input never hits the network
  const n = f.calls.length;
  assert.equal((await sc.screenAddress(SECRET)).decision, "block");
  assert.equal(f.calls.length, n);

  const unauth = new SecurityClient({ endpoint: "https://w.example/api/security", fetch: browserFetch });
  assert.equal((await unauth.screenAddress(GOOD)).reasons[0].code, "screening_unavailable");
});

test("webhooks: verifies X-WEBHOOK-KEY", async () => {
  let got;
  const h = createWebhookHandler({ webhookKey: "s3cret", onAddress: (d) => (got = d) });
  const body = JSON.stringify({ object: { entity_type: "address", url: "x" }, data: report(BAD, 4) });
  const bad = await h(new Request("https://x/wh", { method: "POST", headers: { "X-WEBHOOK-KEY": "nope" }, body }));
  assert.equal(bad.status, 401);
  const ok = await h(new Request("https://x/wh", { method: "POST", headers: { "X-WEBHOOK-KEY": "s3cret" }, body }));
  assert.equal(ok.status, 200);
  assert.equal(got.risk_level, 4);
});

test("policy: WALLET_POLICY caps KYC'd exchanges at warn but never sanctioned owners", async () => {
  const { evaluateReport, resolvePolicy, WALLET_POLICY } = await import("../dist/index.js");
  const p = resolvePolicy(WALLET_POLICY);
  const ex = { risk_level: 5, risk_level_verbose: "Critical", alerts: [], tags: { owner: { tag_name_verbose: "Bybit.com", tag_type_verbose: "Exchange", tag_subtype_verbose: "Mandatory KYC and AML" } } };
  assert.equal(evaluateReport(ex, p).decision, "warn");
  assert.equal(evaluateReport(ex, resolvePolicy()).decision, "block");
  const scam = { ...ex, tags: { owner: { tag_type_verbose: "Scam", tag_subtype_verbose: "Impersonation Scam" } } };
  assert.equal(evaluateReport(scam, p).decision, "block");
  const sanc = { ...ex, tags: { owner: { tag_type_verbose: "Exchange Sanctions", tag_subtype_verbose: "Mandatory KYC" } } };
  assert.equal(evaluateReport(sanc, p).decision, "block");
});

test("guard.screenAddresses: batch dedupes (incl. muxed), screens C... contracts, summarises", async () => {
  const CONTRACT = "CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T"; // Circle CCTP V2 (mainnet)
  const { guard, f } = guardWith({ [BAD]: 5, [GOOD]: 0, [BASE]: 3, [CONTRACT]: 0 });
  const progress = [];
  const { checks, summary } = await guard.screenAddresses(
    [GOOD, BAD, MUXED, BASE, " ", CONTRACT, GOOD, SECRET],
    { concurrency: 2, onProgress: (d, t) => progress.push(`${d}/${t}`) },
  );
  assert.equal(checks.length, 5); // GOOD, BAD, MUXED(=BASE), CONTRACT, SECRET
  assert.deepEqual(checks.map((c) => c.decision), ["allow", "block", "warn", "allow", "block"]);
  assert.equal(checks[2].address, BASE); // muxed resolved to base account
  assert.equal(checks[4].reasons[0].code, "secret_seed"); // never sent to the API
  assert.ok(!f.calls.some((c) => c.body.identifier === SECRET));
  assert.ok(f.calls.some((c) => c.body.identifier === CONTRACT && c.body.blockchain === 13));
  assert.equal(summary.total, 5);
  assert.equal(summary.block, 2);
  assert.equal(progress.at(-1), "5/5");
});
