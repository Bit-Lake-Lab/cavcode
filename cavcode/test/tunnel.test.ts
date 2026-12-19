// The tunnel on its own: contiguous fragments under concurrent sends, refusing oversized messages, and model
// references without a provider.
import { expect, test } from "bun:test"
import { limits, type Local, Tunnel } from "../src/remote/tunnel"

function setup(local: Partial<Local> = {}) {
  const sent: string[] = []
  const calls: { method: string; path: string; body: unknown }[] = []
  let queue = Promise.resolve()
  const tunnel = new Tunnel(
    {
      request: async (method, path, _query, body) => {
        calls.push({ method, path, body })
        return local.request
          ? local.request(method, path, _query, body, new AbortController().signal)
          : { status: 204, body: null }
      },
      stream: local.stream ?? async function* () {},
    },
    { projects: async () => [] },
    // Like the host: each call is one entry on the channel's queue, sealed and sent in order.
    (frames) => {
      const next = queue.then(async () => {
        for (const frame of frames) {
          sent.push(frame)
          await Bun.sleep(0)
        }
      })
      queue = next
      return next
    },
  )
  return { tunnel, sent, calls }
}

const settle = () => Bun.sleep(20)

test("the fragments of a large message are never interleaved with another message", async () => {
  const big = { t: "res", id: 1, status: 200, body: "x".repeat(limits.fragment * 2 + 10) }
  const { tunnel, sent } = setup()
  await Promise.all([tunnel.send(big), tunnel.send({ t: "evt", id: 2, data: {} }), tunnel.send(big)])
  const frames = sent.map((text) => JSON.parse(text))
  // Every run of fragments ends with more:false before any other frame starts.
  let open = false
  for (const frame of frames) {
    if (frame.t === "frag") open = frame.more
    else expect(open).toBe(false)
  }
  expect(frames.filter((frame) => frame.t === "frag" && frame.more === false)).toHaveLength(2)
})

test("an oversized message is refused with 413 and its remaining fragments are skipped", async () => {
  const { tunnel, sent, calls } = setup()
  const chunk = "y".repeat(limits.fragment)
  const head = JSON.stringify({
    t: "req",
    id: 7,
    method: "POST",
    path: "/api/session/ses_1/prompt",
    body: { text: "" },
  })
  tunnel.receive(JSON.stringify({ t: "frag", more: true, data: head.slice(0, -3) }))
  for (let bytes = 0; bytes <= limits.message + limits.fragment; bytes += chunk.length)
    tunnel.receive(JSON.stringify({ t: "frag", more: true, data: chunk }))
  tunnel.receive(JSON.stringify({ t: "frag", more: false, data: '"}}' }))
  await settle()
  expect(sent.map((text) => JSON.parse(text))).toEqual([
    { t: "res", id: 7, status: 413, body: { _tag: "PayloadTooLargeError", message: "The message is over 16 MiB" } },
  ])
  expect(calls).toHaveLength(0)
  // The next message is read normally.
  tunnel.receive(JSON.stringify({ t: "req", id: 8, method: "GET", path: "/api/session/ses_1" }))
  await settle()
  expect(calls.map((call) => call.path)).toEqual(["/api/session/ses_1"])
})

test("a model reference without providerID gets the cavs provider", async () => {
  const { tunnel, calls } = setup()
  tunnel.receive(
    JSON.stringify({
      t: "req",
      id: 3,
      method: "POST",
      path: "/api/session/ses_1/model",
      body: { model: { id: "qwen3.5-9b" } },
    }),
  )
  tunnel.receive(
    JSON.stringify({
      t: "req",
      id: 4,
      method: "POST",
      path: "/api/session/ses_1/model",
      body: { model: { id: "qwen3.5-4b", providerID: "cavs" } },
    }),
  )
  await settle()
  expect(calls.map((call) => call.body)).toEqual([
    { model: { id: "qwen3.5-9b", providerID: "cavs" } },
    { model: { id: "qwen3.5-4b", providerID: "cavs" } },
  ])
})
