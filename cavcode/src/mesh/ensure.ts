// Finds the running model runtime or starts it. One runtime per user serves every CavCode process; it stops by itself
// after 15 minutes without requests, and the next request starts it again.
import { spawn } from "child_process"
import { randomBytes } from "crypto"
import fs from "fs"
import path from "path"
import { Paths } from "../paths"
import { readJson } from "../util/json-file"
import { MeshConfig } from "./config"
import { type Endpoint, MeshError } from "./types"

const env = (name: string) => process.env[name]?.trim() || undefined

export function binary() {
  const configured = env("CAVCODE_MESH_BIN")
  if (configured) return configured
  return path.join(path.dirname(process.execPath), process.platform === "win32" ? "cavs-mesh.exe" : "cavs-mesh")
}

function override(): Endpoint | undefined {
  const url = env("CAVCODE_MESH_URL")
  if (!url) return undefined
  return { url: url.replace(/\/+$/, ""), token: env("CAVCODE_MESH_TOKEN") ?? "" }
}

export async function healthy(endpoint: Endpoint, timeout = 2_000) {
  try {
    const response = await fetch(`${endpoint.url}/health`, { signal: AbortSignal.timeout(timeout) })
    return response.ok
  } catch {
    return false
  }
}

function readState(): Endpoint | undefined {
  const state = readJson<{ pid?: number; url?: string; token?: string; version?: string }>(Paths.meshState)
  if (!state?.url || typeof state.token !== "string") return undefined
  return { url: state.url.replace(/\/+$/, ""), token: state.token, version: state.version, pid: state.pid }
}

/** The runtime if it is running now; never starts it. */
export async function current(): Promise<Endpoint | undefined> {
  const fixed = override()
  if (fixed) return fixed
  const state = readState()
  if (state && (await healthy(state))) return state
  return undefined
}

let starting: Promise<Endpoint> | undefined

/** The running runtime, started when needed. */
export function ensure(): Promise<Endpoint> {
  const fixed = override()
  if (fixed) return Promise.resolve(fixed)
  starting ??= start().finally(() => {
    starting = undefined
  })
  return starting
}

async function start(): Promise<Endpoint> {
  const live = readState()
  if (live && (await healthy(live))) {
    if (!outdated(live) || !(await idle(live))) return live
    await stop(live)
  }
  const bin = binary()
  if (!fs.existsSync(bin))
    throw new MeshError(
      "runtime_missing",
      `The model runtime is missing (${bin}). Reinstall CavCode: ${process.platform === "win32" ? "irm https://cavchat.bitlakelab.com/code/install.ps1 | iex" : "curl -fsSL https://cavchat.bitlakelab.com/code/install | bash"}`,
    )
  fs.mkdirSync(Paths.mesh, { recursive: true })
  fs.mkdirSync(path.dirname(Paths.meshLog), { recursive: true })
  const log = fs.openSync(Paths.meshLog, "a")
  const before = fs.existsSync(Paths.meshState) ? fs.statSync(Paths.meshState).mtimeMs : 0
  const child = spawn(
    bin,
    [
      "serve",
      "--source",
      env("CAVCODE_HUB_URL") ?? MeshConfig.hub,
      "--data-dir",
      Paths.mesh,
      "--listen",
      "127.0.0.1:0",
      "--api-token",
      randomBytes(32).toString("base64url"),
      "--require",
      `signed-by ${MeshConfig.signingKey}`,
      "--state-file",
      Paths.meshState,
      "--idle-exit",
      env("CAVCODE_MESH_IDLE_EXIT") ?? "900",
    ],
    { detached: true, stdio: ["ignore", log, log], windowsHide: true },
  )
  child.unref()
  fs.closeSync(log)
  let exited: number | null | undefined
  child.once("exit", (code) => {
    exited = code
  })
  child.once("error", () => {
    exited = -1
  })
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    await Bun.sleep(100)
    const state = readState()
    const fresh = fs.existsSync(Paths.meshState) && fs.statSync(Paths.meshState).mtimeMs !== before
    if (state && (fresh || exited === 0) && (await healthy(state))) return state
    // A second runtime finds the live one, prints its address and exits 0; anything else is a failure.
    if (exited !== undefined && exited !== 0)
      throw new MeshError("runtime_failed", `The model runtime did not start. See ${Paths.meshLog}`)
  }
  throw new MeshError("runtime_timeout", `The model runtime did not start within a minute. See ${Paths.meshLog}`)
}

function outdated(endpoint: Endpoint) {
  return MeshConfig.version !== "0.0.0" && endpoint.version !== undefined && endpoint.version !== MeshConfig.version
}

async function idle(endpoint: Endpoint) {
  try {
    const response = await fetch(`${endpoint.url}/v1/status`, {
      headers: { authorization: `Bearer ${endpoint.token}` },
      signal: AbortSignal.timeout(2_000),
    })
    const status = (await response.json()) as { pulls?: unknown[] }
    return !status.pulls?.length
  } catch {
    return false
  }
}

/** Stops the runtime, for an upgrade that replaces its binary. */
export async function stop(endpoint = readState()) {
  if (!endpoint?.pid) return
  try {
    process.kill(endpoint.pid)
  } catch {
    return
  }
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline && (await healthy(endpoint, 500))) await Bun.sleep(100)
}

export * as Mesh from "./ensure"
