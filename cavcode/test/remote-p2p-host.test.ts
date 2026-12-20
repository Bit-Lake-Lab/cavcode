// The p2p engine's lifecycle on the host (cavchat-cloud docs/DIRECT.md §4.1, §5.1–5.3) against a scripted engine and
// a scripted account API: when it runs and with which relays, the device key, the engine's version, the certificate
// and its renewal (refusals, backoff, the engine-verified expiry), revocations, advertising, local sessions turned off
// and on, sign-out, and an engine that exits. The last tests run the real engine when one is on this machine.
import "./lib/home"
import fs from "fs"
import { beforeEach, describe, expect, test } from "bun:test"
import { testAuthority } from "./fake/authority"
import { testSidecar } from "./fake/p2p-client"
import { ScriptedEngine } from "./lib/engine"
import { settle } from "./lib/direct"

const { AccountStore } = await import("../src/account/store")
const { ApiError } = await import("../src/account/api")
const { Paths } = await import("../src/paths")
const { DirectService } = await import("../src/remote/direct/service")
const { HostEngine, irohRelayList, resetRenewalBackoff, validSecretKey } = await import("../src/remote/p2p/host")
const { CertificateStore } = await import("../src/remote/p2p/certificate")
const { DeviceIdentity } = await import("../src/remote/p2p/identity")
const { EngineError } = await import("../src/remote/p2p/engine")

const endpoint = "e".repeat(64)
const day = 24 * 3600_000
/** A device key as the engine makes them: 32 bytes, base64url. */
const deviceKey = Buffer.alloc(32, 7).toString("base64url")

function account() {
  AccountStore.write({
    uid: "uid-1",
    idToken: "id",
    idTokenExpiresAt: Date.now() + 3_600_000,
    refreshToken: "refresh",
    sessionId: "ses_mac",
    deviceId: "dev_mac",
    apiKey: "key",
    signedInAt: Date.now(),
  })
}

beforeEach(() => {
  fs.rmSync(Paths.remoteIdentity, { force: true })
  fs.rmSync(Paths.remoteCertificate, { force: true })
  resetRenewalBackoff()
  account()
})

interface Options {
  local?: boolean
  direct?: boolean
  version?: string
  expiresIn?: number
  /** The `exp` the engine reports for a certificate (seconds); default what the API said. */
  engineExp?: (certificate: string) => number | undefined
  issue?: () => unknown
  /** Certificates the engine refuses (CERT_INVALID). */
  refuse?: (certificate: string) => boolean
  /** Start parameters the engine refuses with INVALID_ARGS. */
  refuseStart?: (params: any) => boolean
  timing?: Record<string, number>
}

function setup(options: Options = {}) {
  const engines: ScriptedEngine[] = []
  const issued: unknown[] = []
  const logs: string[] = []
  let revoked: string[] = []
  const lifetimes = new Map<string, number>()
  const direct = new DirectService({ addresses: async () => [], enabled: options.direct ?? true })
  const script = (engine: ScriptedEngine) => {
    engine.answer = (method, params) => {
      switch (method) {
        case "start":
          if (options.refuseStart?.(params)) throw new EngineError("INVALID_ARGS", "relays must be https")
          return {
            endpoint_id: endpoint,
            role: "host",
            port: 4242,
            ...(params.secret_key ? {} : { secret_key: deviceKey }),
          }
        case "addr":
          return { endpoint_id: endpoint, relay_url: null, direct_addrs: ["192.168.0.62:4242"] }
        case "cert_proof":
          return { public_key: "pk", role: "host", proof: "pf" }
        case "local_config": {
          if (options.refuse?.(params.certificate))
            throw new EngineError("CERT_INVALID", "refused", "unknown_authority")
          const exp =
            options.engineExp?.(params.certificate) ??
            Math.floor((lifetimes.get(params.certificate) ?? Date.now() + 7 * day) / 1000)
          return { acct: "acct", dev: "dev_mac", sid: "ses_mac", role: "host", exp, closed: 0 }
        }
        case "advertise_start":
          return { instance: "cc-0123456789abcdef", port: 4243, endpoint_id: "l".repeat(64) }
        case "status":
          return {
            started: true,
            endpoint_id: endpoint,
            port: 4242,
            local: {
              configured: true,
              endpoints: [{ endpoint_id: "l".repeat(64), port: 4243, epoch: 1, accepting: true }],
            },
          }
        case "set_revoked":
          return { closed: params.revoked.length }
        default:
          return {}
      }
    }
  }
  const host = new HostEngine(
    { direct, log: (line) => logs.push(line), name: () => "Test Mac", local: () => {}, changed: () => {} },
    {
      binary: "cavchat-p2p",
      version: () => options.version ?? "0.2.0",
      transport: () => {
        const engine = new ScriptedEngine()
        script(engine)
        engines.push(engine)
        return engine
      },
      local: options.local ?? true,
      authorities: [testAuthority],
      timing: { revocations: 40, restart: 30, renewRetry: 40, renewMinInterval: 10, ...options.timing },
      api: {
        async issue(proof) {
          issued.push(proof)
          if (options.issue) return options.issue() as never
          const certificate = `cert-${issued.length}`
          const expires = Date.now() + (options.expiresIn ?? 7 * day)
          lifetimes.set(certificate, expires)
          return { certificate, expires_at: new Date(expires).toISOString(), discovery_key: "dk" }
        },
        revocations: async () => revoked,
      },
    },
  )
  return {
    host,
    direct,
    engines,
    issued,
    logs,
    revoke: (list: string[]) => void (revoked = list),
    commands: (method: string) => engines.flatMap((engine) => engine.sent(method)),
    methods: () => engines.flatMap((engine) => engine.commands.map((command) => command.method)),
  }
}

async function until(check: () => boolean, what: string, timeout = 3_000) {
  const deadline = Date.now() + timeout
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await Bun.sleep(10)
  }
}

const relay = (features: string[], irohRelays: string[] = []) => ({ features: new Set(features), irohRelays })

/** A stored certificate for this session and the scripted endpoint. */
function stored(certificate: string, expiresIn: number) {
  CertificateStore.write({
    v: 1,
    session_id: "ses_mac",
    endpoint_id: endpoint,
    certificate,
    expires_at: Date.now() + expiresIn,
    discovery_key: "dk",
    revoked: [],
  })
}

// --- When the engine runs, and with which relays.

test("the engine runs only for what needs it: the iroh path with a relay that lists it, or local sessions", async () => {
  const env = setup({ local: false })
  env.host.registered(relay(["path-report"]))
  await settle()
  expect(env.engines).toHaveLength(0)
  env.host.registered(relay(["path-report", "iroh"], ["https://relay.test"]))
  await until(() => !!env.host.endpointID, "engine running")
  expect(env.commands("start")[0]!.params).toMatchObject({ role: "host", relays: ["https://relay.test"] })
  expect(env.direct.iroh.available).toBe(true)
  env.direct.setEnabled(false)
  env.host.directChanged()
  await until(() => !env.host.endpointID, "engine stopped when nothing needs it")
  await env.host.stop()
})

test("local sessions alone run the engine without any relay; the iroh path brings the relay's relays back", async () => {
  // Without the iroh path nothing needs a relay: the device is not registered with iroh's relays for nothing.
  const env = setup({ direct: false })
  env.host.registered(relay(["iroh"], ["https://relay.test"]))
  await until(() => !!env.host.endpointID, "engine running")
  expect(env.commands("start")[0]!.params).toMatchObject({ no_relays: true })
  expect(env.commands("start")[0]!.params.relays).toBeUndefined()
  expect(env.direct.iroh.available).toBe(false)
  env.direct.setEnabled(true)
  env.host.directChanged()
  await until(() => env.commands("start").length === 2 && !!env.host.endpointID, "restarted with relays")
  expect(env.commands("start")[1]!.params).toMatchObject({ relays: ["https://relay.test"] })
  expect(env.commands("start")[1]!.params.no_relays).toBeUndefined()
  expect(env.direct.iroh.available).toBe(true)
  // A relay without the iroh feature: back to no relays.
  env.host.registered(relay([]))
  await until(() => env.commands("start").length === 3 && !!env.host.endpointID, "restarted without relays")
  expect(env.commands("start")[2]!.params).toMatchObject({ no_relays: true })
  await env.host.stop()
})

test("the relay's iroh relays reach the engine as at most 8 https URLs", () => {
  const many = Array.from({ length: 12 }, (_, index) => `https://relay${index}.test`)
  expect(irohRelayList(many)).toEqual(many.slice(0, 8))
  expect(
    irohRelayList([
      "http://plain.test",
      "https://user:secret@relay.test",
      "not a url",
      42,
      "https://ok.test",
      "https://ok.test",
      `https://${"x".repeat(600)}.test`,
    ]),
  ).toEqual(["https://ok.test"])
  expect(irohRelayList(["http://local.test:3340"], true)).toEqual(["http://local.test:3340"])
})

test("new iroh relays from the relay restart an idle engine with them", async () => {
  const env = setup()
  env.host.registered(relay(["iroh"], ["https://one.test"]))
  await until(() => !!env.host.endpointID, "engine running")
  env.host.registered(relay(["iroh"], ["https://two.test"]))
  await until(() => env.engines.length === 2 && !!env.host.endpointID, "engine restarted")
  expect(env.commands("start").map((command) => command.params.relays)).toEqual([
    ["https://one.test"],
    ["https://two.test"],
  ])
  await env.host.stop()
})

// --- The device key.

test("the key the engine makes is kept in a file only the user can read and handed back on the next start", async () => {
  const first = setup()
  first.host.registered(relay(["iroh"]))
  await until(() => !!first.host.endpointID, "engine running")
  const kept = JSON.parse(fs.readFileSync(Paths.remoteIdentity, "utf8"))
  expect(kept).toEqual({ v: 1, session_id: "ses_mac", secret_key: deviceKey })
  if (process.platform !== "win32") expect(fs.statSync(Paths.remoteIdentity).mode & 0o777).toBe(0o600)
  expect(first.logs.join("\n")).not.toContain(deviceKey)
  await first.host.stop()
  const second = setup()
  second.host.registered(relay(["iroh"]))
  await until(() => !!second.host.endpointID, "engine running again")
  expect(second.commands("start")[0]!.params.secret_key).toBe(deviceKey)
  await second.host.stop()
})

test("a start the engine refuses never costs the device key: it starts again without relays", async () => {
  DeviceIdentity.write("ses_mac", deviceKey)
  // A release engine refuses what it does not take in relays (http, too many): that says nothing about the key.
  const env = setup({ refuseStart: (params) => !!params.relays })
  env.host.registered(relay(["iroh"], ["https://relay.test"]))
  await until(() => !!env.host.endpointID, "engine running")
  expect(env.commands("start").map((command) => [command.params.relays, command.params.no_relays])).toEqual([
    [["https://relay.test"], undefined],
    [undefined, true],
  ])
  expect(env.commands("start").every((command) => command.params.secret_key === deviceKey)).toBe(true)
  expect(DeviceIdentity.read("ses_mac")).toBe(deviceKey)
  expect(env.logs).toContain("p2p engine refused the iroh relays; it runs without relays")
  // The same list is not tried again.
  env.host.registered(relay(["iroh"], ["https://relay.test"]))
  await settle()
  expect(env.commands("start")).toHaveLength(2)
  await env.host.stop()
})

test("only a malformed stored key is replaced", async () => {
  expect(validSecretKey(deviceKey)).toBe(true)
  expect(validSecretKey(Buffer.alloc(32, 7).toString("base64"))).toBe(true)
  expect(validSecretKey("a2V5LWJ5dGVz")).toBe(false)
  expect(validSecretKey(Buffer.alloc(33).toString("base64url"))).toBe(false)
  fs.writeFileSync(Paths.remoteIdentity, JSON.stringify({ v: 1, session_id: "ses_mac", secret_key: "broken" }))
  const env = setup()
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.endpointID, "engine running")
  expect(env.commands("start")[0]!.params.secret_key).toBeUndefined()
  expect(DeviceIdentity.read("ses_mac")).toBe(deviceKey)
  await env.host.stop()
})

// --- The engine's version.

test("an engine older than 0.2.0 runs the iroh path but never local sessions", async () => {
  const env = setup({ version: "0.1.0" })
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.endpointID, "engine running")
  await Bun.sleep(100)
  expect(env.methods()).not.toContain("cert_proof")
  expect(env.methods()).not.toContain("local_config")
  expect(env.methods()).not.toContain("advertise_start")
  expect(env.host.advertised).toBeUndefined()
  expect(env.logs).toContain("p2p engine 0.1.0 is older than 0.2.0: local sessions stay off")
  await env.host.stop()
  // With local sessions only, an old engine does not even start.
  const alone = setup({ version: "0.1.0", direct: false })
  alone.host.registered(relay([]))
  await settle()
  expect(alone.engines).toHaveLength(0)
  await alone.host.stop()
})

// --- Certificates.

test("online with local sessions on: a certificate, the pinned authorities, advertising and revocations", async () => {
  const env = setup()
  env.host.registered(relay(["path-report"]))
  await until(() => !!env.host.advertised, "advertised")
  expect(env.issued).toEqual([{ public_key: "pk", role: "host", proof: "pf" }])
  expect(env.commands("cert_proof")[0]!.params).toEqual({ session_id: "ses_mac" })
  expect(env.commands("local_config")[0]!.params).toEqual({
    certificate: "cert-1",
    authorities: [testAuthority],
    revoked: [],
    discovery_key: "dk",
  })
  expect(env.commands("advertise_start")[0]!.params).toEqual({ name: "Test Mac", dev: "dev_mac" })
  expect(await env.host.localEndpoints()).toEqual([
    { endpoint_id: "l".repeat(64), port: 4243, epoch: 1, accepting: true },
  ])
  if (process.platform !== "win32") expect(fs.statSync(Paths.remoteCertificate).mode & 0o777).toBe(0o600)
  env.revoke(["ses_phone"])
  await until(() => env.commands("set_revoked").some((command) => command.params.revoked[0] === "ses_phone"), "revoked")
  await until(() => CertificateStore.read("ses_mac", endpoint)?.revoked[0] === "ses_phone", "list kept")
  // Offline: no more fetching, the engine and its sessions go on.
  env.host.offline()
  const fetched = env.commands("set_revoked").length
  await Bun.sleep(120)
  expect(env.commands("set_revoked").length).toBe(fetched)
  expect(env.host.endpointID).toBe(endpoint)
  await env.host.stop()
})

test("a certificate is stored only once the engine took it, with the expiry the engine verified", async () => {
  // The engine reads an earlier `exp` than the API's answer says: that one counts.
  const verified = Math.floor((Date.now() + 5 * day) / 1000)
  const env = setup({ engineExp: () => verified })
  env.host.registered(relay([]))
  await until(() => !!env.host.advertised, "advertised")
  expect(CertificateStore.read("ses_mac", endpoint)?.expires_at).toBe(verified * 1000)
  await env.host.stop()
  // A first certificate the engine refuses is never stored.
  fs.rmSync(Paths.remoteCertificate, { force: true })
  resetRenewalBackoff()
  const refused = setup({ refuse: () => true })
  refused.host.registered(relay([]))
  await until(() => refused.issued.length === 1, "asked")
  await settle()
  expect(fs.existsSync(Paths.remoteCertificate)).toBe(false)
  expect(refused.host.advertised).toBeUndefined()
  await refused.host.stop()
})

test("a certificate with more than 3 days left is kept; one with less is renewed", async () => {
  stored("old", 4 * day)
  const kept = setup()
  kept.host.registered(relay([]))
  await until(() => kept.commands("local_config").length > 0, "configured from the stored certificate")
  await settle()
  expect(kept.issued).toEqual([])
  await kept.host.stop()
  stored("old", 2 * day)
  const renew = setup()
  renew.host.registered(relay([]))
  await until(() => renew.issued.length === 1, "renewed")
  await until(() => CertificateStore.read("ses_mac", endpoint)?.certificate === "cert-1", "stored")
  await renew.host.stop()
})

test("a renewal the engine refuses keeps the previous certificate in force, and its revocations polled", async () => {
  stored("old", 2 * day)
  const env = setup({ refuse: (certificate) => certificate !== "old" })
  env.revoke(["sid_stolen_phone"])
  env.host.registered(relay([]))
  await until(
    () => env.commands("set_revoked").some((command) => command.params.revoked[0] === "sid_stolen_phone"),
    "revocations applied",
  )
  // The previous certificate, the refused one, the previous one again: the engine holds the one being polled for.
  expect(
    env
      .commands("local_config")
      .map((command) => command.params.certificate)
      .slice(0, 3),
  ).toEqual(["old", "cert-1", "old"])
  expect(env.methods()).not.toContain("local_clear")
  expect(CertificateStore.read("ses_mac", endpoint)?.certificate).toBe("old")
  expect(env.host.deviceID).toBe("dev_mac")
  await env.host.stop()
})

test("a renewal the engine refuses close to expiry stops local sessions at once", async () => {
  stored("old", 12 * 3600_000)
  const env = setup({ refuse: (certificate) => certificate !== "old" })
  env.host.registered(relay([]))
  await until(() => env.methods().includes("local_clear"), "local sessions cleared")
  expect(env.host.advertised).toBeUndefined()
  expect(env.host.deviceID).toBeUndefined()
  expect(env.logs).toContain("local sessions: stopped until the engine accepts a new certificate")
  await env.host.stop()
})

test("failed certificate requests back off, at least as long as the API's Retry-After, across hosts", async () => {
  let calls = 0
  const rateLimited = () => {
    calls++
    throw new ApiError(429, "rate_limited", "too many", 3600)
  }
  const limited = setup({ issue: rateLimited })
  limited.host.registered(relay([]))
  await until(() => calls === 1, "asked")
  // Relay reconnections and a new host (remote access off and on) do not ask again within the hour.
  limited.host.registered(relay([]))
  limited.host.registered(relay([]))
  await Bun.sleep(100)
  await limited.host.stop()
  const again = setup({ issue: rateLimited })
  again.host.registered(relay([]))
  await Bun.sleep(150)
  expect(calls).toBe(1)
  await again.host.stop()
})

test("an account service without a certificate authority is reported once and asked less and less often", async () => {
  const asked: number[] = []
  const env = setup({
    issue: () => {
      asked.push(Date.now())
      throw new ApiError(503, "not_configured", "not configured")
    },
    timing: { renewRetry: 40, renewRetryMax: 1_000, renewMinInterval: 10 },
  })
  env.host.registered(relay([]))
  await until(() => asked.length === 4, "asked four times", 5_000)
  const gaps = asked.slice(1).map((at, index) => at - asked[index]!)
  expect(gaps[0]!).toBeGreaterThanOrEqual(35)
  expect(gaps[1]!).toBeGreaterThanOrEqual(75)
  expect(gaps[2]!).toBeGreaterThanOrEqual(155)
  expect(env.logs.filter((line) => line.includes("does not issue certificates"))).toHaveLength(1)
  expect(env.host.advertised).toBeUndefined()
  await env.host.stop()
})

test("local sessions off clear them in the engine; on again configures from the stored certificate", async () => {
  const env = setup()
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.advertised, "advertised")
  env.host.setLocal(false)
  await until(() => env.commands("local_clear").length === 1, "cleared")
  expect(env.host.advertised).toBeUndefined()
  env.host.setLocal(true)
  await until(() => env.commands("local_config").length === 2 && !!env.host.advertised, "configured again")
  expect(env.issued).toHaveLength(1)
  await env.host.stop()
})

test("sign-out clears local sessions in the engine and forgets the device key and certificate", async () => {
  const env = setup()
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.advertised, "advertised")
  await env.host.signedOut()
  expect(env.commands("local_clear")).toHaveLength(1)
  expect(fs.existsSync(Paths.remoteIdentity)).toBe(false)
  expect(fs.existsSync(Paths.remoteCertificate)).toBe(false)
  expect(env.host.endpointID).toBeUndefined()
})

// --- An engine that exits.

test("an engine that keeps exiting starts again later and later, and it is said once", async () => {
  const env = setup({ timing: { restart: 20, restartMax: 200, stableRun: 60_000 } })
  env.host.registered(relay(["iroh"]))
  const starts: number[] = []
  for (let round = 0; round < 4; round++) {
    await until(() => env.engines.length === round + 1 && !!env.host.endpointID, `running ${round + 1}`)
    starts.push(Date.now())
    await env.engines[round]!.close()
  }
  const gaps = starts.slice(1).map((at, index) => at - starts[index]!)
  expect(gaps[1]!).toBeGreaterThan(gaps[0]!)
  expect(gaps[2]!).toBeGreaterThanOrEqual(75)
  expect(env.logs.filter((line) => line.startsWith("p2p engine exited"))).toEqual([
    "p2p engine exited; starting it again in 0 s",
  ])
  await env.host.stop()
})

// --- With the real engine.

const binary = testSidecar()

describe.skipIf(!binary)("the real engine", () => {
  function real(irohRelays: string[], allowHttpRelays = false) {
    const logs: string[] = []
    const direct = new DirectService({ addresses: async () => [] })
    const host = new HostEngine(
      { direct, log: (line) => logs.push(line), name: () => "Mac", local: () => {}, changed: () => {} },
      {
        binary,
        local: false,
        allowHttpRelays,
        api: { issue: async () => Promise.reject(new Error("offline")), revocations: async () => [] },
      },
    )
    host.registered({ features: new Set(["iroh"]), irohRelays })
    return { host, logs }
  }

  test("a relay listing more iroh relays than the engine takes does not cost the device key", async () => {
    const first = real([])
    await until(() => !!first.host.endpointID, "engine running", 10_000)
    const id = first.host.endpointID
    const key = DeviceIdentity.read("ses_mac")
    await first.host.stop()
    expect(key).toBeDefined()
    const nine = Array.from({ length: 9 }, (_, index) => `https://relay${index}.invalid`)
    const second = real(nine)
    await until(() => !!second.host.endpointID, "engine running again", 10_000)
    expect(second.host.endpointID).toBe(id)
    expect(DeviceIdentity.read("ses_mac")).toBe(key)
    await second.host.stop()
  }, 30_000)

  test("relays a release engine refuses (http) leave the device key and run the engine without relays", async () => {
    const first = real([])
    await until(() => !!first.host.endpointID, "engine running", 10_000)
    const id = first.host.endpointID
    await first.host.stop()
    const second = real(["http://relay.invalid:3340"], true)
    await until(() => !!second.host.endpointID, "engine running again", 10_000)
    expect(second.host.endpointID).toBe(id)
    await second.host.stop()
  }, 30_000)
})
