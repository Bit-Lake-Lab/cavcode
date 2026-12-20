// Follows the runtime's events (cavchat-cloud docs/MODELS.md §3, §4): what is installed, and every download, whoever
// started it (CavChat or another CavCode). Each `installed` event rewrites the cache file (models.json), which the
// provider watches; downloads of the models CavCode lists are passed on, with their name.
//
// It never starts the runtime: while none runs nothing can change the models, so it waits for the runtime's state file
// and connects when a runtime is up. When the stream drops it connects again, and the snapshot the runtime sends on
// connect puts the cache back in step. An open stream keeps the runtime from stopping by itself, so only a CavCode that
// is in use follows it.
import { Paths } from "../paths"
import { mtime } from "../util/json-file"
import { sleep } from "../util/sleep"
import { MeshClient } from "./client"
import { Mesh } from "./ensure"
import type { Endpoint, InstalledModel } from "./types"

export interface PullEvent {
  readonly model: string
  readonly name: string
  readonly phase: string
  readonly bytes_done?: number
  readonly bytes_total?: number
}

export interface Handlers {
  /** The cache file was brought in step with the runtime. */
  readonly installed?: (models: readonly MeshClient.CachedModel[]) => void
  /** Progress of a download of a model CavCode lists. */
  readonly pull?: (event: PullEvent) => void
  readonly pullDone?: (event: { readonly model: string; readonly name: string; readonly version?: string }) => void
  readonly pullError?: (event: {
    readonly model: string
    readonly name: string
    readonly code?: string
    readonly message?: string
    /** `MESH-E-NO-SPACE`'s bytes and `MESH-E-UNSUPPORTED`'s reason (SOURCES.md §10). */
    readonly bytes_needed?: number
    readonly bytes_free?: number
    readonly reason?: string
  }) => void
  readonly connected?: (connected: boolean) => void
}

/** Knobs the tests turn down. */
export const Tuning = {
  /** The runtime sends a keep-alive every 15 s; a stream silent for this long is taken for dead. */
  silenceMs: 45_000,
  /** How often the state file is looked at while no runtime runs. */
  stateCheckMs: 1_000,
}

function parse(data: string): any {
  try {
    return JSON.parse(data)
  } catch {
    return {}
  }
}

/** Resolves when the runtime's state file changes, or the signal aborts. */
async function stateChange(signal: AbortSignal) {
  const before = mtime(Paths.runtimeState)
  while (!signal.aborted && mtime(Paths.runtimeState) === before) await sleep(Tuning.stateCheckMs, signal)
}

/** Models the catalog was read for and does not give to CavCode; forgotten when the catalog changes. */
const notOurs = new Set<string>()

/** The name CavCode shows for a model, or undefined when CavCode does not list it (a model only CavChat offers). */
async function nameOf(model: string, endpoint: Endpoint) {
  const find = () => MeshClient.cached().catalog?.find((entry) => entry.id === model)
  let entry = find()
  if (!entry && !notOurs.has(model)) {
    await MeshClient.sync(endpoint).catch(() => undefined)
    entry = find()
    if (!entry) notOurs.add(model)
  }
  return entry ? (entry.name ?? entry.id) : undefined
}

async function dispatch(event: { event: string; data: string }, endpoint: Endpoint, handlers: Handlers) {
  const data = parse(event.data)
  switch (event.event) {
    case "installed": {
      const models = Array.isArray(data?.models) ? (data.models as InstalledModel[]) : []
      const cache = await MeshClient.applyInstalled(
        models.filter((model) => typeof model?.id === "string"),
        endpoint,
      )
      handlers.installed?.(cache.models)
      return
    }
    case "catalog": {
      notOurs.clear()
      const cache = await MeshClient.sync(endpoint).catch(() => undefined)
      if (cache) handlers.installed?.(cache.models)
      return
    }
    case "pull":
    case "pull_done":
    case "pull_error": {
      if (typeof data?.model !== "string") return
      const name = await nameOf(data.model, endpoint)
      if (name === undefined) return
      if (event.event === "pull") handlers.pull?.({ ...data, name, phase: String(data.phase ?? "download") })
      else if (event.event === "pull_done") handlers.pullDone?.({ ...data, name })
      else handlers.pullError?.({ ...data, name })
      return
    }
  }
}

async function stream(endpoint: Endpoint, handlers: Handlers, signal: AbortSignal): Promise<"unsupported" | "dropped"> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener("abort", abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(abort, Tuning.silenceMs)
    timer.unref?.()
  }
  try {
    alive()
    const response = await fetch(`${endpoint.url}/v1/events`, {
      headers: { authorization: `Bearer ${endpoint.token}`, accept: "text/event-stream" },
      signal: controller.signal,
    })
    // A runtime older than API level 1 has no events.
    if (response.status === 404) return "unsupported"
    if (!response.ok) return "dropped"
    handlers.connected?.(true)
    for await (const event of MeshClient.sse(response, alive)) {
      await dispatch(event, endpoint, handlers).catch(() => undefined)
    }
    return "dropped"
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", abort)
  }
}

/** Follows the runtime's events until the signal aborts. Never rejects. */
export async function follow(handlers: Handlers, signal: AbortSignal) {
  let delay = 500
  while (!signal.aborted) {
    const endpoint = await Mesh.current().catch(() => undefined)
    if (!endpoint) {
      await stateChange(signal)
      continue
    }
    const opened = Date.now()
    const result = await stream(endpoint, handlers, signal).catch(() => "dropped" as const)
    handlers.connected?.(false)
    if (signal.aborted) return
    if (result === "unsupported") {
      // Read the list once, then wait for another runtime (an idle older one is replaced on the next request).
      const cache = await MeshClient.sync(endpoint).catch(() => undefined)
      if (cache) handlers.installed?.(cache.models)
      await stateChange(signal)
      continue
    }
    delay = Date.now() - opened > 30_000 ? 500 : Math.min(delay * 2, 10_000)
    await sleep(delay, signal)
  }
}

export * as MeshEvents from "./events"
