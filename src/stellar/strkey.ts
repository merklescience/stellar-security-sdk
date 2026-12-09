/**
 * Dependency-free Stellar StrKey helpers (SEP-23): validate G/M/C keys,
 * reject secret seeds, and resolve muxed (M...) accounts to their G... base
 * account, which is what Merkle Science screens.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export type StrKeyKind = "account" | "muxed" | "contract" | "secret" | "unknown";

const VERSION = {
  account: 6 << 3, // G
  muxed: 12 << 3, // M
  secret: 18 << 3, // S
  contract: 2 << 3, // C
} as const;

function base32Decode(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // leftover bits must be zero padding
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) return null;
  return Uint8Array.from(out);
}

function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of data) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function crc16xmodem(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function decode(key: string): { version: number; payload: Uint8Array } | null {
  if (typeof key !== "string" || key !== key.trim() || key.toUpperCase() !== key) return null;
  const raw = base32Decode(key);
  if (!raw || raw.length < 3) return null;
  const body = raw.subarray(0, raw.length - 2);
  const crc = raw[raw.length - 2]! | (raw[raw.length - 1]! << 8);
  if (crc16xmodem(body) !== crc) return null;
  // Reject non-canonical encodings
  if (base32Encode(raw) !== key) return null;
  return { version: body[0]!, payload: body.subarray(1) };
}

export function encodeStrKey(version: number, payload: Uint8Array): string {
  const body = new Uint8Array(payload.length + 1);
  body[0] = version;
  body.set(payload, 1);
  const crc = crc16xmodem(body);
  const full = new Uint8Array(body.length + 2);
  full.set(body);
  full[body.length] = crc & 0xff;
  full[body.length + 1] = crc >> 8;
  return base32Encode(full);
}

export function strKeyKind(key: string): StrKeyKind {
  const d = decode(key);
  if (!d) return "unknown";
  if (d.version === VERSION.account && d.payload.length === 32) return "account";
  if (d.version === VERSION.muxed && d.payload.length === 40) return "muxed";
  if (d.version === VERSION.contract && d.payload.length === 32) return "contract";
  if (d.version === VERSION.secret && d.payload.length === 32) return "secret";
  return "unknown";
}

export const isAccountId = (k: string) => strKeyKind(k) === "account";
export const isMuxedAccount = (k: string) => strKeyKind(k) === "muxed";
export const isContractId = (k: string) => strKeyKind(k) === "contract";
/** True if the string is a Stellar secret seed. Never send one anywhere. */
export const isSecretSeed = (k: string) => strKeyKind(k) === "secret";

/**
 * Normalise any Stellar destination to the G... account that holds funds on-chain.
 * M... -> underlying G... (memo id stripped). Returns null for invalid input.
 */
export function toBaseAccount(key: string): { account: string; muxedId?: string } | null {
  const d = decode(key);
  if (!d) return null;
  if (d.version === VERSION.account && d.payload.length === 32) return { account: key };
  if (d.version === VERSION.muxed && d.payload.length === 40) {
    const ed = d.payload.subarray(0, 32);
    let id = 0n;
    for (const b of d.payload.subarray(32)) id = (id << 8n) | BigInt(b);
    return { account: encodeStrKey(VERSION.account, ed), muxedId: id.toString() };
  }
  return null;
}

/** 64-hex-char Stellar transaction hash. */
export const isTransactionHash = (h: string) => /^[0-9a-f]{64}$/i.test(h);
