// The p2p engine's lifecycle on the host (cavchat-cloud docs/DIRECT.md §4.1, §5.1–5.3) against a scripted engine and
// a scripted account API: when it runs, the device key, the relays, the certificate and its renewal, revocations,
// advertising, local sessions turned off and on, sign-out, and an engine that exits.
import "./lib/home"
import fs from "fs"
import { beforeEach, expect, test } from "bun:test"
import { testAuthority } from "./fake/authority"
import { ScriptedEngine } from "./lib/engine"
import { settle } from "./lib/direct"

const { AccountStore } = await import("../src/account/store")
const { Paths } = await import("../src/paths")
const { DirectService } = await import("../src/remote/direct/service")
const { HostEngine } = await import("../src/remote/p2p/host")
const { CertificateStore } = await import("../src/remote/p2p/certificate")
const { EngineError } = await import("../src/remote/p2p/engine")

const endpoint = "e".repeat(64)
const day = 24 * 3600_000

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
  account()
})

function setup(
  options: { local?: boolean; expiresIn?: number; issue?: () => unknown; refuseStoredKey?: boolean } = {},
) {
  const engines: ScriptedEngine[] = []
  const issued: unknown[] = []
  const logs: string[] = []
  let revoked: string[] = []
  const direct = new DirectService({ addresses: async () => [] })
  const script = (engine: ScriptedEngine) => {
    engine.answer = (method, params) => {
      switch (method) {
        case "start":
          if (params.secret_key && options.refuseStoredKey) throw new EngineError("INVALID_ARGS", "bad key")
          return {
            endpoint_id: endpoint,
            role: "host",
            port: 4242,
            ...(params.secret_key ? {} : { secret_key: "a2V5LWJ5dGVz" }),
          }
        case "addr":
          return { endpoint_id: endpoint, relay_url: null, direct_addrs: ["192.168.0.62:4242"] }
        case "cert_proof":
          return { public_key: "pk", role: "host", proof: "pf" }
        case "local_config":
          return { acct: "acct", dev: "dev_mac", sid: "ses_mac", role: "host", exp: 0, closed: 0 }
        case "advertise_start":
          return { instance: "cc-0123456789abcdef", port: 4242 }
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
      transport: () => {
        const engine = new ScriptedEngine()
        script(engine)
        engines.push(engine)
        return engine
      },
      local: options.local ?? true,
      authorities: [testAuthority],
      timing: { revocations: 40, restart: 30 },
      api: {
        async issue(proof) {
          issued.push(proof)
          if (options.issue) return options.issue() as never
          return {
            certificate: `cert-${issued.length}`,
            expires_at: new Date(Date.now() + (options.expiresIn ?? 7 * day)).toISOString(),
            discovery_key: "dk",
          }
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

test("the key the engine makes is kept in a file only the user can read and handed back on the next start", async () => {
  const first = setup()
  first.host.registered(relay(["iroh"]))
  await until(() => !!first.host.endpointID, "engine running")
  const stored = JSON.parse(fs.readFileSync(Paths.remoteIdentity, "utf8"))
  expect(stored).toEqual({ v: 1, session_id: "ses_mac", secret_key: "a2V5LWJ5dGVz" })
  if (process.platform !== "win32") expect(fs.statSync(Paths.remoteIdentity).mode & 0o777).toBe(0o600)
  expect(first.logs.join("\n")).not.toContain("a2V5LWJ5dGVz")
  await first.host.stop()
  const second = setup()
  second.host.registered(relay(["iroh"]))
  await until(() => !!second.host.endpointID, "engine running again")
  expect(second.commands("start")[0]!.params.secret_key).toBe("a2V5LWJ5dGVz")
  await second.host.stop()
})

test("a stored key the engine refuses is replaced by a new one", async () => {
  fs.writeFileSync(Paths.remoteIdentity, JSON.stringify({ v: 1, session_id: "ses_mac", secret_key: "broken" }))
  const env = setup({ refuseStoredKey: true })
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.endpointID, "engine running")
  expect(JSON.parse(fs.readFileSync(Paths.remoteIdentity, "utf8")).secret_key).toBe("a2V5LWJ5dGVz")
  await env.host.stop()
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

test("a certificate with more than 3 days left is kept; one with less is renewed", async () => {
  const keep = setup({ expiresIn: 4 * day })
  keep.host.registered(relay([]))
  await until(() => !!keep.host.advertised, "advertised")
  await keep.host.stop()
  const kept = setup()
  kept.host.registered(relay([]))
  await until(() => kept.commands("local_config").length > 0, "configured from the stored certificate")
  await settle()
  expect(kept.issued).toEqual([])
  await kept.host.stop()
  CertificateStore.write({ ...CertificateStore.read("ses_mac", endpoint)!, expires_at: Date.now() + 2 * day })
  const renew = setup()
  renew.host.registered(relay([]))
  await until(() => renew.issued.length === 1, "renewed")
  await renew.host.stop()
})

test("an account service without a certificate authority is reported once", async () => {
  const env = setup({
    issue: () => {
      throw Object.assign(new Error("not configured"), { status: 503 })
    },
  })
  env.host.registered(relay([]))
  await until(() => env.issued.length === 1, "asked")
  env.host.registered(relay([]))
  await until(() => env.issued.length === 2, "asked again")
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

test("an engine that exits on its own starts again", async () => {
  const env = setup()
  env.host.registered(relay(["iroh"]))
  await until(() => !!env.host.endpointID, "engine running")
  await env.engines[0]!.close()
  await until(() => env.engines.length === 2 && !!env.host.endpointID, "engine running again")
  expect(env.logs).toContain("p2p engine exited")
  await env.host.stop()
})
