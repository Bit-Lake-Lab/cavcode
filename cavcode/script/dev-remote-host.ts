#!/usr/bin/env bun
// A CavCode host for testing the CavChat apps across devices, without the real account API or any real account:
// the fake account API and relay (test/fake/cloud.ts) bound where the apps can reach it, a fake model runtime with one
// small model, CavCode's own server in this process, and the remote host connected to that relay with direct
// connections on. With --engine, the real p2p engine (cavchat-p2p) too: the `iroh` path and local sessions, with
// certificates the fake API signs with the contract's test authority. Everything lives in a throwaway home, removed on
// exit; nothing touches your CavCode install or its state.
//
//   bun cavcode/script/dev-remote-host.ts [--listen <host:port>] [--advertise <addresses>] [--direct-port <port>]
//                                         [--no-direct] [--project <dir>] [--name <name>]
//                                         [--engine [<path>]] [--engine-port <port>] [--iroh-relays <urls>|default]
//                                         [--no-local]
//
// --listen       where the fake API and relay listen (default 127.0.0.1:8787; 0.0.0.0:8787 for phones on the Wi-Fi)
// --advertise    comma-separated IP addresses the LAN offers list instead of this computer's own: private,
//                100.64/10, 169.254/16, ULA or loopback; never host names. An address of this computer is listened
//                on itself; any other is listened on 127.0.0.1, which is where 10.0.2.2 (the Android emulator's alias
//                of this computer's loopback) and `adb reverse` arrive. 127.0.0.1 suits the iOS simulator, a desktop
//                app on this computer, or a phone over `adb reverse`
// --direct-port  a fixed port for the LAN listener instead of a random one, so it can be forwarded with
//                `adb reverse tcp:<port> tcp:<port>` or reached through 10.0.2.2
// --no-direct    keep every device on the relay (direct connections off)
// --project      the project the apps see (default: a new git repository in the throwaway home)
// --engine       run the p2p engine: the given cavchat-p2p, else CAVCODE_P2P_BIN, else the build p2p.json pins under
//                CAVCODE_P2P_DIST (default /Volumes/Data/cavcode-dist/p2p). The relay then lists `iroh`, and the apps
//                must trust the test authority printed as `authority` (never the production one)
// --engine-port  a fixed UDP port for the engine's path endpoint (IPv4 and IPv6) instead of a random one; local
//                sessions use the engine's own local endpoints (0.2.0: a new key and port every hour, printed as
//                `local_endpoints` and logged on stderr as `[host] local endpoint …` when they change)
// --iroh-relays  comma-separated iroh relay URLs the relay hands the host, or `default` for iroh's own; without it the
//                engine runs with no relay at all (direct addresses only, enough on one network or with an emulator).
//                `http://` URLs (a local test relay) work only with a debug build of the engine
// --no-local     no local sessions (they are on by default with --engine)
//
// Needs git on PATH for the scratch project (or --project). A run stopped without Ctrl-C (Stop-Process or taskkill on
// Windows) leaves its throwaway home in the temporary folder; the next run removes it.
//
// Typical runs:
//   Android emulator: --advertise 10.0.2.2 --direct-port 8788       app API base http://10.0.2.2:8787
//   iOS simulator or desktop: --advertise 127.0.0.1                  app API base http://127.0.0.1:8787
//   phone over USB: --advertise 127.0.0.1 --direct-port 8788, then `adb reverse tcp:8787 tcp:8787` and
//                   `adb reverse tcp:8788 tcp:8788`                  app API base http://127.0.0.1:8787
//   phone on the Wi-Fi: --listen 0.0.0.0:8787                        app API base printed as `api`
//
// It prints one JSON line on stdout with what an app needs (API base URLs, ID token, session id, host id, key and
// fingerprint; with --engine also the engine's version, endpoint id, UDP port, local endpoints and the test authority),
// then logs what the host
// does (devices, paths, path reports) on stderr. Ctrl-C stops it.
import "../test/lib/home"
import fs from "fs"
import path from "path"
import os from "os"
import { hasGit, home, project as scratchProject } from "../test/lib/home"
import { testAuthority } from "../test/fake/authority"
import { startFakeCloud } from "../test/fake/cloud"
import { testSidecar } from "../test/fake/p2p-client"
import { startFakeMesh } from "../test/fake/mesh"
import { defaultRouteAddress, fixedAddresses } from "../src/remote/direct/address"
import { fingerprint, fromBase64url } from "../src/remote/crypto"

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

/** A flag with an optional value: the next argument unless it is another flag. */
function optional(name: string) {
  const index = process.argv.indexOf(`--${name}`)
  if (index < 0) return undefined
  const next = process.argv[index + 1]
  return next && !next.startsWith("--") ? next : ""
}

// A dev host stopped without its cleanup (Windows' Stop-Process and taskkill send no signal) leaves its throwaway home;
// each run marks its own and removes those of runs that are gone. Homes of running tests carry no mark and stay.
const marker = "dev-remote-host.pid"
for (const name of fs.readdirSync(os.tmpdir()).filter((entry) => entry.startsWith("cavcode-test-"))) {
  const folder = path.join(os.tmpdir(), name)
  let pid: number | undefined
  try {
    pid = Number(fs.readFileSync(path.join(folder, marker), "utf8").trim()) || undefined
  } catch {
    continue
  }
  if (!pid || folder === home) continue
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") fs.rmSync(folder, { recursive: true, force: true })
  }
}
fs.writeFileSync(path.join(home, marker), String(process.pid))

const listen = option("listen") ?? "127.0.0.1:8787"
const separator = listen.lastIndexOf(":")
const listenHost = listen.slice(0, separator).replace(/^\[|\]$/g, "") || "127.0.0.1"
const listenPort = Number(listen.slice(separator + 1))
if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) throw new Error(`bad --listen: ${listen}`)
const direct = !process.argv.includes("--no-direct")
if (!option("project") && !hasGit) {
  console.error("git is not on PATH: install it (the scratch project is a git repository) or pass --project <dir>")
  fs.rmSync(home, { recursive: true, force: true })
  process.exit(2)
}
const project = fs.realpathSync(path.resolve(option("project") ?? scratchProject))
const name = option("name") ?? "CavCode dev host"
// The direct options go to this host only: a production host reads no address or port overrides.
const advertise = option("advertise")
const addresses = advertise ? fixedAddresses(advertise) : undefined
if (advertise && addresses) {
  if (!addresses.length) throw new Error(`--advertise: no usable IP address in ${advertise}`)
  const listed = advertise
    .split(",")
    .map((host) => host.trim())
    .filter(Boolean)
  if (addresses.length < listed.length)
    console.error(`--advertise: offers list only ${addresses.map((address) => address.host).join(", ")}`)
  for (const address of addresses) console.error(`--advertise: ${address.host} is listened on ${address.bind}`)
}
const directPort = option("direct-port") ? Number(option("direct-port")) : undefined
if (directPort !== undefined && !(Number.isInteger(directPort) && directPort > 0 && directPort < 65536))
  throw new Error(`bad --direct-port: ${option("direct-port")}`)
const engineFlag = optional("engine")
const engine = engineFlag === undefined ? undefined : engineFlag ? path.resolve(engineFlag) : testSidecar()
if (engineFlag !== undefined && (!engine || !fs.existsSync(engine)))
  throw new Error("--engine: no cavchat-p2p; give its path, set CAVCODE_P2P_BIN or CAVCODE_P2P_DIST")
const enginePort = option("engine-port") ? Number(option("engine-port")) : undefined
if (enginePort !== undefined && !(Number.isInteger(enginePort) && enginePort > 0 && enginePort < 65536))
  throw new Error(`bad --engine-port: ${option("engine-port")}`)
const irohRelays = option("iroh-relays")
const relayList =
  irohRelays && irohRelays !== "default"
    ? irohRelays
        .split(",")
        .map((url) => url.trim())
        .filter(Boolean)
    : []
const local = !!engine && !process.argv.includes("--no-local")

// Only the connection line goes to stdout, so a script can read it; the server's own logs go to stderr.
const stdout = (line: string) => process.stdout.write(`${line}\n`)
console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args)

const mesh = startFakeMesh({ installed: ["tiny-test"] })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const cloud = startFakeCloud({
  hostname: listenHost,
  port: listenPort,
  features: engine ? ["path-report", "iroh"] : ["path-report"],
  irohRelays: relayList,
})
const port = new URL(cloud.url).port
// The host reaches the fake API over loopback whatever address it listens on.
const loopback = `http://${listenHost.includes(":") ? "[::1]" : "127.0.0.1"}:${port}`
process.env.CAVCODE_API_URL = loopback
process.env.CAVCODE_IDENTITY_URL = loopback
process.env.CAVCODE_SECURETOKEN_URL = loopback

const { AccountStore } = await import("../src/account/store")
const { MeshClient } = await import("../src/mesh/client")
const { RemoteHost } = await import("../src/remote/host")
const { boot } = await import("../test/lib/server")

const credentials = cloud.session({ deviceId: "dev_host" })
AccountStore.write({
  uid: "uid-1",
  email: "ana@example.com",
  idToken: credentials.idToken,
  idTokenExpiresAt: Date.now() + 3_600_000,
  refreshToken: credentials.refreshToken,
  sessionId: credentials.sessionId,
  deviceId: "dev_host",
  apiKey: "test-key",
  signedInAt: Date.now(),
})

await MeshClient.sync().catch(() => undefined)
const server = await boot()
// The remote host reaches CavCode's server over loopback with its password, as in the background service.
const password = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url")
const service = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  fetch(request) {
    if (request.headers.get("authorization") !== `Basic ${btoa(`opencode:${password}`)}`)
      return new Response("unauthorized", { status: 401 })
    return server.handler(request)
  },
})
// A request bound to the project makes the server list it, as `cavcode remote on` does in a project folder.
await server.call("GET", `/api/location?location%5Bdirectory%5D=${encodeURIComponent(project)}`)

const controller = new AbortController()
const host = new RemoteHost({
  port: service.port!,
  password,
  name,
  log: (line) => console.error(`[host] ${line}`),
  direct: {
    enabled: direct,
    ...(addresses ? { addresses: async () => addresses } : {}),
    ...(directPort ? { port: directPort } : {}),
  },
  // Without --engine none runs, whatever is next to bun. The test authority stands in for the pinned production one.
  p2p: {
    binary: engine ?? null,
    local,
    noRelays: !!engine && !irohRelays,
    // A local test relay is http://; only a debug build of the engine takes one.
    allowHttpRelays: true,
    ...(enginePort ? { port: enginePort } : {}),
    authorities: [testAuthority],
  },
})
const running = host.run(controller.signal)

// The base URL an app uses: the listen address, or this computer's LAN address when it listens on every interface.
const wildcard = listenHost === "0.0.0.0" || listenHost === "::"
const publicHost = wildcard ? ((await defaultRouteAddress()) ?? "127.0.0.1") : listenHost
const loopbackListen = wildcard || listenHost === "127.0.0.1" || listenHost === "localhost" || listenHost === "::1"
const hostPart = (host: string) => (host.includes(":") ? `[${host}]` : host)

let printed = ""
let firstSeen = 0
const announce = async () => {
  const registered = [...cloud.hosts.values()].at(-1)
  if (!registered || registered.id === printed) return
  firstSeen ||= Date.now()
  // With the engine, wait for its endpoint id and, for local sessions, its first local endpoint (10 s at most), so
  // the line has everything.
  if (engine && !host.p2p.endpointID) return
  if (engine && local && !host.p2p.advertised && Date.now() - firstSeen < 10_000) return
  printed = registered.id
  const localEndpoints = engine ? await host.p2p.localEndpoints() : []
  stdout(
    JSON.stringify({
      api: `http://${hostPart(publicHost)}:${port}`,
      // The Android emulator reaches this computer's loopback (and every interface) as 10.0.2.2.
      android_emulator_api: loopbackListen ? `http://10.0.2.2:${port}` : null,
      id_token: credentials.idToken,
      refresh_token: credentials.refreshToken,
      session_id: credentials.sessionId,
      host_id: registered.id,
      host_name: registered.name,
      host_public_key: registered.public_key,
      host_fingerprint: await fingerprint(fromBase64url(registered.public_key)),
      project,
      direct,
      advertise: addresses?.map((address) => address.host) ?? null,
      direct_port: directPort ?? null,
      engine: engine
        ? {
            version: host.p2p.engineVersion ?? null,
            endpoint_id: host.p2p.endpointID,
            port: host.p2p.pathPort,
            // What apps dial for a local session (current first); found by DNS-SD on a real network.
            local_endpoints: localEndpoints,
            iroh_relays: irohRelays === "default" ? "default" : relayList,
            local,
            authority: testAuthority,
          }
        : null,
      home,
    }),
  )
}
const ticker = setInterval(() => void announce(), 250)

let reports = 0
const watcher = setInterval(() => {
  for (const report of cloud.pathReports.slice(reports))
    console.error(`[relay] path report ${report.channel}: ${report.path}`)
  reports = cloud.pathReports.length
}, 250)

// The engine opens a new local endpoint every epoch: say so, for apps that cannot browse (emulators). Its counters of
// connection attempts show what reached it (accepted, retried, refused, ignored).
let currentLocal = ""
let currentIncoming = ""
const rotations = setInterval(() => {
  if (!engine) return
  void host.p2p.engineStatus().then((status) => {
    const current = local ? status?.local?.endpoints?.[0] : undefined
    const key = current ? `${current.endpoint_id}:${current.port}` : ""
    if (key !== currentLocal) {
      currentLocal = key
      if (current) console.error(`[host] local endpoint ${JSON.stringify(current)}`)
    }
    const incoming = status?.incoming ? JSON.stringify(status.incoming) : ""
    if (incoming && incoming !== currentIncoming) {
      currentIncoming = incoming
      console.error(`[host] engine connection attempts ${incoming}`)
    }
  })
}, 5_000)

const stop = async () => {
  clearInterval(ticker)
  clearInterval(watcher)
  clearInterval(rotations)
  controller.abort()
  await running.catch(() => undefined)
  service.stop(true)
  await server.close().catch(() => undefined)
  cloud.stop()
  mesh.stop()
  fs.rmSync(home, { recursive: true, force: true })
  process.exit(0)
}
process.on("SIGINT", () => void stop())
process.on("SIGTERM", () => void stop())
