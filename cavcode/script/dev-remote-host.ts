#!/usr/bin/env bun
// A CavCode host for testing the CavChat apps across devices, without the real account API or any real account:
// the fake account API and relay (test/fake/cloud.ts) bound where the apps can reach it, a fake model runtime with one
// small model, CavCode's own server in this process, and the remote host connected to that relay with direct
// connections on. Everything lives in a throwaway home; nothing touches your CavCode install or its state.
//
//   bun cavcode/script/dev-remote-host.ts [--listen 127.0.0.1:8787] [--advertise <hosts>] [--direct-port <port>]
//                                         [--no-direct] [--project <dir>] [--name <name>]
//
// --listen       where the fake API and relay listen (default 127.0.0.1:8787; 0.0.0.0:8787 for phones on the Wi-Fi)
// --advertise    the hosts the LAN offers list instead of this computer's private addresses (CAVCODE_DIRECT_ADDRESSES),
//                e.g. 127.0.0.1 for an Android emulator or a phone over `adb reverse`
// --direct-port  a fixed port for the LAN listener instead of an ephemeral one (CAVCODE_DIRECT_PORT), so it can be
//                forwarded with `adb reverse tcp:<port> tcp:<port>`
// --no-direct    keep every device on the relay (direct connections off)
// --project      the project the apps see (default: a new git repository in the throwaway home)
//
// It prints one JSON line with what an app needs (API base URL, ID token, session id, host id and key), then logs
// what the host does (devices, paths) on stderr. Ctrl-C stops it.
import "../test/lib/home"
import fs from "fs"
import path from "path"
import { home, project as scratchProject } from "../test/lib/home"
import { startFakeCloud } from "../test/fake/cloud"
import { startFakeMesh } from "../test/fake/mesh"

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
if (option("advertise")) process.env.CAVCODE_DIRECT_ADDRESSES = option("advertise")
if (option("direct-port")) process.env.CAVCODE_DIRECT_PORT = option("direct-port")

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
  direct: { enabled: direct },
})
const running = host.run(controller.signal)

let printed = ""
const announce = () => {
  const registered = [...cloud.hosts.values()].at(-1)
  if (!registered || registered.id === printed) return
  printed = registered.id
  stdout(
    JSON.stringify({
      api: `http://${listenHost.includes(":") ? `[${listenHost}]` : listenHost}:${port}`,
      id_token: credentials.idToken,
      refresh_token: credentials.refreshToken,
      session_id: credentials.sessionId,
      host_id: registered.id,
      host_name: registered.name,
      host_public_key: registered.public_key,
      project,
      direct,
      advertise: process.env.CAVCODE_DIRECT_ADDRESSES ?? null,
      direct_port: process.env.CAVCODE_DIRECT_PORT ? Number(process.env.CAVCODE_DIRECT_PORT) : null,
      home,
    }),
  )
}
const ticker = setInterval(announce, 250)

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
