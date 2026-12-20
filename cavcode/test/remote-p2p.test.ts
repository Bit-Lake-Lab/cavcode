// The p2p engine end to end (cavchat-cloud docs/DIRECT.md §4, §5): the real host with the real cavchat-p2p sidecar,
// the fake relay and account API (which signs certificates with the contract's test authority), and an app's engine
// as a second sidecar. The `iroh` path: offer, allowlist, handshake, switching. Local sessions: certificates, the
// session itself, revocation, another account, sign-out. Skipped when no sidecar build is on this machine; the local
// session tests need an engine of 0.2.0 or later (per-epoch local endpoints), which the host requires for them.
import "./lib/home"
import fs from "fs"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { testAuthority } from "./fake/authority"
import { startFakeCloud } from "./fake/cloud"
import { LocalClient, P2PClient, testSidecar } from "./fake/p2p-client"
import { PathClient } from "./fake/path-client"

const binary = testSidecar()
const { engineVersion, supportsLocal } = await import("../src/remote/p2p/binary")
const localCapable = !!binary && supportsLocal(engineVersion(binary))

const cloud = startFakeCloud({ features: ["path-report", "iroh"], pingInterval: 1_000 })
process.env.CAVCODE_API_URL = cloud.url
process.env.CAVCODE_IDENTITY_URL = cloud.url
process.env.CAVCODE_SECURETOKEN_URL = cloud.url

const { AccountStore } = await import("../src/account/store")
const { Paths } = await import("../src/paths")
const { RemoteHost } = await import("../src/remote/host")
const { RemoteStatusFile } = await import("../src/remote/status")

const password = "service-password"
const local = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (request.headers.get("authorization") !== `Basic ${btoa(`opencode:${password}`)}`)
      return new Response("unauthorized", { status: 401 })
    if (url.pathname === "/api/project") return Response.json([])
    if (url.pathname === "/api/session") return Response.json({ data: [{ id: "ses_1", title: "Fix the tests" }] })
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
  deviceId: "dev_mac",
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
  direct: { addresses: async () => [{ host: "127.0.0.1", bind: "127.0.0.1" }] },
  p2p: {
    binary: binary ?? null,
    noRelays: true,
    authorities: [testAuthority],
    timing: { revocations: 300 },
  },
})
let running: Promise<void>
const clients: P2PClient[] = []

async function until(check: () => boolean, what: string, timeout = 10_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await Bun.sleep(25)
  }
}

const registered = () => [...cloud.hosts.values()].at(-1)!
const device = (match: (entry: { channel: string; path?: string; id?: string }) => boolean) =>
  RemoteStatusFile.read()?.devices.find(match)

async function engine() {
  const client = await P2PClient.start(binary!, { noRelays: true })
  clients.push(client)
  return client
}

async function relayClient() {
  await until(() => cloud.hosts.size > 0, "host registered")
  const target = registered()
  return PathClient.connect({ api: cloud.url, hostID: target.id, hostPublicKey: target.public_key, ...credentials })
}

/** The host's current local endpoint (a new one each epoch), as an app would find it on this network. */
async function localTarget() {
  await until(() => !!host.p2p.advertised, "host advertised")
  const [current] = await host.p2p.localEndpoints()
  if (!current) throw new Error("the host has no local endpoint")
  return { endpointID: current.endpoint_id, addrs: [`127.0.0.1:${current.port}`] }
}

/** An app's local session to the host with a fresh certificate for `session`. */
async function localSession(session = cloud.session()) {
  const client = await engine()
  await client.certify(cloud.url, session)
  const target = await localTarget()
  const { stream, description } = await client.dialLocal(target.endpointID, target.addrs)
  return { client, session, app: new LocalClient(stream, description) }
}

describe.skipIf(!binary)("p2p engine", () => {
  beforeAll(async () => {
    running = host.run(controller.signal)
    await until(() => !!host.p2p.endpointID, "engine running")
  })

  afterAll(async () => {
    if (process.env.P2P_TEST_LOGS) console.error(logs.join("\n"))
    controller.abort()
    await running
    await Promise.all(clients.map((client) => client.stop()))
    local.stop(true)
    cloud.stop()
  })

  test("the engine runs with the device key in a file only the user can read, never in the logs", async () => {
    const stored = JSON.parse(fs.readFileSync(Paths.remoteIdentity, "utf8"))
    expect(stored.session_id).toBe(credentials.sessionId)
    expect(typeof stored.secret_key).toBe("string")
    if (process.platform !== "win32") expect(fs.statSync(Paths.remoteIdentity).mode & 0o777).toBe(0o600)
    expect(logs.join("\n")).not.toContain(stored.secret_key)
    expect(logs.join("\n")).toContain(host.p2p.endpointID!)
  })

  test("an iroh offer carries the engine's endpoint; the connection carries the traffic once it is direct", async () => {
    const client = await engine()
    const app = await relayClient()
    const offer = await app.hello(["iroh"], client.endpointID)
    expect(offer.iroh.endpoint_id).toBe(host.p2p.endpointID)
    expect(offer.iroh.direct_addrs.length).toBeGreaterThan(0)
    expect(offer.lan).toEqual([])
    const switched = app.waitFor((message) => message.t === "path.switch" && message.path === "iroh")
    await app.connectIroh(offer, client)
    await switched
    await until(() => device((entry) => entry.channel === app.channel)?.path === "iroh", "status shows iroh")
    await until(
      () => cloud.pathReports.some((entry) => entry.channel === app.channel && entry.path === "iroh"),
      "iroh report",
    )
    const before = { ...cloud.relayed.get(app.channel)! }
    expect(await app.request("GET", "/api/session")).toEqual({
      status: 200,
      body: { data: [{ id: "ses_1", title: "Fix the tests" }] },
    })
    expect(cloud.relayed.get(app.channel)).toEqual(before)
    app.close()
  })

  test("only the announced endpoint gets in, and only once per offer", async () => {
    const client = await engine()
    const stranger = await engine()
    const app = await relayClient()
    const offer = await app.hello(["lan", "iroh"], client.endpointID)
    // An endpoint the client did not announce is refused by the engine's gate.
    const refused = await stranger.dialPath(offer.iroh).then(
      async (stream) => {
        await until(() => stream.isClosed, "stranger's stream closed")
        return stream.closedBy
      },
      (error) => ({ reason: String(error.code ?? error) }),
    )
    expect(refused?.reason).not.toBe("closed")
    await app.connectIroh(offer, client)
    // The offer is used: its allowlist entry is gone, so the same endpoint cannot open another connection with it.
    const second = await client.dialPath(offer.iroh).then(
      async (stream) => {
        await until(() => stream.isClosed, "second stream closed")
        return stream.closedBy
      },
      (error) => ({ reason: String(error.code ?? error) }),
    )
    expect(second?.reason).not.toBe("closed")
    app.close()
  })

  test.skipIf(!localCapable)(
    "a local session: certificates checked by the engines, path.info both ways, then the tunnel",
    async () => {
      const { app, session } = await localSession()
      const info = await app.info
      expect(info).toMatchObject({ t: "path.info", v: 1, name: "Test Mac", device_id: "dev_mac" })
      expect(await app.request("GET", "/api/session")).toEqual({
        status: 200,
        body: { data: [{ id: "ses_1", title: "Fix the tests" }] },
      })
      await until(
        () => device((entry) => entry.path === "local")?.id === `dev_${session.sessionId}`,
        "status shows local",
      )
      expect(device((entry) => entry.path === "local")).toMatchObject({ name: "Pixel 9", platform: "android" })
      expect(cloud.certificates.some((entry) => entry.role === "host" && entry.session === credentials.sessionId)).toBe(
        true,
      )
      if (process.platform !== "win32") expect(fs.statSync(Paths.remoteCertificate).mode & 0o777).toBe(0o600)
      app.close()
      await until(() => !device((entry) => entry.path === "local"), "local session gone")
    },
  )

  test.skipIf(!localCapable)(
    "the apps of the account find this computer on this network (DNS-SD), never its device key",
    async () => {
      const client = await engine()
      await client.certify(cloud.url, cloud.session())
      const target = await localTarget()
      const found = new Promise<Record<string, unknown>>((resolve) =>
        client.engine.listen({ stream: () => {}, peerFound: (peer) => resolve(peer as never) }),
      )
      await client.engine.browseStart()
      const peer = await Promise.race([found, Bun.sleep(8_000).then(() => undefined)])
      expect(peer).toMatchObject({ endpoint_id: target.endpointID, name: "Test Mac", dev: "dev_mac" })
      // The record names the per-epoch local endpoint: the device key (the path endpoint) never shows on the network.
      expect(peer?.endpoint_id).not.toBe(host.p2p.endpointID)
    },
  )

  test.skipIf(!localCapable)(
    "a revoked account session loses its local session within one revocation refresh",
    async () => {
      const { app, session } = await localSession()
      await app.info
      await until(() => !!device((entry) => entry.path === "local"), "local session listed")
      cloud.end(session.sessionId)
      const closed = await app.closed
      expect(closed).toEqual({ reason: "peer_closed", code: 3 })
      await until(() => !device((entry) => entry.path === "local"), "local session gone")
    },
  )

  test.skipIf(!localCapable)("a device of another account cannot open a local session", async () => {
    const client = await engine()
    await client.certify(cloud.url, cloud.session({ uid: "uid-2" }))
    const target = await localTarget()
    const failed = await client.dialLocal(target.endpointID, target.addrs).then(
      ({ stream }) => stream.closedBy?.reason ?? "open",
      (error) => String(error.code ?? error),
    )
    expect(failed).not.toBe("open")
    expect(device((entry) => entry.path === "local")).toBeUndefined()
  })

  test.skipIf(localCapable)("an engine older than 0.2.0 runs the iroh path but never local sessions", async () => {
    await Bun.sleep(500)
    expect(host.p2p.advertised).toBeUndefined()
    expect(cloud.certificates.some((entry) => entry.role === "host")).toBe(false)
    expect(logs.some((line) => line.includes("older than 0.2.0: local sessions stay off"))).toBe(true)
  })

  test("sign-out ends local and iroh sessions and forgets the device key and certificate", async () => {
    const app = localCapable ? (await localSession()).app : undefined
    await app?.info
    const client = await engine()
    const relay = await relayClient()
    const offer = await relay.hello(["iroh"], client.endpointID)
    const { stream } = await relay.connectIroh(offer, client)
    cloud.revoke()
    await running
    if (app) expect((await app.closed).reason).toBe("peer_closed")
    await until(() => stream.isClosed, "iroh stream closed")
    expect(fs.existsSync(Paths.remoteIdentity)).toBe(false)
    expect(fs.existsSync(Paths.remoteCertificate)).toBe(false)
    expect(RemoteStatusFile.read()?.state).toBe("signed_out")
  })
})
