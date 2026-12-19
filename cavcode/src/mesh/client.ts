// The runtime's model routes (contract §1): catalog, installed models, pull with progress, delete, status.
import os from "os"
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"
import { ensure } from "./ensure"
import {
  type CatalogModel,
  type Endpoint,
  type InstalledModel,
  MeshError,
  type PullProgress,
  type Sampling,
} from "./types"

async function call(endpoint: Endpoint, route: string, init: RequestInit = {}) {
  const response = await fetch(`${endpoint.url}${route}`, {
    ...init,
    headers: { authorization: `Bearer ${endpoint.token}`, ...(init.headers as Record<string, string> | undefined) },
  })
  if (response.ok) return response
  const text = await response.text().catch(() => "")
  let code = `http_${response.status}`
  let message = text || response.statusText
  try {
    const body = JSON.parse(text) as {
      error?: { code?: string; message?: string } | string
      code?: string
      message?: string
    }
    const error = typeof body.error === "object" ? body.error : body
    code = error.code ?? code
    message = error.message ?? (typeof body.error === "string" ? body.error : message)
  } catch {}
  throw new MeshError(code, message, response.status)
}

export async function catalog(endpoint?: Endpoint): Promise<CatalogModel[]> {
  const response = await call(endpoint ?? (await ensure()), "/v1/catalog")
  const body = (await response.json()) as { models?: CatalogModel[] }
  return body.models ?? []
}

export async function installed(endpoint?: Endpoint): Promise<InstalledModel[]> {
  const response = await call(endpoint ?? (await ensure()), "/v1/models")
  const body = (await response.json()) as { data?: InstalledModel[] }
  return body.data ?? []
}

export async function remove(id: string, endpoint?: Endpoint) {
  await call(endpoint ?? (await ensure()), `/v1/models/${encodeURIComponent(id)}`, { method: "DELETE" })
}

export async function status(endpoint?: Endpoint) {
  const response = await call(endpoint ?? (await ensure()), "/v1/status")
  return (await response.json()) as {
    loaded_model?: string | null
    device?: string
    pulls?: { model?: string; phase?: string; bytes_done?: number; bytes_total?: number }[]
  }
}

/** Downloads a model, reporting progress. A pull already running for the model is joined. */
export async function pull(
  id: string,
  options: { readonly onProgress?: (progress: PullProgress) => void; readonly signal?: AbortSignal } = {},
) {
  const endpoint = await ensure()
  const response = await call(endpoint, "/v1/models/pull", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ model: id }),
    signal: options.signal,
  })
  for await (const event of sse(response)) {
    const data = parse(event.data)
    if (event.event === "progress") options.onProgress?.(data as PullProgress)
    if (event.event === "error") {
      const error = data as { code?: string; message?: string }
      throw new MeshError(error.code ?? "pull_failed", error.message ?? `Could not download ${id}`)
    }
    if (event.event === "done") {
      await sync(endpoint).catch(() => undefined)
      return
    }
  }
  throw new MeshError("pull_interrupted", `The download of ${id} stopped before it finished`)
}

function parse(data: string): unknown {
  try {
    return JSON.parse(data)
  } catch {
    return {}
  }
}

export async function* sse(response: Response) {
  if (!response.body) return
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n")
    let index: number
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      let event = "message"
      const data: string[] = []
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim()
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
      }
      if (data.length) yield { event, data: data.join("\n") }
    }
  }
}

/** A model as the provider needs it, from the installed list merged with the catalog. */
export interface CachedModel {
  readonly id: string
  readonly name: string
  readonly family?: string
  readonly context: number
  readonly tools: boolean
  readonly vision: boolean
  readonly reasoning: boolean
  readonly sampling?: Sampling
}

export interface Cache {
  readonly updated: number
  readonly models: readonly CachedModel[]
  readonly catalog?: readonly CatalogModel[]
}

export function cached(): Cache {
  const value = readJson<Cache>(Paths.models)
  return value && Array.isArray(value.models) ? value : { updated: 0, models: [] }
}

function capability(value: InstalledModel["capabilities"], name: "tools" | "vision" | "reasoning") {
  if (Array.isArray(value)) return value.includes(name)
  return (value as Record<string, boolean | undefined> | undefined)?.[name]
}

/** Refreshes the cache file from the running runtime. */
export async function sync(endpoint?: Endpoint) {
  const live = endpoint ?? (await ensure())
  const [models, entries] = await Promise.all([installed(live), catalog(live).catch(() => cached().catalog ?? [])])
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const next: Cache = {
    updated: Date.now(),
    catalog: entries,
    models: models.map((model) => {
      const entry = byId.get(model.id)
      return {
        id: model.id,
        name: entry?.name ?? model.id,
        family: entry?.family,
        context: model.context_length ?? entry?.context_length ?? 32_768,
        tools: capability(model.capabilities, "tools") ?? entry?.capabilities?.tools ?? true,
        vision: capability(model.capabilities, "vision") ?? entry?.capabilities?.vision ?? false,
        reasoning: capability(model.capabilities, "reasoning") ?? entry?.capabilities?.reasoning ?? false,
        ...(entry?.sampling ? { sampling: entry.sampling } : {}),
      }
    }),
  }
  const previous = cached()
  if (JSON.stringify(previous.models) !== JSON.stringify(next.models) || !previous.catalog)
    writeJson(Paths.models, next)
  return next
}

export const ramGb = () => os.totalmem() / 1024 ** 3

/** The catalog entries this computer can run: those that need more memory than it has are not offered. */
export function offered(entries: readonly CatalogModel[]) {
  const ram = ramGb()
  return entries.filter((entry) => !entry.min_ram_gb || entry.min_ram_gb <= ram + 0.5)
}

/**
 * The first-run pick: the largest recommended entry this computer has the memory for (the catalog may leave any tier
 * out), else the smallest entry that fits. Undefined when nothing fits.
 */
export function recommended(entries: readonly CatalogModel[]) {
  const fits = offered(entries)
  const size = (entry: CatalogModel) => entry.size_bytes ?? (entry.min_ram_gb ?? 0) * 1e9
  const picks = fits.filter((entry) => entry.recommended).sort((a, b) => size(b) - size(a))
  if (picks[0]) return picks[0]
  return [...fits].sort((a, b) => size(a) - size(b))[0]
}

export function formatBytes(bytes: number | undefined) {
  if (!bytes) return ""
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export * as MeshClient from "./client"
