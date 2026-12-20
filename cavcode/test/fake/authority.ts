// The account API's side of device certificates (cavchat-cloud docs/DIRECT.md §5.2), for the fake cloud: the proof
// of possession it checks, the certificate it signs, `acct` and the discovery key. Keys come from the contract's test
// vectors (authority `test1`), so a host that trusts that authority accepts what the fake signs.
import crypto from "crypto"
import vectors from "../fixtures/direct-vectors.json"

const certificates = vectors.certificates

export const testAuthority = { kid: certificates.authority.kid, public_key: certificates.authority.public_key }
/** Another authority with the same kid: a certificate it signs must not verify under the test one. */
export const otherAuthority = {
  kid: certificates.other_authority.kid,
  public_key: certificates.other_authority.public_key,
}

const accountSecret = Buffer.from(certificates.account_secret_hex, "hex")

const pkcs8 = (base64: string) =>
  crypto.createPrivateKey({ key: Buffer.from(base64, "base64"), format: "der", type: "pkcs8" })
const signers = {
  test: pkcs8(certificates.authority.private_key_pkcs8_base64),
  other: pkcs8(certificates.other_authority.private_key_pkcs8_base64),
}

const hmac = (key: Uint8Array, message: string) => crypto.createHmac("sha256", key).update(message).digest()

/** `acct` for a user: the first 16 bytes of HMAC-SHA256(secret, "acct/1|" || uid), base64url. */
export const accountTag = (uid: string, secret: Uint8Array = accountSecret) =>
  hmac(secret, `acct/1|${uid}`).subarray(0, 16).toString("base64url")

/** The discovery key of a user's devices: HMAC-SHA256(secret, "discovery/1|" || uid), base64url. */
export const discoveryKey = (uid: string, secret: Uint8Array = accountSecret) =>
  hmac(secret, `discovery/1|${uid}`).toString("base64url")

/** Whether `proof` is the Ed25519 signature by `publicKey` over `cavcode-cert/1|sid|role|public_key`. */
export function verifyProof(sessionID: string, input: { public_key?: unknown; role?: unknown; proof?: unknown }) {
  if (typeof input.public_key !== "string" || typeof input.role !== "string" || typeof input.proof !== "string")
    return false
  try {
    const raw = Buffer.from(input.public_key, "base64url")
    if (raw.length !== 32) return false
    const key = crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
      format: "jwk",
    })
    const message = Buffer.from(`cavcode-cert/1|${sessionID}|${input.role}|${input.public_key}`)
    return crypto.verify(null, message, key, Buffer.from(input.proof, "base64url"))
  } catch {
    return false
  }
}

export interface CertificateFields {
  readonly uid: string
  readonly dev: string
  readonly sid: string
  readonly role: string
  readonly key: string
  readonly iat?: number
  readonly exp?: number
  /** Sign with the other authority (same kid): a forged certificate. */
  readonly forged?: boolean
}

/** A certificate: base64url(payload JSON) "." base64url(ECDSA P-256 / SHA-256 signature as r||s). */
export function signCertificate(fields: CertificateFields) {
  const iat = fields.iat ?? Math.floor(Date.now() / 1000)
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      kid: testAuthority.kid,
      acct: accountTag(fields.uid),
      dev: fields.dev,
      sid: fields.sid,
      role: fields.role,
      key: fields.key,
      iat,
      exp: fields.exp ?? iat + 7 * 24 * 3600,
    }),
  ).toString("base64url")
  const signature = crypto.sign("sha256", Buffer.from(payload), {
    key: fields.forged ? signers.other : signers.test,
    dsaEncoding: "ieee-p1363",
  })
  return { certificate: `${payload}.${signature.toString("base64url")}`, exp: fields.exp ?? iat + 7 * 24 * 3600 }
}

/** Whether a certificate's signature verifies under an authority's public key (65-byte point, base64url). */
export function verifyCertificate(certificate: string, publicKey: string) {
  const [payload, signature] = certificate.split(".")
  if (!payload || !signature) return false
  const point = Buffer.from(publicKey, "base64url")
  const key = crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33, 65).toString("base64url"),
    },
    format: "jwk",
  })
  return crypto.verify(
    "sha256",
    Buffer.from(payload),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  )
}
