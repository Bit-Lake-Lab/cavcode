// cavcode-remote/1 (cavchat-cloud docs/CAVCODE.md §4): ECDH P-256, HKDF-SHA256, AES-256-GCM without additional data,
// counter nonces, unpadded base64url. Checked against cavcode-remote-vectors.json.
export const protocol = "cavcode-remote/1"

const subtle = crypto.subtle
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })
/** WebCrypto wants buffers backed by an ArrayBuffer; ours always are. */
const buffer = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>

export function toBase64url(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64url")
}

export function fromBase64url(text: string) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("not base64url")
  return new Uint8Array(Buffer.from(text, "base64url"))
}

export interface KeyPair {
  readonly privateKey: CryptoKey
  /** The 65-byte uncompressed point. */
  readonly publicKey: Uint8Array
}

export async function generate(): Promise<KeyPair> {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) }
}

export async function exportPrivate(pair: KeyPair) {
  return subtle.exportKey("jwk", pair.privateKey)
}

export async function importPrivate(jwk: JsonWebKey): Promise<KeyPair> {
  const privateKey = await subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])
  const { d: _d, ...publicJwk } = jwk
  const publicKey = await subtle.importKey(
    "jwk",
    { ...publicJwk, key_ops: [] },
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  )
  return { privateKey, publicKey: new Uint8Array(await subtle.exportKey("raw", publicKey)) }
}

/** okm[0..32] encrypts client→host, okm[32..64] host→client. */
export async function deriveKeys(own: KeyPair, peerPublic: Uint8Array, role: "host" | "client") {
  if (peerPublic.length !== 65 || peerPublic[0] !== 4) throw new Error("bad public key")
  const peer = await subtle.importKey("raw", buffer(peerPublic), { name: "ECDH", namedCurve: "P-256" }, false, [])
  const secret = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peer }, own.privateKey, 256))
  const [hostPublic, clientPublic] = role === "host" ? [own.publicKey, peerPublic] : [peerPublic, own.publicKey]
  const salt = new Uint8Array(130)
  salt.set(hostPublic, 0)
  salt.set(clientPublic, 65)
  const ikm = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"])
  const okm = new Uint8Array(
    await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(protocol) }, ikm, 512),
  )
  const aes = (raw: Uint8Array) => subtle.importKey("raw", buffer(raw), "AES-GCM", false, ["encrypt", "decrypt"])
  const clientToHost = await aes(okm.slice(0, 32))
  const hostToClient = await aes(okm.slice(32, 64))
  return {
    secret,
    salt,
    okm,
    send: role === "host" ? hostToClient : clientToHost,
    receive: role === "host" ? clientToHost : hostToClient,
  }
}

export function nonce(counter: bigint) {
  const bytes = new Uint8Array(12)
  new DataView(bytes.buffer).setBigUint64(4, counter)
  return bytes
}

/** One direction-pair of a channel: each side counts its own frames, so a replayed or dropped frame fails to open. */
export class Cipher {
  private sent = 0n
  private received = 0n

  constructor(
    private readonly sendKey: CryptoKey,
    private readonly receiveKey: CryptoKey,
  ) {}

  async seal(plaintext: string) {
    const iv = nonce(this.sent++)
    return toBase64url(
      new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, this.sendKey, encoder.encode(plaintext))),
    )
  }

  async open(payload: string) {
    const iv = nonce(this.received)
    const plain = await subtle.decrypt({ name: "AES-GCM", iv }, this.receiveKey, fromBase64url(payload))
    this.received++
    return decoder.decode(plain)
  }
}

/**
 * A short, readable fingerprint of a public key: the first 8 bytes of its SHA-256, as 4 groups of 4 lowercase hex digits
 * joined by spaces ("3f2a 9c01 7b44 e2d0"), exactly as the CavChat apps render it.
 */
export async function fingerprint(publicKey: Uint8Array) {
  const digest = new Uint8Array(await subtle.digest("SHA-256", buffer(publicKey)))
  const hex = Buffer.from(digest.slice(0, 8)).toString("hex")
  return hex.match(/.{4}/g)!.join(" ")
}

export * as RemoteCrypto from "./crypto"
