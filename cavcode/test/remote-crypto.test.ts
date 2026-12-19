// The channel crypto against the contract's test vectors (cavchat-cloud docs/cavcode-remote-vectors.json).
import { expect, test } from "bun:test"
import vectors from "./fixtures/cavcode-remote-vectors.json"
import { Cipher, deriveKeys, fingerprint, fromBase64url, importPrivate, nonce, toBase64url } from "../src/remote/crypto"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

test("keys, secret, salt and okm match the vectors on both sides", async () => {
  const host = await importPrivate(vectors.host.private_key_jwk as JsonWebKey)
  const client = await importPrivate(vectors.client.private_key_jwk as JsonWebKey)
  expect(toBase64url(host.publicKey)).toBe(vectors.host.public_key)
  expect(toBase64url(client.publicKey)).toBe(vectors.client.public_key)
  const fromHost = await deriveKeys(host, fromBase64url(vectors.client.public_key), "host")
  const fromClient = await deriveKeys(client, fromBase64url(vectors.host.public_key), "client")
  expect(hex(fromHost.secret)).toBe(vectors.shared_secret_hex)
  expect(hex(fromClient.secret)).toBe(vectors.shared_secret_hex)
  expect(hex(fromHost.salt)).toBe(vectors.salt_hex)
  expect(hex(fromHost.okm)).toBe(vectors.okm_hex)
  expect(hex(fromHost.okm.slice(0, 32))).toBe(vectors.client_to_host_key_hex)
  expect(hex(fromHost.okm.slice(32))).toBe(vectors.host_to_client_key_hex)
})

test("frames seal and open exactly as the vectors, in order", async () => {
  const host = await importPrivate(vectors.host.private_key_jwk as JsonWebKey)
  const client = await importPrivate(vectors.client.private_key_jwk as JsonWebKey)
  const h = await deriveKeys(host, client.publicKey, "host")
  const c = await deriveKeys(client, host.publicKey, "client")
  const hostCipher = new Cipher(h.send, h.receive)
  const clientCipher = new Cipher(c.send, c.receive)
  for (const frame of vectors.frames) {
    expect(hex(nonce(BigInt(frame.counter)))).toBe(frame.nonce_hex)
    if (frame.direction === "client_to_host") {
      expect(await clientCipher.seal(frame.plaintext)).toBe(frame.payload)
      expect(await hostCipher.open(frame.payload)).toBe(frame.plaintext)
    } else {
      expect(await hostCipher.seal(frame.plaintext)).toBe(frame.payload)
      expect(await clientCipher.open(frame.payload)).toBe(frame.plaintext)
    }
  }
})

test("a frame out of order does not open", async () => {
  const host = await importPrivate(vectors.host.private_key_jwk as JsonWebKey)
  const h = await deriveKeys(host, fromBase64url(vectors.client.public_key), "host")
  const cipher = new Cipher(h.send, h.receive)
  const second = vectors.frames.find((frame) => frame.direction === "client_to_host" && frame.counter === 1)!
  await expect(cipher.open(second.payload)).rejects.toThrow()
})

test("the fingerprint is the first 8 bytes of SHA-256 of the public key", async () => {
  const host = fromBase64url(vectors.host.public_key)
  const digest = new Bun.CryptoHasher("sha256").update(host).digest("hex").slice(0, 16)
  // Rendered as the CavChat apps render it: four lowercase groups joined by spaces.
  expect(await fingerprint(host)).toBe(digest.match(/.{4}/g)!.join(" "))
  expect(await fingerprint(host)).toBe("2c4d 4c4b c9b5 016b")
})
