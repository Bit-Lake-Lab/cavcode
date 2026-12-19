// The remote host against a fake relay and a fake local service: registration, the encrypted tunnel, the allowlist,
// event streams, fragments, and what ends it (remote access off, a revoked session).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import os from "os"
import path from "path"
import { startFakeCloud } from "./fake/cloud"
import { connect } from "./fake/relay-client"

const cloud = startFakeCloud()
process.env.CAVCODE_API_URL = cloud.url
process.env.CAVCODE_IDENTITY_URL = cloud.url
process.env.CAVCODE_SECURETOKEN_URL = cloud.url

const { AccountStore } = await import("../src/account/store")
const { Brand } = await import("../src/brand")
const { RemoteHost } = await import("../src/remote/host")
const { RemoteStatusFile } = await import("../src/remote/status")
const { fragments } = await import("../src/remote/tunnel")

const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-remote-project-")))
const password = "service-password"
const seen: { method: string; path: string; authorization: string | null; body: string }[] = []
const big = "x".repeat(1_500_000) + "ñ€😀".repeat(1000)

const local = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    const body = request.method === "GET" ? "" : await request.text()
    seen.push({
      method: request.method,
      path: url.pathname + url.search,
      authorization: request.headers.get("authorization"),
      body,
    })
    if (request.headers.get("authorization") !== `Basic ${btoa(`opencode:${password}`)}`)
      return new Response("unauthorized", { status: 401 })
    if (url.pathname === "/api/project")
      return Response.json([{ id: "prj_1", canonical: project, sandboxes: [], time: {} }])
    if (url.pathname === "/api/session" && request.method === "GET")
      return Response.json({ data: [{ id: "ses_1", title: "Fix the tests" }], query: url.searchParams.get("limit") })
    if (url.pathname === "/api/session" && request.method === "POST") return Response.json({ data: { id: "ses_2" } })
    if (url.pathname === "/api/session/ses_1/message/msg_big") return Response.json({ data: { text: big } })
    if (url.pathname === "/api/session/ses_1/interrupt") return new Response(null, { status: 204 })
    if (url.pathname === "/api/event") {
      const stream = new ReadableStream({
        async start(controller) {
          const send = (data: unknown) =>
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`))
          send({ id: "evt_1", type: "server.connected", data: {} })
          await Bun.sleep(50)
          send({ id: "evt_2", type: "session.text.delta", data: { delta: "Hel" } })
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    }
    return Response.json({ _tag: "NotFoundError" }, { status: 404 })
  },
})

const credentials = cloud.session()
AccountStore.write({
  uid: "uid-1",
  email: "ana@example.com",
  idToken: credentials.idToken,
  idTokenExpiresAt: Date.now() + 3_600_000,
  refreshToken: credentials.refreshToken,
  sessionId: credentials.sessionId,
  apiKey: "test-key",
  signedInAt: Date.now(),
})

const logs: string[] = []
const controller = new AbortController()
const host = new RemoteHost({ port: local.port!, password, name: "Test Mac", log: (line) => logs.push(line) })
let running: Promise<void>

beforeAll(async () => {
  running = host.run(controller.signal)
  for (let i = 0; i < 100 && cloud.hosts.size === 0; i++) await Bun.sleep(50)
})

afterAll(() => {
  controller.abort()
  local.stop(true)
  cloud.stop()
})

async function client() {
  const registered = [...cloud.hosts.values()][0]!
  return connect({ api: cloud.url, hostID: registered.id, hostPublicKey: registered.public_key, ...credentials })
}

test("the host registers with its name, key and protocol, and reports it", async () => {
  const registered = [...cloud.hosts.values()][0]
  expect(registered?.name).toBe("Test Mac")
  expect(registered?.project).toBeUndefined()
  expect(cloud.calls).toContain(`host headers cli ${Brand.version}`)
  const status = RemoteStatusFile.read()
  expect(status).toMatchObject({ state: "connected", hostID: registered!.id, name: "Test Mac" })
  expect(status!.fingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/)
})

test("requests reach the local service with its password, and only allowed routes do", async () => {
  const app = await client()
  for (let i = 0; i < 50 && !RemoteStatusFile.read()?.devices.length; i++) await Bun.sleep(20)
  expect(RemoteStatusFile.read()!.devices).toMatchObject([{ name: "Pixel 9", platform: "android" }])
  expect(logs).toContain("remote device connected: Pixel 9")

  const list = await app.request("GET", "/api/session", { limit: "500", parentID: "null" })
  expect(list.status).toBe(200)
  expect(list.body.data[0].title).toBe("Fix the tests")
  expect(list.body.query).toBe("100")
  expect(seen.at(-1)!.authorization).toBe(`Basic ${btoa(`opencode:${password}`)}`)

  expect(await app.request("POST", "/api/session/ses_1/interrupt")).toEqual({ status: 204, body: null })

  const shell = await app.request("POST", "/api/session/ses_1/shell", {}, { command: "rm -rf ~" })
  expect(shell.status).toBe(403)
  expect(shell.body._tag).toBe("ForbiddenError")
  const config = await app.request("GET", "/api/config")
  expect(config.status).toBe(403)
  expect(seen.some((request) => request.path.includes("shell") || request.path.includes("config"))).toBe(false)

  const outside = await app.request("POST", "/api/session", {}, { location: { directory: os.homedir() } })
  expect(outside.status).toBe(403)
  const inside = await app.request("POST", "/api/session", {}, { location: { directory: project } })
  expect(inside).toEqual({ status: 200, body: { data: { id: "ses_2" } } })
  const metadata = await app.request("POST", "/api/session/ses_1/prompt", {}, { text: "hi", metadata: { x: 1 } })
  expect(metadata.status).toBe(403)
  const file = await app.request(
    "POST",
    "/api/session/ses_1/prompt",
    {},
    { text: "hi", files: [{ uri: "file:///etc/passwd" }] },
  )
  expect(file.status).toBe(403)

  const malformed = await app.request("GET", "/api/session/../config")
  expect(malformed.status).toBe(400)
  app.close()
  for (let i = 0; i < 50 && RemoteStatusFile.read()?.devices.length; i++) await Bun.sleep(20)
  expect(RemoteStatusFile.read()!.devices).toEqual([])
})

test("event streams forward events and end on unsub; refused streams answer res", async () => {
  const app = await client()
  const events: any[] = []
  const stream = await app.subscribe("/api/event", undefined, (data) => events.push(data))
  for (let i = 0; i < 50 && events.length < 2; i++) await Bun.sleep(20)
  expect(events.map((event) => event.type)).toEqual(["server.connected", "session.text.delta"])
  app.unsubscribe(stream.id)
  expect(await stream.ended).toBe("unsub")
  const refused = await app.subscribe("/api/pty/1/connect", undefined, () => {})
  expect(await refused.ended).toBe("refused 403")
  app.close()
})

test("large responses arrive in fragments that fit the relay", async () => {
  const pieces = fragments(JSON.stringify({ text: big }))
  expect(pieces.length).toBeGreaterThan(2)
  for (const piece of pieces)
    expect(Buffer.byteLength(JSON.stringify({ t: "frag", more: true, data: piece }))).toBeLessThan(512 * 1024 + 64)
  expect(pieces.join("")).toBe(JSON.stringify({ text: big }))
  const quotes = fragments('"'.repeat(600_000))
  for (const piece of quotes) expect(Buffer.byteLength(JSON.stringify(piece))).toBeLessThanOrEqual(512 * 1024 + 2)

  const app = await client()
  const response = await app.request("GET", "/api/session/ses_1/message/msg_big")
  expect(response.status).toBe(200)
  expect(response.body.data.text).toBe(big)
  app.close()
})

test("a revoked session signs CavCode out and stops the host", async () => {
  cloud.revoke()
  await running
  expect(RemoteStatusFile.read()?.state).toBe("signed_out")
  expect(AccountStore.read()).toBeUndefined()
})
