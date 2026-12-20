// Direct connections end to end (cavchat-cloud docs/DIRECT.md §2–3): the real host against the fake relay, a fake
// local service, and the app's side over a real TCP socket on loopback. Offers, the LAN handshake, switching both
// directions, loss, relay restarts with grace and resume, turning direct off, old relays, and sign-out.
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { startFakeCloud } from "./fake/cloud"
import { PathClient } from "./fake/path-client"

const cloud = startFakeCloud({ pingInterval: 200 })
process.env.CAVCODE_API_URL = cloud.url
process.env.CAVCODE_IDENTITY_URL = cloud.url
process.env.CAVCODE_SECURETOKEN_URL = cloud.url

const { AccountStore } = await import("../src/account/store")
const { RemoteHost } = await import("../src/remote/host")
const { RemoteStatusFile } = await import("../src/remote/status")

const password = "service-password"
let streamsOpen = 0
let streamsCancelled = 0
const local = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (request.headers.get("authorization") !== `Basic ${btoa(`opencode:${password}`)}`)
      return new Response("unauthorized", { status: 401 })
    if (url.pathname === "/api/project") return Response.json([])
    if (url.pathname === "/api/session") return Response.json({ data: [{ id: "ses_1", title: "Fix the tests" }] })
    if (url.pathname === "/api/session/ses_1/message/big") return Response.json({ text: "z".repeat(2_000_000) })
    if (url.pathname === "/api/event") {
      streamsOpen++
      let timer: ReturnType<typeof setInterval>
      const stream = new ReadableStream({
        start(controller) {
          const send = (data: unknown) =>
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`))
          send({ type: "server.connected" })
          let n = 0
          timer = setInterval(() => send({ type: "tick", n: n++ }), 50)
        },
        cancel() {
          clearInterval(timer)
          streamsCancelled++
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    }
    return Response.json({ _tag: "NotFoundError" }, { status: 404 })
  },
})

const credentials = cloud.session({ deviceId: "dev_mac" })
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
const host = new RemoteHost({
  port: local.port!,
  password,
  name: "Test Mac",
  log: (line) => logs.push(line),
  direct: { addresses: async () => [{ host: "127.0.0.1", bind: "127.0.0.1" }], timing: { grace: 1_500 } },
})
let running: Promise<void>

async function until(check: () => boolean, what: string, timeout = 5_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await Bun.sleep(20)
  }
}

const registered = () => [...cloud.hosts.values()].at(-1)!

async function client() {
  await until(() => cloud.hosts.size > 0, "host registered")
  const target = registered()
  return PathClient.connect({ api: cloud.url, hostID: target.id, hostPublicKey: target.public_key, ...credentials })
}

/** A client on a direct LAN connection both ways, as the app gets after `path.hello`. */
async function direct() {
  const app = await client()
  const offer = await app.hello(["lan", "iroh"])
  const switched = app.waitFor((message) => message.t === "path.switch" && message.path === "lan")
  const conn = await app.connectLan(offer)
  await switched
  await until(() => device(app.channel)?.path === "lan", "status shows lan")
  return { app, offer, conn }
}

const device = (channel: string) => RemoteStatusFile.read()?.devices.find((entry) => entry.channel === channel)

beforeAll(async () => {
  running = host.run(controller.signal)
  await until(() => cloud.hosts.size > 0, "host registered")
})

afterAll(() => {
  controller.abort()
  local.stop(true)
  cloud.stop()
})

test("the relay's features reach the host, and a client that never says path.hello stays on the relay", async () => {
  const app = await client()
  expect(app.opened.features).toEqual(["path-report"])
  const list = await app.request("GET", "/api/session")
  expect(list).toEqual({ status: 200, body: { data: [{ id: "ses_1", title: "Fix the tests" }] } })
  await until(() => !!device(app.channel), "device listed")
  expect(device(app.channel)).toMatchObject({ path: "relay", name: "Pixel 9" })
  expect(RemoteStatusFile.read()?.direct).toBe(true)
  // Nothing opened a port, and nothing was reported.
  expect(host.direct.listening).toBeUndefined()
  expect(cloud.pathReports).toEqual([])
  app.close()
})

test("path.hello gets a single-use offer with the listener's LAN address", async () => {
  const app = await client()
  const offer = await app.hello(["lan"])
  expect(offer).toMatchObject({ t: "path.offer", v: 1, expires_in: 60 })
  expect(Buffer.from(offer.offer, "base64url")).toHaveLength(16)
  expect(Buffer.from(offer.secret, "base64url")).toHaveLength(32)
  expect(offer.lan).toEqual([{ host: "127.0.0.1", port: host.direct.listening }])
  // Only paths this version offers count: a client that lists only iroh gets nothing it could use.
  expect(await app.hello(["iroh"])).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  // At most 4 unexpired offers per channel.
  for (let i = 0; i < 3; i++) expect((await app.hello()).offer).toBeString()
  expect(await app.hello()).toEqual({ t: "path.offer", v: 1, refused: "busy" })
  app.close()
})

test("a LAN connection carries requests, events and large messages while the relay carries nothing", async () => {
  const { app } = await direct()
  await until(
    () => cloud.pathReports.some((entry) => entry.channel === app.channel && entry.path === "lan"),
    "lan report",
  )
  expect(app.writing).toBe("direct")
  expect(app.readingPath).toBe("direct")
  const before = { ...cloud.relayed.get(app.channel)! }

  const list = await app.request("GET", "/api/session")
  expect(list.body.data[0].title).toBe("Fix the tests")
  const big = await app.request("GET", "/api/session/ses_1/message/big")
  expect(big.body.text).toHaveLength(2_000_000)
  const events: any[] = []
  const stream = await app.subscribe("/api/event", (data) => events.push(data))
  await until(() => events.length >= 3, "events over the direct connection")
  expect(events[0].type).toBe("server.connected")

  expect(cloud.relayed.get(app.channel)).toEqual(before)
  app.close()
  void stream
})

test("a frame that does not open closes the attempt without an answer, and the offer stays usable once", async () => {
  const app = await client()
  const offer = await app.hello()
  await expect(app.connectLan(offer, { tamper: true })).rejects.toThrow()
  await app.connectLan(offer)
  await app.waitFor((message) => message.t === "path.switch")
  // Used: a second connection with the same offer is closed.
  const other = await client()
  await expect(other.connectLan(offer)).rejects.toThrow()
  app.close()
  other.close()
})

test("a lost connection sends path.lost, ends the streams without end, and keeps answering on the relay", async () => {
  const { app, conn } = await direct()
  const events: any[] = []
  await app.subscribe("/api/event", (data) => events.push(data))
  await until(() => events.length >= 2, "events")
  const cancelled = streamsCancelled
  const lost = app.waitFor((message) => message.t === "path.lost")
  await app.breakDirect(false)
  expect(await lost).toMatchObject({ t: "path.lost", v: 1, conn })
  await until(() => streamsCancelled > cancelled, "the host closed the local stream")
  await until(() => device(app.channel)?.path === "relay", "status back to relay")
  await until(() => cloud.pathReports.at(-1)?.path === "relay", "relay report")
  expect(cloud.pathReports.at(-1)).toEqual({ channel: app.channel, path: "relay" })
  expect(app.control.some((message) => message.t === "end")).toBe(false)
  const list = await app.request("GET", "/api/session")
  expect(list.status).toBe(200)
  // A new offer works after a loss.
  const offer = await app.hello()
  await app.connectLan(offer)
  await app.waitFor((message) => message.t === "path.switch" && message.path === "lan")
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  app.close()
})

test("the client's path.lost on the relay moves the host back too", async () => {
  const { app } = await direct()
  await app.breakDirect(true)
  await until(() => device(app.channel)?.path === "relay", "status back to relay")
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  app.close()
})

test("after a relay restart the session stays on its direct connection and resumes on a new channel", async () => {
  const { app } = await direct()
  const session = device(app.channel)!.session
  const oldHost = registered().id
  cloud.restart(1001)
  await app.relayClosed
  await until(() => RemoteStatusFile.read()?.devices.some((entry) => entry.detached) === true, "detached")
  // Still answering on the direct connection without any relay.
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  await until(() => cloud.hosts.size > 0 && registered().id !== oldHost, "host registered again")
  // The app finds the computer again under its new host id by the device id the hosts list carries.
  const listed = (await (
    await fetch(`${cloud.url}/v1/remote/hosts`, {
      headers: { authorization: `Bearer ${credentials.idToken}`, "x-cavchat-session": credentials.sessionId },
    })
  ).json()) as { hosts: { id: string; device_id: string | null; connected_at: string }[] }
  expect(listed.hosts.map((entry) => [entry.id, entry.device_id])).toEqual([[registered().id, "dev_mac"]])
  expect(Number.isNaN(Date.parse(listed.hosts[0]!.connected_at))).toBe(false)
  const resumed = await app.resume(registered().id, registered().public_key)
  expect(resumed).toEqual({ t: "path.resumed", v: 1, ok: true })
  await until(() => device(app.channel)?.detached === undefined && device(app.channel)?.path === "lan", "resumed")
  expect(device(app.channel)!.session).toBe(session)
  await until(() => cloud.pathReports.some((entry) => entry.channel === app.channel && entry.path === "lan"), "report")
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  expect(RemoteStatusFile.read()!.devices.filter((entry) => entry.session === session)).toHaveLength(1)
  app.close()
})

test("a resume with a wrong proof is refused and the new channel works as a new one", async () => {
  const { app } = await direct()
  const oldHost = registered().id
  cloud.restart(1001)
  await until(() => cloud.hosts.size > 0 && registered().id !== oldHost, "host registered again")
  const refused = await app.resume(registered().id, registered().public_key, {
    proof: Buffer.alloc(32, 1).toString("base64url"),
  })
  expect(refused).toEqual({ t: "path.resumed", v: 1, ok: false })
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  // The refused client closed its old connection; the detached session ends with it.
  await until(() => !RemoteStatusFile.read()!.devices.some((entry) => entry.detached), "detached session gone")
  app.close()
})

test("a resume from another device, or from a device the relay does not name, is refused", async () => {
  const { app } = await direct()
  const oldHost = registered().id
  cloud.restart(1001)
  await until(() => cloud.hosts.size > 0 && registered().id !== oldHost, "host registered again")
  // The proof is right, but the relay names another device for the new channel: refused.
  cloud.device = { id: "dev_tablet", name: "Tablet", platform: "android" }
  expect(await app.resume(registered().id, registered().public_key)).toEqual({ t: "path.resumed", v: 1, ok: false })
  app.close()

  const second = await direct()
  const host = registered().id
  cloud.device = { id: "dev_phone", name: "Pixel 9", platform: "android" }
  cloud.restart(1001)
  await until(() => cloud.hosts.size > 0 && registered().id !== host, "host registered again")
  cloud.device = { name: "Pixel 9", platform: "android" }
  expect(await second.app.resume(registered().id, registered().public_key)).toEqual({
    t: "path.resumed",
    v: 1,
    ok: false,
  })
  second.app.close()
  cloud.device = { id: "dev_phone", name: "Pixel 9", platform: "android" }
})

test("a detached session that is not resumed closes after the grace period", async () => {
  const { app } = await direct()
  const oldHost = registered().id
  cloud.restart(1001)
  await until(() => RemoteStatusFile.read()?.devices.some((entry) => entry.detached) === true, "detached")
  await app.directClosed
  await until(() => !RemoteStatusFile.read()!.devices.some((entry) => entry.detached), "detached session gone")
  await until(() => cloud.hosts.size > 0 && registered().id !== oldHost, "host registered again")
  app.close()
})

test("turning direct connections off moves both directions back with planned switches and closes the connection", async () => {
  const { app } = await direct()
  host.setDirect(false)
  await app.waitFor((message) => message.t === "path.switch" && message.path === "relay")
  await app.directClosed
  await until(() => device(app.channel)?.path === "relay", "status back to relay")
  expect(RemoteStatusFile.read()?.direct).toBe(false)
  expect(host.direct.listening).toBeUndefined()
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  expect(await app.hello()).toEqual({ t: "path.offer", v: 1, refused: "disabled" })
  host.setDirect(true)
  expect((await app.hello()).offer).toBeString()
  app.close()
})

test("an old relay without path-report gets no reports and keeps the host connected", async () => {
  cloud.features = []
  const oldHost = registered().id
  const reports = cloud.pathReports.length
  cloud.restart(1001)
  await until(() => cloud.hosts.size > 0 && registered().id !== oldHost, "host registered again")
  const { app } = await direct()
  expect(app.opened.features).toBeUndefined()
  expect((await app.request("GET", "/api/session")).status).toBe(200)
  await Bun.sleep(1_200)
  expect(cloud.pathReports.length).toBe(reports)
  expect(cloud.hostCloses.filter((entry) => entry.code === 4400)).toEqual([])
  app.close()
  cloud.features = ["path-report"]
})

test("the client moving back to the relay and closing at once keeps its subscription, with no loss", async () => {
  const { app } = await direct()
  const ticks: number[] = []
  await app.subscribe("/api/event", (data) => ticks.push(data.n ?? -1))
  await until(() => ticks.length > 2, "events on the direct connection")
  const cancelled = streamsCancelled
  // The client switches back and closes its socket as soon as it reads the host's answering switch.
  app.switchToRelay()
  await app.waitFor((message) => message.t === "path.switch" && message.path === "relay")
  await app.directClosed
  await until(() => device(app.channel)?.path === "relay", "status back to relay")
  const seen = ticks.length
  await until(() => ticks.length > seen + 2, "events on the relay")
  expect(app.control.some((message) => message.t === "path.lost")).toBe(false)
  expect(streamsCancelled).toBe(cancelled)
  app.close()
})

test("the relay pings the host, which answers while its traffic is on a direct path", async () => {
  const { app } = await direct()
  const pongs = cloud.hostPongs
  await until(() => cloud.hostPongs > pongs + 1, "pongs from the host")
  app.close()
})

test("an app that opened its own session with POST /v1/sessions is named as it said", async () => {
  const response = await fetch(`${cloud.url}/v1/sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${credentials.idToken}`, "content-type": "application/json" },
    body: JSON.stringify({ client: "android", device: { name: "Galaxy Tab", platform: "android" } }),
  })
  expect(response.status).toBe(201)
  const opened = (await response.json()) as { session: { id: string; device_id: string; current: boolean } }
  expect(opened.session.current).toBe(true)
  await until(() => cloud.hosts.size > 0, "host registered")
  const target = registered()
  const app = await PathClient.connect({
    api: cloud.url,
    hostID: target.id,
    hostPublicKey: target.public_key,
    idToken: credentials.idToken,
    sessionId: opened.session.id,
  })
  await until(() => device(app.channel)?.name === "Galaxy Tab", "device named by its session")
  expect(device(app.channel)?.id).toBe(opened.session.device_id)
  app.close()
})

test("4401 ends every session, direct connections included, and signs CavCode out", async () => {
  const { app } = await direct()
  cloud.revoke()
  await running
  await app.directClosed
  expect(RemoteStatusFile.read()?.state).toBe("signed_out")
  expect(AccountStore.read()).toBeUndefined()
  expect(host.direct.listening).toBeUndefined()
  expect(logs.some((line) => /secret|offer/i.test(line))).toBe(false)
})
