// Key derivation of cavcode-path/1 (DIRECT.md §3.3, §3.8): per-connection keys from an offer's secret, the resume key
// and its proof. Synchronous node:crypto, so frames on a byte stream open in order without a promise chain.
import crypto from "crypto"
import type { DirectKind } from "./protocol"

export interface ConnectionKeys {
  /** All 64 bytes of `k`, for the test vectors. */
  readonly k: Uint8Array
  readonly frameC2H: Uint8Array
  readonly frameH2C: Uint8Array
}

const ascii = (text: string) => new Uint8Array(Buffer.from(text, "ascii"))

function concat(...parts: readonly Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, length: number) {
  return new Uint8Array(crypto.hkdfSync("sha256", ikm, salt, ascii(info), length))
}

/** `k = HKDF-SHA256(ikm = secret, salt = offer || conn, info = "cavcode-path/1 " || kind, L = 64)`. */
export function connectionKeys(
  secret: Uint8Array,
  offer: Uint8Array,
  conn: Uint8Array,
  kind: DirectKind,
): ConnectionKeys {
  const k = hkdf(secret, concat(offer, conn), `cavcode-path/1 ${kind}`, 64)
  return { k, frameC2H: k.slice(0, 32), frameH2C: k.slice(32, 64) }
}

/** `resume_key = HKDF-SHA256(ikm = secret, salt = offer, info = "cavcode-path/1 resume", L = 32)`. */
export function resumeKey(secret: Uint8Array, offer: Uint8Array) {
  return hkdf(secret, offer, "cavcode-path/1 resume", 32)
}

/** `proof = HMAC-SHA256(resume_key, "cavcode-path/1 resume " || channel)`. */
export function resumeProof(key: Uint8Array, channel: string) {
  return new Uint8Array(
    crypto
      .createHmac("sha256", key)
      .update(ascii(`cavcode-path/1 resume ${channel}`))
      .digest(),
  )
}

/** Checks a resume proof in constant time; a proof of the wrong length is simply wrong. */
export function verifyResumeProof(key: Uint8Array, channel: string, proof: Uint8Array) {
  const expected = resumeProof(key, channel)
  return proof.length === expected.length && crypto.timingSafeEqual(expected, proof)
}

export function randomBytes(length: number) {
  return new Uint8Array(crypto.randomBytes(length))
}

/** Overwrites a secret that is no longer needed, so it does not linger in memory longer than it must. */
export function wipe(bytes: Uint8Array) {
  bytes.fill(0)
}
