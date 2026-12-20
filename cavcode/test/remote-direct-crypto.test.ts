// cavcode-path/1 crypto against the contract's test vectors (cavchat-cloud docs/direct-vectors.json): path keys, the
// resume key and proof, frames on the wire, frames that must be refused, the preambles, and the device certificates
// the fake account API signs.
import { expect, test } from "bun:test"
import vectors from "./fixtures/direct-vectors.json"
import { FrameDecoder, FrameOpener, FrameSealer, frameNonce } from "../src/remote/direct/frames"
import { connectionKeys, resumeKey, resumeProof, verifyResumeProof } from "../src/remote/direct/keys"
import { decodePathPreamble, encodePathPreamble } from "../src/remote/direct/preamble"
import type { DirectKind } from "../src/remote/direct/protocol"
import {
  accountTag,
  discoveryKey,
  otherAuthority,
  signCertificate,
  testAuthority,
  verifyCertificate,
  verifyProof,
} from "./fake/authority"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const bytes = (text: string) => new Uint8Array(Buffer.from(text, "hex"))
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

test("path keys match the vectors for lan and iroh", () => {
  expect(vectors.path_keys.map((entry) => entry.kind).sort()).toEqual(["iroh", "lan"])
  for (const entry of vectors.path_keys) {
    const keys = connectionKeys(
      bytes(entry.secret_hex),
      bytes(entry.offer_hex),
      bytes(entry.conn_hex),
      entry.kind as DirectKind,
    )
    expect(hex(keys.k)).toBe(entry.k_hex)
    expect(hex(keys.frameC2H)).toBe(entry.frame_c2h_hex)
    expect(hex(keys.frameH2C)).toBe(entry.frame_h2c_hex)
    // The base64url forms are the ones the offer and the preamble carry.
    expect(b64(bytes(entry.offer_hex))).toBe(entry.offer)
    expect(b64(bytes(entry.secret_hex))).toBe(entry.secret)
    expect(b64(bytes(entry.conn_hex))).toBe(entry.conn)
  }
})

test("the resume key and proof match, and the proof checks only for its channel", () => {
  const { resume } = vectors
  const key = resumeKey(bytes(resume.secret_hex), bytes(resume.offer_hex))
  expect(hex(key)).toBe(resume.resume_key_hex)
  expect(hex(resumeProof(key, resume.channel))).toBe(resume.proof_hex)
  expect(b64(bytes(resume.proof_hex))).toBe(resume.proof)
  expect(verifyResumeProof(key, resume.channel, bytes(resume.proof_hex))).toBe(true)
  expect(verifyResumeProof(key, `${resume.channel}x`, bytes(resume.proof_hex))).toBe(false)
  expect(verifyResumeProof(key, resume.channel, bytes(resume.proof_hex).slice(1))).toBe(false)
  expect(JSON.parse(resume.path_resume)).toEqual({
    t: "path.resume",
    v: 1,
    offer: b64(bytes(resume.offer_hex)),
    proof: resume.proof,
  })
})

test("frames seal to the bytes on the wire and open back, in order per direction", () => {
  const sealers = new Map<string, FrameSealer>()
  const openers = new Map<string, FrameOpener>()
  for (const frame of vectors.frames) {
    const id = `${frame.kind} ${frame.direction}`
    expect(hex(frameNonce(BigInt(frame.counter)))).toBe(frame.nonce_hex)
    if (!sealers.has(id)) sealers.set(id, new FrameSealer(bytes(frame.key_hex)))
    if (!openers.has(id)) openers.set(id, new FrameOpener(bytes(frame.key_hex)))
    expect(hex(sealers.get(id)!.seal(frame.plaintext))).toBe(frame.wire_hex)
    const [body] = new FrameDecoder().push(bytes(frame.wire_hex))
    expect(openers.get(id)!.open(body!).message).toEqual(JSON.parse(frame.plaintext))
  }
})

test("the frames the contract refuses are refused", () => {
  expect(vectors.rejected_frames).toHaveLength(6)
  for (const frame of vectors.rejected_frames) {
    const attempt = () => {
      const [body] = new FrameDecoder().push(bytes(frame.wire_hex))
      if (!body) return "incomplete"
      return new FrameOpener(bytes(frame.key_hex), BigInt(frame.counter)).open(body)
    }
    expect(attempt, frame.reason).toThrow()
  }
})

test("frames split across reads come out whole, and a decoder refuses a bad length before the body", () => {
  const sealer = new FrameSealer(new Uint8Array(32).fill(7))
  const opener = new FrameOpener(new Uint8Array(32).fill(7))
  const wire = Buffer.concat([sealer.seal('{"t":"a"}'), sealer.seal('{"t":"b","x":"' + "y".repeat(5000) + '"}')])
  const decoder = new FrameDecoder()
  const out: unknown[] = []
  for (let i = 0; i < wire.length; i += 7)
    for (const body of decoder.push(wire.subarray(i, i + 7))) out.push(opener.open(body).message.t)
  expect(out).toEqual(["a", "b"])
  expect(decoder.pending).toBe(0)
  expect(() => new FrameDecoder().push(new Uint8Array([0, 0x10, 0, 0x11]))).toThrow()
})

test("preambles match the vectors for both kinds and are told apart by type", () => {
  const { lan, iroh } = vectors.preambles
  expect(hex(encodePathPreamble("lan", bytes(lan.offer_hex), bytes(lan.conn_hex)))).toBe(lan.hex)
  expect(hex(encodePathPreamble("iroh", bytes(iroh.offer_hex), bytes(iroh.conn_hex)))).toBe(iroh.hex)
  expect(hex(decodePathPreamble("lan", bytes(lan.hex))!.conn)).toBe(lan.conn_hex)
  expect(decodePathPreamble("lan", bytes(iroh.hex))).toBeUndefined()
  expect(decodePathPreamble("iroh", bytes(lan.hex))).toBeUndefined()
})

// --- Device certificates (§5.2), as the fake account API makes them: the tests' local sessions rest on these.

test("the fake account API derives acct and the discovery key, checks proofs and signs certificates as the vectors", () => {
  const certificates = vectors.certificates
  expect(accountTag(certificates.uid)).toBe(certificates.acct)
  expect(discoveryKey(certificates.uid)).toBe(certificates.discovery_key)
  for (const request of certificates.requests) {
    expect(request.proof_input).toBe(`cavcode-cert/1|${request.session_id}|${request.role}|${request.public_key}`)
    expect(verifyProof(request.session_id, request)).toBe(true)
    expect(verifyProof("ses_other", request)).toBe(false)
    expect(verifyProof(request.session_id, { ...request, role: request.role === "host" ? "client" : "host" })).toBe(
      false,
    )
  }
  for (const [index, entry] of certificates.certificates.entries()) {
    expect(verifyCertificate(entry.certificate, testAuthority.public_key)).toBe(true)
    expect(verifyCertificate(entry.certificate, otherAuthority.public_key)).toBe(false)
    const payload = JSON.parse(entry.payload_json)
    const request = certificates.requests[index]!
    // ECDSA signatures differ each time; the payload must be the same bytes, and the signature must verify.
    const signed = signCertificate({
      uid: certificates.uid,
      dev: payload.dev,
      sid: payload.sid,
      role: payload.role,
      key: request.public_key,
      iat: payload.iat,
      exp: payload.exp,
    })
    expect(signed.certificate.split(".")[0]).toBe(entry.payload)
    expect(verifyCertificate(signed.certificate, testAuthority.public_key)).toBe(true)
  }
  const forged = signCertificate({ uid: "u", dev: "d", sid: "s", role: "host", key: "k", forged: true })
  expect(verifyCertificate(forged.certificate, testAuthority.public_key)).toBe(false)
})
