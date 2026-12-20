#!/usr/bin/env bun
// A CavCode host for testing the CavChat apps across devices, without the real account API or any real account:
// the fake account API and relay (test/fake/cloud.ts) bound where the apps can reach it, a fake model runtime with one
// small model, CavCode's own server in this process, and the remote host connected to that relay with direct
// connections on. Everything lives in a throwaway home, removed on exit; nothing touches your CavCode install or its
// state.
//
//   bun cavcode/script/dev-remote-host.ts [--listen <host:port>] [--advertise <addresses>] [--direct-port <port>]
//                                         [--no-direct] [--project <dir>] [--name <name>]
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
//
// Typical runs:
//   Android emulator: --advertise 10.0.2.2 --direct-port 8788       app API base http://10.0.2.2:8787
//   iOS simulator or desktop: --advertise 127.0.0.1                  app API base http://127.0.0.1:8787
//   phone over USB: --advertise 127.0.0.1 --direct-port 8788, then `adb reverse tcp:8787 tcp:8787` and
//                   `adb reverse tcp:8788 tcp:8788`                  app API base http://127.0.0.1:8787
//   phone on the Wi-Fi: --listen 0.0.0.0:8787                        app API base printed as `api`
//
// It prints one JSON line on stdout with what an app needs (API base URLs, ID token, session id, host id, key and
// fingerprint), then logs what the host does (devices, paths, path reports) on stderr. Ctrl-C stops it.
import "../test/lib/home"
import fs from "fs"
import path from "path"
import { home, project as scratchProject } from "../test/lib/home"
import { startFakeCloud } from "../test/fake/cloud"
import { startFakeMesh } from "../test/fake/mesh"
import { defaultRouteAddress, fixedAddresses } from "../src/remote/direct/address"
import { fingerprint, fromBase64url } from "../src/remote/crypto"

function option(name: string) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const listen = option("listen") ?? "127.0.0.1:8787"
const separator = listen.lastIndexOf(":")
const listenHost = listen.slice(0, separator).replace(/^\[|\]$/g, "") || "127.0.0.1"
const listenPort = Number(listen.slice(separator + 1))
if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) throw new Error(`bad --listen: ${listen}`)
const direct = !process.argv.includes("--no-direct")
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

// Only the connection line goes to stdout, so a script can read it; the server's own logs go to stderr.
const stdout = (line: string) => process.stdout.write(`${line}\n`)
console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args)

const mesh = startFakeMesh({ installed: ["tiny-test"] })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const cloud = startFakeCloud({ hostname: listenHost, port: listenPort })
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
})
const running = host.run(controller.signal)

// The base URL an app uses: the listen address, or this computer's LAN address when it listens on every interface.
const wildcard = listenHost === "0.0.0.0" || listenHost === "::"
const publicHost = wildcard ? ((await defaultRouteAddress()) ?? "127.0.0.1") : listenHost
const loopbackListen = wildcard || listenHost === "127.0.0.1" || listenHost === "localhost" || listenHost === "::1"
const hostPart = (host: string) => (host.includes(":") ? `[${host}]` : host)

let printed = ""
const announce = async () => {
  const registered = [...cloud.hosts.values()].at(-1)
  if (!registered || registered.id === printed) return
  printed = registered.id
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

const stop = async () => {
  clearInterval(ticker)
  clearInterval(watcher)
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
