// Finds the running model runtime or starts it. One runtime per user and computer serves every CavCode process and the
// CavChat app alike (cavchat-cloud docs/MODELS.md §1, §3): it owns the shared model folder, stops by itself after 15
// minutes without requests or open streams, and the next request starts it again. Both apps start it with the same
// flags, so whichever starts it, it is the same server. It reads the model catalog from our backend (SOURCES.md §9)
// unless the runtime folder's config.json names another.
import { spawn } from "child_process"
import { randomBytes } from "crypto"
import fs from "fs"
import path from "path"
import { Paths } from "../paths"
import { readJson } from "../util/json-file"
import { MeshConfig } from "./config"
import { type Endpoint, MeshError, type Status } from "./types"

const env = (name: string) => process.env[name]?.trim() || undefined

/** Knobs the tests change. */
export const Tuning = {
  /** The API level of the runtime CavCode starts: the pinned one's (the tests set their fake's). */
  api: MeshConfig.api,
  /** The features of the runtime CavCode starts: the pinned one's (the tests set their fake's). */
  features: MeshConfig.features,
  /** The version of the runtime CavCode starts: the pinned one's (the tests set their fake's). */
  version: MeshConfig.version as string,
  /** How long CavCode keeps using an older runtime that was busy before it checks again whether it can replace it. */
  upgradeRetryMs: 30_000,
}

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

function readStateFile(file: string): Endpoint | undefined {
  const state = readJson<{
    pid?: number
    url?: string
    token?: string
    version?: string
    api?: number
    features?: unknown
    importer?: number
  }>(file)
  if (!state?.url || typeof state.token !== "string") return undefined
  return {
    url: state.url.replace(/\/+$/, ""),
    token: state.token,
    version: state.version,
    pid: state.pid,
    api: typeof state.api === "number" ? state.api : 0,
    features: Array.isArray(state.features) ? state.features.filter((item) => typeof item === "string") : [],
    ...(typeof state.importer === "number" ? { importer: state.importer } : {}),
  }
}

/** True when the runtime has every feature in `features` (SOURCES.md §6: apps go by features, not versions). */
export function has(endpoint: Pick<Endpoint, "features">, ...features: readonly string[]) {
  return features.every((feature) => endpoint.features?.includes(feature))
}

const readState = () => readStateFile(Paths.runtimeState)

function config(key: "source" | "catalog") {
  const value = readJson<Record<string, unknown>>(Paths.runtimeConfig)?.[key]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/** The model hub the runtime starts with: `CAVCODE_HUB_URL`, else the runtime folder's config.json, else ours. */
export function source() {
  return env("CAVCODE_HUB_URL") ?? config("source") ?? MeshConfig.hub
}

/**
 * The catalog the runtime starts with: the runtime folder's config.json `catalog` (a URL, a path, or `hub` for the
 * catalog file of the hub), as CavChat reads it. Undefined without one: the runtime reads our backend's catalog.
 */
export function catalog() {
  return config("catalog")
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

/** True when the runtime folder holds a store already. A config.json alone (written by a setup script) is not one. */
export function hasStore(folder = Paths.runtime) {
  return fs.existsSync(path.join(folder, "models")) || fs.existsSync(path.join(folder, "installed.json"))
}

/**
 * CavCode 0.1.0 kept its models in its own folder. On a run where the shared folder holds no store yet, the old
 * folder's contents move into it (MODELS.md §5): one rename each, on the same volume, keeping what the shared folder
 * already has (its config.json). Nothing is deleted: when a move fails (another volume, permissions) the entries already
 * moved go back and CavCode starts with an empty store, the old folder staying where it is. Only for the default
 * location: a folder chosen with a variable is used as it is.
 */
export async function migrate() {
  if (!Paths.runtimeIsDefault) return
  const target = Paths.runtime
  const legacy = Paths.legacyMesh
  if (!fs.existsSync(legacy) || hasStore(target)) return
  // CavCode 0.1.0's runtime may still run on the old folder; only CavCode used it. Stop it so no file moves under it.
  const old = readStateFile(path.join(legacy, "serve.json"))
  if (old && (await healthy(old))) await stop(old)
  const moved: string[] = []
  try {
    fs.mkdirSync(target, { recursive: true })
    for (const name of fs.readdirSync(legacy)) {
      if (fs.existsSync(path.join(target, name))) continue
      fs.renameSync(path.join(legacy, name), path.join(target, name))
      moved.push(name)
    }
  } catch {
    for (const name of moved.reverse()) {
      try {
        fs.renameSync(path.join(target, name), path.join(legacy, name))
      } catch {}
    }
    return
  }
  // The old folder is empty now unless the shared one already had an entry of the same name.
  try {
    if (!fs.readdirSync(legacy).length) fs.rmdirSync(legacy)
  } catch {}
}

async function start(): Promise<Endpoint> {
  await migrate()
  const live = readState()
  if (live && (await healthy(live))) {
    if (!(await replaceable(live))) return live
    await stop(live)
  }
  const bin = binary()
  if (!fs.existsSync(bin))
    throw new MeshError(
      "runtime_missing",
      `The model runtime is missing (${bin}). Reinstall CavCode: ${process.platform === "win32" ? "irm https://cavchat.bitlakelab.com/code/install.ps1 | iex" : "curl -fsSL https://cavchat.bitlakelab.com/code/install | bash"}`,
    )
  fs.mkdirSync(Paths.runtime, { recursive: true })
  const log = fs.openSync(Paths.runtimeLog, "a")
  const before = fs.existsSync(Paths.runtimeState) ? fs.statSync(Paths.runtimeState).mtimeMs : 0
  // The flags of MODELS.md §3, the same CavChat passes.
  const child = spawn(
    bin,
    [
      "serve",
      "--source",
      source(),
      "--data-dir",
      Paths.runtime,
      "--state-file",
      Paths.runtimeState,
      "--listen",
      "127.0.0.1:0",
      "--api-token",
      // Hex: a base64url token can begin with "-", which the runtime's argument parser takes for a flag.
      randomBytes(32).toString("hex"),
      "--require",
      `signed-by ${MeshConfig.signingKey}`,
      "--catalog-key",
      MeshConfig.catalogKey,
      "--idle-exit",
      env("CAVCODE_MESH_IDLE_EXIT") ?? "900",
      // Only when config.json names one, as CavChat does: without it the runtime reads our backend's catalog.
      ...(catalog() ? ["--catalog", catalog()!] : []),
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
    const fresh = fs.existsSync(Paths.runtimeState) && fs.statSync(Paths.runtimeState).mtimeMs !== before
    if (state && (fresh || exited === 0) && (await healthy(state))) {
      // The pinned runtime is older than mesh.json says: replacing older runtimes would only restart them.
      if (state.pid === child.pid && older(state)) belowPinned = true
      return state
    }
    // A second runtime finds the live one, prints its address and exits 0; anything else is a failure.
    if (exited !== undefined && exited !== 0)
      throw new MeshError("runtime_failed", `The model runtime did not start. See ${Paths.runtimeLog}`)
  }
  throw new MeshError("runtime_timeout", `The model runtime did not start within a minute. See ${Paths.runtimeLog}`)
}

let retryUpgradeAt = 0
let belowPinned = false

/** A semver version's parts, or undefined when it does not parse (`v` prefix and build metadata allowed). */
export function semver(version: string | undefined) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version?.trim() ?? "")
  if (!match) return undefined
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4]?.split(".") ?? [] }
}

/** Below `than` by semver precedence. False when either version does not parse: such a runtime is never replaced. */
export function olderVersion(version: string | undefined, than: string | undefined) {
  const a = semver(version)
  const b = semver(than)
  if (!a || !b) return false
  for (let index = 0; index < 3; index++) if (a.core[index] !== b.core[index]) return a.core[index]! < b.core[index]!
  // A pre-release comes before its release; two pre-releases compare identifier by identifier.
  if (!a.pre.length || !b.pre.length) return a.pre.length > 0 && b.pre.length === 0
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index++) {
    const [x, y] = [a.pre[index]!, b.pre[index]!]
    if (x === y) continue
    const [nx, ny] = [/^\d+$/.test(x), /^\d+$/.test(y)]
    if (nx && ny) return Number(x) < Number(y)
    if (nx !== ny) return nx
    return x < y
  }
  return a.pre.length < b.pre.length
}

/**
 * Older than the pinned runtime (MODELS.md §3): below its API level; at it without one of its features; or at it with
 * every feature but an older version. Never a higher level, nor a version that does not parse.
 */
export function older(live: Pick<Endpoint, "api" | "features" | "version">) {
  const api = live.api ?? 0
  if (api !== Tuning.api) return api < Tuning.api
  return !has(live, ...Tuning.features) || olderVersion(live.version, Tuning.version)
}

/**
 * The rule of MODELS.md §3, with SOURCES.md §6's features and the version: a runtime with a higher API level, or with
 * the level and the features of the pinned one and the same or a newer version, is used: never downgrade. An older one
 * (CavChat's from before model sources, or an engine older than the one CavCode ships) is replaced by the pinned one
 * only when it is idle; a busy one is used for what it supports and checked again later. CavCode checks whenever it
 * attaches to the runtime: at start and on every reconnect, since each request goes through `ensure`.
 */
async function replaceable(live: Endpoint) {
  if (!older(live) || belowPinned) return false
  if (Date.now() < retryUpgradeAt) return false
  // The state file said older; `/v1/status` has the last word on the level, the features and the version (MODELS.md §3).
  const now = await liveStatus(live)
  if (now && !older({ api: now.api ?? 0, features: now.features ?? [], version: now.version ?? live.version }))
    return false
  if (now && isIdle(now)) return true
  retryUpgradeAt = Date.now() + Tuning.upgradeRetryMs
  return false
}

/** Idle: no download, no model loading and no work request in progress (event streams do not count). */
export function isIdle(status: Status) {
  const loading = status.loading
  return (
    !status.pulls?.length &&
    (loading === null || loading === undefined || loading === false || loading === "") &&
    !(typeof status.streams === "number" && status.streams > 0)
  )
}

/** The runtime's `/v1/status`, or undefined when it does not answer. */
async function liveStatus(endpoint: Endpoint) {
  try {
    const response = await fetch(`${endpoint.url}/v1/status`, {
      headers: { authorization: `Bearer ${endpoint.token}` },
      signal: AbortSignal.timeout(2_000),
    })
    if (!response.ok) return undefined
    return (await response.json()) as Status
  } catch {
    return undefined
  }
}

export async function idle(endpoint: Endpoint) {
  const status = await liveStatus(endpoint)
  return status ? isIdle(status) : false
}

/** Stops the runtime. Only for a runtime that is idle or that only CavCode used: CavChat may be using it. */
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

/**
 * Stops the runtime when nothing uses it, for an upgrade or an uninstall. A busy one (CavChat may be answering on it)
 * keeps running and stops by itself once idle. True when no runtime runs any more.
 */
export async function stopIfIdle(endpoint = readState()) {
  if (!endpoint || !(await healthy(endpoint))) return true
  if (!(await idle(endpoint))) return false
  await stop(endpoint)
  return true
}

export * as Mesh from "./ensure"
