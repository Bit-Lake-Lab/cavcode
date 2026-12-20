// The engine's client side against a scripted engine (cavchat-p2p docs/ENGINE_API.md): commands and replies, stream
// events, bytes held before anyone listens (bounded), writes one at a time with back-pressure (and the sidecar's
// `BUSY`), the ends of a stream, and an engine that exits.
import { expect, test } from "bun:test"
import { Engine, EngineError, type StreamDescription } from "../src/remote/p2p/engine"
import { earlyLimit } from "../src/remote/p2p/stream"
import { settle } from "./lib/direct"
import { ScriptedEngine } from "./lib/engine"

const description = (overrides: Partial<StreamDescription> = {}): StreamDescription => ({
  stream_id: 1,
  alpn: "path",
  endpoint_id: "a".repeat(64),
  dialed: false,
  path: "direct",
  network: "private",
  offers: [],
  ...overrides,
})

function opened(overrides: Partial<StreamDescription> = {}) {
  const transport = new ScriptedEngine()
  const engine = new Engine(transport)
  const streams: ReturnType<Engine["adopt"]>[] = []
  engine.listen({ stream: (stream) => void streams.push(stream) })
  transport.emit({ type: "stream_opened", ...description(overrides) })
  return { transport, engine, stream: streams[0]! }
}

test("replies resolve their command, refusals reject with the engine's code and reason", async () => {
  const transport = new ScriptedEngine()
  transport.answer = (method) => {
    if (method === "local_config") throw new EngineError("CERT_INVALID", "bad", "wrong_account")
    return { endpoint_id: "b".repeat(64), role: "host", port: 4242 }
  }
  const engine = new Engine(transport)
  expect(await engine.start({ role: "host", no_relays: true })).toMatchObject({ port: 4242 })
  expect(transport.commands[0]).toMatchObject({ method: "start", params: { role: "host", no_relays: true } })
  const refused = await engine.localConfig({ certificate: "x", authorities: [] }).catch((error) => error)
  expect(refused).toBeInstanceOf(EngineError)
  expect(refused).toMatchObject({ code: "CERT_INVALID", reason: "wrong_account" })
})

test("a stream nobody takes is closed; a dialed stream is the same object as its stream_opened", async () => {
  const transport = new ScriptedEngine()
  const engine = new Engine(transport)
  transport.emit({ type: "stream_opened", ...description({ stream_id: 7 }) })
  await settle()
  expect(transport.sent("close")).toEqual([{ method: "close", params: { stream_id: 7, code: 0 }, data: undefined }])
  engine.listen({ stream: () => {} })
  transport.emit({ type: "stream_opened", ...description({ stream_id: 8, dialed: true }) })
  expect(engine.adopt(description({ stream_id: 8, dialed: true }))).toBe(engine.adopt(description({ stream_id: 8 })))
})

test("bytes that arrive before anyone listens wait; route changes reach the listener", async () => {
  const { transport, stream } = opened({ path: "relay", network: null })
  transport.emit({ type: "stream_data", stream_id: 1, data: Buffer.from("hello").toString("base64") })
  const chunks: string[] = []
  let routes = 0
  stream.listen({
    data: (chunk) => chunks.push(Buffer.from(chunk).toString()),
    drain: () => {},
    closed: () => {},
    route: () => routes++,
  })
  expect(chunks).toEqual(["hello"])
  expect(stream.direct).toBe(false)
  transport.emit({ type: "path_changed", stream_id: 1, path: "direct", network: "public", rtt_ms: 12 })
  expect(routes).toBe(1)
  expect(stream.direct).toBe(true)
  expect(stream.network).toBe("public")
})

test("a stream nobody reads holds at most 2 MiB; past that it closes with code 6", async () => {
  const { transport, stream } = opened()
  const piece = Buffer.alloc(256 * 1024, 1).toString("base64")
  for (let sent = 0; sent < earlyLimit; sent += 256 * 1024)
    transport.emit({ type: "stream_data", stream_id: 1, data: piece })
  await settle()
  expect(transport.sent("close")).toEqual([])
  transport.emit({ type: "stream_data", stream_id: 1, data: piece })
  await settle()
  expect(transport.sent("close").at(-1)?.params).toEqual({ stream_id: 1, code: 6 })
  // Whoever listens late learns it closed, and gets none of what was dropped.
  const chunks: Uint8Array[] = []
  const closed: (Error | undefined)[] = []
  stream.listen({ data: (chunk) => chunks.push(chunk), drain: () => {}, closed: (error) => closed.push(error) })
  expect(chunks).toEqual([])
  expect(closed.map((error) => error?.message)).toEqual(["unread (6)"])
})

test("a write the sidecar answers with BUSY goes again, in order, and nothing is lost", async () => {
  const { transport, stream } = opened()
  let busy = 2
  transport.answer = (method) => {
    if (method === "write" && busy-- > 0) throw new EngineError("BUSY", "too much waiting to be sent")
    return {}
  }
  let drains = 0
  const closed: (Error | undefined)[] = []
  stream.listen({ data: () => {}, drain: () => drains++, closed: (error) => closed.push(error) })
  stream.write(Buffer.from("first"))
  await Bun.sleep(20)
  stream.write(Buffer.from("second"))
  await Bun.sleep(200)
  const written = transport.sent("write").map((command) => Buffer.from(command.data!).toString())
  // The refused bytes go first again, joined with what was queued meanwhile.
  expect(written).toEqual(["first", "firstsecond", "firstsecond"])
  expect(stream.buffered).toBe(0)
  expect(closed).toEqual([])
  expect(transport.sent("close")).toEqual([])
})

test("writes go one at a time, small ones joined, big ones split; drain once all are taken", async () => {
  const { transport, stream } = opened()
  transport.hold.add("write")
  let drains = 0
  stream.listen({ data: () => {}, drain: () => drains++, closed: () => {} })
  stream.write(new Uint8Array(10))
  stream.write(new Uint8Array(20))
  stream.write(new Uint8Array(30))
  await settle()
  expect(transport.sent("write").map((command) => command.data!.length)).toEqual([10])
  expect(stream.buffered).toBe(60)
  transport.release("write")
  await settle()
  // The two queued meanwhile go as one command.
  expect(transport.sent("write").map((command) => command.data!.length)).toEqual([10, 50])
  transport.release("write")
  await settle()
  expect(stream.buffered).toBe(0)
  expect(drains).toBe(1)
  stream.write(new Uint8Array(1_200_000))
  for (let i = 0; i < 3; i++) {
    await settle()
    transport.release("write")
  }
  await settle()
  expect(
    transport
      .sent("write")
      .slice(2)
      .map((command) => command.data!.length),
  ).toEqual([524_288, 524_288, 151_424])
})

test("end finishes after the queued writes; the peer's end after ours closes the stream cleanly", async () => {
  const { transport, stream } = opened()
  const closed: (Error | undefined)[] = []
  stream.listen({ data: () => {}, drain: () => {}, closed: (error) => closed.push(error) })
  transport.hold.add("write")
  stream.write(new Uint8Array(5))
  stream.end()
  await settle()
  expect(transport.sent("finish")).toEqual([])
  transport.release("write")
  await settle()
  expect(transport.sent("finish")).toHaveLength(1)
  transport.emit({ type: "stream_end", stream_id: 1 })
  await settle()
  expect(transport.sent("close").at(-1)?.params).toEqual({ stream_id: 1, code: 0 })
  expect(closed).toEqual([undefined])
})

test("a stream the engine closes reports why; destroy tells the peer a code and reports once", async () => {
  const first = opened()
  const errors: (Error | undefined)[] = []
  first.stream.listen({ data: () => {}, drain: () => {}, closed: (error) => errors.push(error) })
  first.transport.emit({ type: "stream_closed", stream_id: 1, reason: "revoked" })
  expect(errors[0]?.message).toBe("revoked")
  expect(first.stream.closedBy).toEqual({ reason: "revoked" })
  const second = opened()
  const closes: (Error | undefined)[] = []
  second.stream.listen({ data: () => {}, drain: () => {}, closed: (error) => closes.push(error) })
  second.stream.destroy(6)
  second.transport.emit({ type: "stream_closed", stream_id: 1, reason: "closed" })
  await settle()
  expect(second.transport.sent("close").at(-1)?.params).toEqual({ stream_id: 1, code: 6 })
  expect(closes).toEqual([undefined])
})

test("when the engine exits its streams close as shut down", async () => {
  const { transport, stream } = opened()
  const errors: (Error | undefined)[] = []
  stream.listen({ data: () => {}, drain: () => {}, closed: (error) => errors.push(error) })
  await transport.close()
  await settle()
  expect(errors[0]?.message).toBe("shutdown")
})
