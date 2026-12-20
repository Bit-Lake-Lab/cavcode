// Local sessions on their own (cavchat-cloud docs/DIRECT.md §5.4), on an in-memory stream and a clock moved by hand:
// the length-prefixed messages, `path.info` both ways, the tunnel, the keepalive, and the refusals.
import "./lib/home"
import { expect, test } from "bun:test"
import { timing, type Message } from "../src/remote/direct/protocol"
import { encodeMessage, MessageDecoder } from "../src/remote/local/link"
import { LocalSession } from "../src/remote/local/session"
import type { Local } from "../src/remote/tunnel"
import { FakeClock, settle, streamPair } from "./lib/direct"

const { RemoteHost } = await import("../src/remote/host")

const local: Local = {
  async request(method, path) {
    return { status: 200, body: { method, path } }
  },
  async *stream() {
    yield { type: "server.connected" }
  },
}

const peer = { acct: "acct", dev: "dev_phone", sid: "ses_phone", role: "client" as const, exp: 2_000_000_000 }

function setup() {
  const clock = new FakeClock()
  const [host, app] = streamPair("c".repeat(64))
  const received: Message[] = []
  const decoder = new MessageDecoder()
  app.listen({
    data: (chunk) => {
      for (const text of decoder.push(chunk)) received.push(JSON.parse(text))
    },
    drain: () => {},
    closed: () => {},
  })
  let changes = 0
  const closed: LocalSession[] = []
  const session = new LocalSession(
    {
      local,
      checks: { projects: async () => [] },
      clock,
      timing,
      log: () => {},
      info: () => ({ name: "Test Mac", app_version: "0.2.3", device_id: "dev_mac" }),
      changed: () => changes++,
      closed: (entry) => closed.push(entry),
    },
    host,
    peer,
  )
  session.start()
  const send = (message: Message) => app.write(encodeMessage(JSON.stringify(message)))
  return { clock, host, app, received, session, send, closed, changes: () => changes }
}

test("messages are a u32 big-endian length and JSON, at most 1 MiB", () => {
  const decoder = new MessageDecoder()
  const frame = encodeMessage('{"t":"x"}')
  expect([...frame.subarray(0, 4)]).toEqual([0, 0, 0, 9])
  expect(decoder.push(frame.subarray(0, 6))).toEqual([])
  expect(decoder.push(Buffer.concat([frame.subarray(6), frame]))).toEqual(['{"t":"x"}', '{"t":"x"}'])
  const tooLong = Buffer.alloc(4)
  tooLong.writeUInt32BE(1_048_577)
  expect(() => new MessageDecoder().push(tooLong)).toThrow()
})

test("path.info both ways, then the tunnel; the device is listed with its certificate's device id", async () => {
  const env = setup()
  await settle()
  expect(env.received[0]).toEqual({
    t: "path.info",
    v: 1,
    name: "Test Mac",
    app_version: "0.2.3",
    device_id: "dev_mac",
  })
  expect(env.session.device).toBeUndefined()
  env.send({ t: "path.info", v: 1, name: "Pixel 9", platform: "android" })
  env.send({ t: "req", id: 1, method: "GET", path: "/api/session" })
  await settle()
  expect(env.session.device).toMatchObject({ id: "dev_phone", name: "Pixel 9", platform: "android", path: "local" })
  expect(env.changes()).toBe(1)
  expect(env.received.at(-1)).toEqual({ t: "res", id: 1, status: 200, body: { method: "GET", path: "/api/session" } })
})

test("anything but path.info first is refused, and so is a client that says nothing for 5 s", async () => {
  const first = setup()
  first.send({ t: "req", id: 1, method: "GET", path: "/api/session" })
  await settle()
  expect(first.host.codes).toEqual([1])
  expect(first.closed).toEqual([first.session])
  const second = setup()
  second.clock.advance(timing.handshake)
  await settle()
  expect(second.host.codes).toEqual([7])
  expect(second.closed).toEqual([second.session])
})

test("a message longer than 1 MiB ends the session; a silent client is lost after 45 s; pings are answered", async () => {
  const env = setup()
  env.send({ t: "path.info", v: 1, name: "Pixel 9" })
  env.send({ t: "path.ping", v: 1 })
  await settle()
  expect(env.received.at(-1)).toEqual({ t: "path.pong", v: 1 })
  env.clock.advance(timing.idle)
  await settle()
  expect(env.received.at(-1)).toEqual({ t: "path.ping", v: 1 })
  env.clock.advance(timing.silence)
  await settle()
  expect(env.closed).toEqual([env.session])
  const big = setup()
  const head = Buffer.alloc(4)
  head.writeUInt32BE(2_000_000)
  big.app.write(head)
  await settle()
  expect(big.host.destroyed).toBe(true)
  expect(big.closed).toEqual([big.session])
})

/** A host whose engine holds a certificate of account `acct`, and its acceptLocal. */
function localHost() {
  const host = new RemoteHost({ port: 1, password: "x", p2p: { binary: null } })
  Object.defineProperty(host.p2p, "account", { get: () => "acct" })
  const accept = (host as unknown as { acceptLocal: (stream: unknown, description: unknown) => void }).acceptLocal.bind(
    host,
  )
  return { host, accept }
}

test("local sessions count with the relay's clients: a ninth is refused with close code 6", async () => {
  const { accept } = localHost()
  const streams = Array.from({ length: 9 }, () => streamPair("c".repeat(64))[0])
  for (const stream of streams)
    accept(stream, { stream_id: 1, alpn: "local", endpoint_id: "c".repeat(64), dialed: false, peer })
  await settle()
  expect(streams.slice(0, 8).every((stream) => !stream.destroyed)).toBe(true)
  expect(streams[8]!.codes).toEqual([6])
})

test("a local stream is refused (code 2) unless its peer is a client of the account the host's certificate names", async () => {
  // The engine checks both certificates; the host checks again what it relies on, and only from `peer`: the stream's
  // endpoint id is a key the app makes for each epoch.
  const refused = [undefined, { ...peer, acct: "other" }, { ...peer, role: "host" }]
  const { accept } = localHost()
  for (const candidate of refused) {
    const [stream] = streamPair("c".repeat(64))
    accept(stream, { stream_id: 1, alpn: "local", endpoint_id: "c".repeat(64), dialed: false, peer: candidate })
    await settle()
    expect(stream.codes).toEqual([2])
  }
  // A host without a certificate (local sessions off, or refused) admits nobody.
  const bare = new RemoteHost({ port: 1, password: "x", p2p: { binary: null } })
  const [stream] = streamPair("c".repeat(64))
  ;(bare as unknown as { acceptLocal: (stream: unknown, description: unknown) => void }).acceptLocal(stream, {
    stream_id: 1,
    alpn: "local",
    endpoint_id: "c".repeat(64),
    dialed: false,
    peer,
  })
  await settle()
  expect(stream.codes).toEqual([2])
})
