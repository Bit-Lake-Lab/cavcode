// The runtime's model routes (contract §1, cavchat-cloud docs/MODELS.md §3): catalog, installed models, pull with
// progress, delete, status. The runtime is shared with CavChat, whose catalog also has models made for chat: CavCode
// offers the models whose `products` has `code`, and lists CavChat's installed ones apart, so both apps show the same
// store. Those that can call tools can be used, with a note; the others cannot.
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
  type Recommended,
  type Sampling,
  type Status,
} from "./types"

/** A model CavCode offers: one the catalog gives to CavCode. Entries without `products` (older catalogs) are all ours. */
export function forCode(entry: { readonly products?: readonly string[] }) {
  return !Array.isArray(entry.products) || entry.products.includes("code")
}

/** True when CavChat lists the model too, so removing it in CavCode removes it there as well. */
export function sharedWithChat(entry: { readonly products?: readonly string[] } | undefined) {
  return Array.isArray(entry?.products) && entry.products.includes("chat")
}

/** What removing a model means, for the confirmation (MODELS.md §4). */
export function removalMessage(entry: CatalogModel | undefined) {
  const space = formatBytes(entry?.size_bytes) || "its space"
  return sharedWithChat(entry)
    ? `CavChat uses it too: it is removed there as well. This frees ${space}. You can download it again later.`
    : `This frees ${space}. You can download it again later.`
}

/** The first-run tier of an entry for CavCode: `recommended.code` (catalog v4), or the single value of older ones. */
export function tier(entry: CatalogModel): Recommended | undefined {
  const value = entry.recommended
  if (!value) return undefined
  if (typeof value === "string") return value
  return value.code ?? undefined
}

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

/** Every catalog entry, CavChat's own included. */
export async function fullCatalog(endpoint?: Endpoint): Promise<CatalogModel[]> {
  const response = await call(endpoint ?? (await ensure()), "/v1/catalog")
  const body = (await response.json()) as { models?: CatalogModel[] }
  return body.models ?? []
}

/** The catalog entries CavCode offers. */
export async function catalog(endpoint?: Endpoint): Promise<CatalogModel[]> {
  return (await fullCatalog(endpoint)).filter(forCode)
}

/** Every installed model, CavChat's own included (`GET /v1/models`). */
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
  return (await response.json()) as Status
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

/** Server-sent events of a response. `onChunk` runs on every chunk received, keep-alive comments included. */
export async function* sse(response: Response, onChunk?: () => void) {
  if (!response.body) return
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    onChunk?.()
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
  /** Installed for CavChat, not made for code: usable because it calls tools, but less reliable for coding. */
  readonly chat?: boolean
}

/** An installed model CavCode cannot use (it calls no tools): listed so both apps show the same models, never offered. */
export interface OtherModel {
  readonly id: string
  readonly name: string
  readonly kind?: string
  readonly size?: number
  readonly context?: number
}

export interface Cache {
  readonly updated: number
  /** The installed models CavCode can use: its own, then CavChat's that call tools (`chat`). */
  readonly models: readonly CachedModel[]
  /** The catalog entries CavCode offers. */
  readonly catalog?: readonly CatalogModel[]
  /** The catalog entries only CavChat offers; they name CavChat's installed models. */
  readonly shared?: readonly CatalogModel[]
  /** CavChat's installed models that CavCode cannot use. */
  readonly others?: readonly OtherModel[]
}

/** The note CavCode shows next to a CavChat model it can use, and the reason it cannot use the others. */
export const chatNote = "chat model — less reliable for coding"
export const otherNote = "can't use tools"

/** Every catalog entry the cache knows: CavCode's and CavChat's. */
export function knownEntries(cache: Cache) {
  return [...(cache.catalog ?? []), ...(cache.shared ?? [])]
}

/** An installed model of either group, with its catalog entry when there is one, for listing and removal. */
export function findInstalled(cache: Cache, id: string) {
  const usable = cache.models.find((model) => model.id === id)
  const other = cache.others?.find((model) => model.id === id)
  if (!usable && !other) return undefined
  const entry = knownEntries(cache).find((item) => item.id === id)
  return {
    id,
    name: usable?.name ?? other?.name ?? id,
    usable: Boolean(usable),
    chat: Boolean(usable?.chat || other),
    // A CavChat model with no catalog entry is still CavChat's: removing it removes it there.
    entry: entry ?? (usable?.chat || other ? { id, name: usable?.name ?? other?.name, products: ["chat"] } : undefined),
  }
}

export function cached(): Cache {
  const value = readJson<Cache>(Paths.models)
  return value && Array.isArray(value.models) ? value : { updated: 0, models: [] }
}

function capability(value: InstalledModel["capabilities"], name: "tools" | "vision" | "reasoning") {
  if (Array.isArray(value)) return value.includes(name)
  return (value as Record<string, boolean | undefined> | undefined)?.[name]
}

/** CavChat's installed models, those CavCode can use (they call tools) first. */
export function fromCavchat(cache: Cache) {
  const entries = new Map(knownEntries(cache).map((entry) => [entry.id, entry]))
  return [
    ...cache.models
      .filter((model) => model.chat)
      .map((model) => ({
        id: model.id,
        name: model.name,
        size: entries.get(model.id)?.size_bytes,
        context: model.context,
        usable: true,
      })),
    ...(cache.others ?? []).map((model) => ({ ...model, usable: false })),
  ]
}

/**
 * The cache of the installed models, from the runtime's list and the whole catalog: CavCode's own models, then
 * CavChat's that call tools (usable, marked `chat`), and apart the CavChat models it cannot use.
 */
export function build(models: readonly InstalledModel[], entries: readonly CatalogModel[]): Cache {
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  // Without `products` on the runtime's entry, a model is CavCode's when the catalog gives it to CavCode (or, with no
  // catalog at all, offline and never fetched, when nothing says otherwise).
  const ours = (model: InstalledModel, entry: CatalogModel | undefined) =>
    model.products ? forCode(model) : entry ? forCode(entry) : !entries.length
  const cachedModel = (model: InstalledModel, entry: CatalogModel | undefined, tools: boolean): CachedModel => ({
    id: model.id,
    name: entry?.name ?? model.name ?? model.id,
    family: entry?.family,
    context: model.context_length ?? entry?.context_length ?? 32_768,
    tools,
    vision: capability(model.capabilities, "vision") ?? entry?.capabilities?.vision ?? false,
    reasoning: capability(model.capabilities, "reasoning") ?? entry?.capabilities?.reasoning ?? false,
    ...(entry?.sampling ? { sampling: entry.sampling } : {}),
  })
  const code: CachedModel[] = []
  const chat: CachedModel[] = []
  const others: OtherModel[] = []
  for (const model of models) {
    const entry = byId.get(model.id)
    const tools = capability(model.capabilities, "tools") ?? entry?.capabilities?.tools
    const kind = model.kind ?? entry?.kind
    if (ours(model, entry)) code.push(cachedModel(model, entry, tools ?? true))
    else if (tools === true && (kind === undefined || kind === "chat"))
      chat.push({ ...cachedModel(model, entry, true), chat: true })
    else
      others.push({
        id: model.id,
        name: entry?.name ?? model.name ?? model.id,
        ...(kind ? { kind } : {}),
        ...((entry?.size_bytes ?? model.size_bytes) ? { size: entry?.size_bytes ?? model.size_bytes } : {}),
        ...((model.context_length ?? entry?.context_length)
          ? { context: model.context_length ?? entry?.context_length }
          : {}),
      })
  }
  return {
    updated: Date.now(),
    catalog: entries.filter(forCode),
    shared: entries.filter((entry) => !forCode(entry)),
    models: [...code, ...chat],
    others,
  }
}

function store(next: Cache) {
  const previous = cached()
  if (
    JSON.stringify(previous.models) !== JSON.stringify(next.models) ||
    JSON.stringify(previous.catalog) !== JSON.stringify(next.catalog) ||
    JSON.stringify(previous.shared) !== JSON.stringify(next.shared) ||
    JSON.stringify(previous.others) !== JSON.stringify(next.others)
  )
    writeJson(Paths.models, next)
  return next
}

/** Refreshes the cache file from the running runtime. */
export async function sync(endpoint?: Endpoint) {
  const live = endpoint ?? (await ensure())
  const [models, entries] = await Promise.all([installed(live), fullCatalog(live).catch(() => knownEntries(cached()))])
  return store(build(models, entries))
}

const lookedUp = new Set<string>()

/**
 * Updates the cache file from the installed list of an `installed` event (MODELS.md §4). The cached catalog names the
 * models; a model it does not know (new in the catalog) sends CavCode to the runtime's catalog once.
 */
export async function applyInstalled(models: readonly InstalledModel[], endpoint: Endpoint) {
  let entries = knownEntries(cached())
  const known = new Set(entries.map((entry) => entry.id))
  const unknown = models.filter((model) => !known.has(model.id) && !lookedUp.has(model.id))
  if (!entries.length || unknown.length) {
    for (const model of unknown) lookedUp.add(model.id)
    entries = await fullCatalog(endpoint).catch(() => entries)
  }
  return store(build(models, entries))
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
  const picks = fits.filter((entry) => tier(entry)).sort((a, b) => size(b) - size(a))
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
