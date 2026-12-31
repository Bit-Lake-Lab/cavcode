// The runtime's model routes (contract §1, cavchat-cloud docs/MODELS.md §3, docs/SOURCES.md): catalog, installed
// models, pull with progress, licence, delete, status. The catalog comes from our backend; a model's files come from
// its publisher (Ollama, Hugging Face), and the runtime turns them into the shared store. The runtime is shared with
// CavChat, whose catalog also has models made for chat: CavCode offers the models whose `products` has `code`, and
// lists CavChat's installed ones apart, so both apps show the same store. Those that can call tools can be used, with
// a note; the others cannot.
import os from "os"
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"
import { sleep } from "../util/sleep"
import { ensure } from "./ensure"
import { entryOf, host } from "./links"
import {
  type Catalog,
  type CatalogModel,
  type Endpoint,
  type ErrorDetails,
  type InstalledModel,
  type LinkAsk,
  MeshError,
  type PullProgress,
  type Recommended,
  type Sampling,
  type Status,
} from "./types"

/** Knobs the tests turn down. */
export const Tuning = {
  /** How many times a pull whose stream broke (the runtime stopped, the connection dropped) is resumed. */
  resumeAttempts: 3,
  /** The wait before the first resume; each next one waits as many times longer. */
  resumeDelayMs: 1_000,
}

/** A model CavCode offers: one the catalog gives to CavCode. Entries without `products` (older catalogs) are all ours. */
export function forCode(entry: { readonly products?: readonly string[] }) {
  return !Array.isArray(entry.products) || entry.products.includes("code")
}

/** True when CavChat lists the model too, so removing it in CavCode removes it there as well. */
export function sharedWithChat(entry: { readonly products?: readonly string[] } | undefined) {
  return Array.isArray(entry?.products) && entry.products.includes("chat")
}

/** The publisher a catalog v5 entry's files come from, as people know it: "Ollama", "Hugging Face"; else undefined. */
export function publisher(entry: Pick<CatalogModel, "publisher" | "sources" | "link"> | undefined) {
  const kind = entry?.publisher ?? entry?.sources?.[0]?.kind
  if (kind === "ollama") return "Ollama"
  if (kind === "hf") return "Hugging Face"
  if (kind === "github") return "GitHub"
  if (kind === "url") return entry?.link ? host(entry.link.url) : "the web"
  return undefined
}

/** "from Ollama", "from Hugging Face", or "" for our own hub's models. */
export function fromLabel(entry: Pick<CatalogModel, "publisher" | "sources" | "link"> | undefined) {
  const name = publisher(entry)
  return name ? `from ${name}` : ""
}

/** Said with the list and before an install when the runtime could not refresh the catalog (`offline`). */
export const offlineNote = "The model list could not be refreshed, so this is the last one received."

/** What the runtime can do, as the catalog checks read it: its importer and its features (`catalogInfo` has both). */
export type Runtime = Pick<Catalog, "importer" | "features">

/** The features the entry needs (`requires`, SOURCES.md §6) that the runtime lacks. None when its features are unknown. */
export function missingFeatures(entry: Pick<CatalogModel, "requires">, runtime: Runtime | undefined) {
  const features = runtime?.features
  if (!Array.isArray(entry.requires) || !Array.isArray(features)) return []
  return entry.requires.filter((feature) => typeof feature === "string" && !features.includes(feature))
}

/**
 * True when only a newer CavCode can install the entry: the runtime's importer is older than the entry needs, or the
 * runtime lacks a feature the entry requires. The runtime would refuse it with `MESH-E-ENGINE-TOO-OLD`.
 */
export function needsNewer(entry: Pick<CatalogModel, "importer_min" | "requires">, runtime: Runtime | undefined) {
  const importer = runtime?.importer
  const older = typeof entry.importer_min === "number" && typeof importer === "number" && entry.importer_min > importer
  return older || missingFeatures(entry, runtime).length > 0
}

/**
 * The entries to list: a retired model only while it is installed (it can be removed, not installed), every other
 * one. `installed` is the set of installed ids; without it, the entries' own `installed`.
 */
export function listed(entries: readonly CatalogModel[], installed?: ReadonlySet<string>) {
  return entries.filter((entry) => !entry.retired || (installed ? installed.has(entry.id) : entry.installed === true))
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

/** The fields of SOURCES.md §10 an error carries (`MESH-E-NO-SPACE`'s bytes, `MESH-E-UNSUPPORTED`'s reason). */
function details(...sources: unknown[]): ErrorDetails {
  const out: { bytes_needed?: number; bytes_free?: number; reason?: string } = {}
  for (const source of sources) {
    if (!source || typeof source !== "object") continue
    const value = source as Record<string, unknown>
    if (typeof value.bytes_needed === "number") out.bytes_needed ??= value.bytes_needed
    if (typeof value.bytes_free === "number") out.bytes_free ??= value.bytes_free
    if (typeof value.reason === "string" && value.reason) out.reason ??= value.reason
  }
  return out
}

export async function call(endpoint: Endpoint, route: string, init: RequestInit = {}) {
  const response = await fetch(`${endpoint.url}${route}`, {
    ...init,
    headers: { authorization: `Bearer ${endpoint.token}`, ...(init.headers as Record<string, string> | undefined) },
  })
  if (response.ok) return response
  const text = await response.text().catch(() => "")
  let code = `http_${response.status}`
  let message = text || response.statusText
  let extra: ErrorDetails = {}
  try {
    const body = JSON.parse(text) as {
      error?: { code?: string; message?: string } | string
      code?: string
      message?: string
    }
    const error = typeof body.error === "object" ? body.error : body
    code = error.code ?? code
    message = error.message ?? (typeof body.error === "string" ? body.error : message)
    extra = details(error, body)
  } catch {}
  throw new MeshError(code, message, response.status, extra)
}

/** The catalog as the runtime serves it: every entry, CavChat's own included, and whether it is the last one kept. */
export async function catalogInfo(endpoint?: Endpoint): Promise<Catalog> {
  const runtime = endpoint ?? (await ensure())
  const response = await call(runtime, "/v1/catalog")
  const body = (await response.json()) as Partial<Catalog>
  // The state file has the features; a runtime named by CAVCODE_MESH_URL is asked for them (its status).
  const features = Array.isArray(body.features)
    ? body.features
    : (runtime.features ?? (await status(runtime).catch(() => undefined))?.features)
  return {
    ...body,
    ...(Array.isArray(features) ? { features } : {}),
    models: Array.isArray(body.models) ? body.models : [],
  }
}

/** Every catalog entry, CavChat's own included. */
export async function fullCatalog(endpoint?: Endpoint): Promise<CatalogModel[]> {
  return [...(await catalogInfo(endpoint)).models]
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

/**
 * The licence text of a catalog v5 model, as its publisher gives it (`GET /v1/models/{id}/license`). Undefined when
 * there is none, or the runtime is from before model sources and has no such route.
 */
export async function license(id: string, endpoint?: Endpoint) {
  try {
    const response = await call(endpoint ?? (await ensure()), `/v1/models/${encodeURIComponent(id)}/license`)
    return await response.text()
  } catch (error) {
    if (
      error instanceof MeshError &&
      error.code !== "model_not_found" &&
      (error.status === 404 || error.status === 405)
    )
      return undefined
    throw error
  }
}

/**
 * The stream of a pull broke before it said how it ended: the runtime stopped, or the connection dropped (fetch's own
 * failures). An answer of the runtime is a MeshError, and only `pull_interrupted` of those is a break.
 */
function broken(error: unknown) {
  if (error instanceof MeshError) return error.code === "pull_interrupted"
  return !(error instanceof Error && error.name === "AbortError")
}

/**
 * Installs a model, reporting progress: the runtime downloads it from its publisher, checks it and converts it
 * (SOURCES.md §5). A pull already running for the model is joined. A pull whose stream breaks (the runtime stopped) is
 * resumed: the runtime is started again if needed and goes on from what it already has on disk.
 */
export async function pull(
  id: string,
  options: {
    readonly onProgress?: (progress: PullProgress) => void
    readonly signal?: AbortSignal
    /** Called before each resume, with its number (1, 2, …). */
    readonly onResume?: (attempt: number) => void
    /** Converts the installed version again instead of installing the catalog's (SOURCES.md §6, re-convert). */
    readonly reconvert?: boolean
    /** Installs the model of this link, whose id `id` is (mesh/links.ts), instead of the catalog's. */
    readonly link?: LinkAsk
  } = {},
) {
  for (let attempt = 0; ; attempt++) {
    try {
      const endpoint = await ensure()
      const response = await call(endpoint, "/v1/models/pull", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ model: id, ...options.link, ...(options.reconvert ? { reconvert: true } : {}) }),
        signal: options.signal,
      })
      for await (const event of sse(response)) {
        const data = parse(event.data) as Record<string, unknown>
        if (event.event === "progress") options.onProgress?.(data as unknown as PullProgress)
        if (event.event === "error")
          throw new MeshError(
            typeof data.code === "string" ? data.code : "pull_failed",
            typeof data.message === "string" ? data.message : `Could not install ${id}`,
            undefined,
            details(data),
          )
        if (event.event === "done") {
          await sync(endpoint).catch(() => undefined)
          return
        }
      }
      throw new MeshError("pull_interrupted", `The download of ${id} stopped before it finished`)
    } catch (error) {
      if (options.signal?.aborted || !broken(error) || attempt >= Tuning.resumeAttempts) throw error
      options.onResume?.(attempt + 1)
      await sleep(Tuning.resumeDelayMs * (attempt + 1), options.signal)
      if (options.signal?.aborted) throw error
    }
  }
}

/** The phases of a pull, in CavCode's words, from either runtime's names (types.ts PullProgress). */
const phaseNames: Record<string, string> = {
  resolve: "preparing",
  resolving: "preparing",
  download: "downloading",
  downloading: "downloading",
  fetch: "downloading",
  verify: "verifying",
  verifying: "verifying",
  convert: "converting",
  converting: "converting",
  check: "checking",
  checking: "checking",
  cleanup: "cleaning up",
  // A runtime from before model sources: its last step laid the model out.
  ready: "unpacking",
  materialize: "unpacking",
}

/** A pull's phase as CavCode shows it: "downloading", "converting", … */
export function phaseLabel(phase: string | undefined) {
  if (!phase) return "preparing"
  return phaseNames[phase.toLowerCase()] ?? phase.toLowerCase().replaceAll("_", " ")
}

/** The share done of a phase that counts bytes, 0–100; undefined for the others. */
export function percent(progress: PullProgress | undefined) {
  if (!progress?.bytes_total || phaseLabel(progress.phase) === "preparing") return undefined
  return Math.min(100, Math.floor(((progress.bytes_done ?? 0) / progress.bytes_total) * 100))
}

/** "downloading 42% · 220 MB of 523 MB", "converting", … */
export function describeProgress(progress: PullProgress | undefined) {
  const label = phaseLabel(progress?.phase)
  const share = percent(progress)
  if (share === undefined) return label
  if (label !== "downloading") return `${label} ${share}%`
  return `${label} ${share}% · ${formatBytes(progress!.bytes_done) || "0 B"} of ${formatBytes(progress!.bytes_total)}`
}

/** The error codes of SOURCES.md §10. */
export const Codes = [
  "MESH-E-NO-SPACE",
  "MESH-E-DIGEST",
  "MESH-E-CONVERT-MISMATCH",
  "MESH-E-SOURCE-UNREACHABLE",
  "MESH-E-SOURCE-GONE",
  "MESH-E-CATALOG-SIGNATURE",
  "MESH-E-CATALOG-ROLLBACK",
  "MESH-E-FORMAT-NEWER",
  "MESH-E-ENGINE-TOO-OLD",
  "MESH-E-UNSUPPORTED",
  "MESH-E-RECONVERT",
] as const

/** The §10 code of an error: its own, else the one its message names ("MESH-E-NO-SPACE: needs …"), else its code. */
export function codeOf(error: unknown) {
  const code = error instanceof MeshError ? error.code : undefined
  if (code && (Codes as readonly string[]).includes(code)) return code
  const message = error instanceof Error ? error.message : String(error ?? "")
  return Codes.find((item) => message.includes(item)) ?? code
}

/** Whether installing again goes on from where the failed install stopped (what it downloaded stays). */
export function resumable(error: unknown) {
  const code = codeOf(error)
  return (
    code === "MESH-E-SOURCE-UNREACHABLE" ||
    code === "source_unreachable" ||
    code === "pull_interrupted" ||
    code === "cancelled" ||
    code === "MESH-E-NO-SPACE" ||
    broken(error)
  )
}

/** What CavCode says to update itself. */
export const updateCommand = "cavcode upgrade"

/**
 * A failed install in plain words, with what to do (SOURCES.md §10). `again` is how to try again, as a phrase that
 * follows "then": the CLI's "run cavcode models pull <id>" (the default), or the interface's words.
 */
export function explain(
  error: unknown,
  entry?: Pick<CatalogModel, "id" | "name" | "publisher" | "sources" | "link">,
  again = entry ? `run cavcode models pull ${entry.id}` : "try again",
) {
  const from = publisher(entry)
  const extra = error instanceof MeshError ? error.details : {}
  const message = error instanceof Error ? error.message : String(error)
  const Again = again.charAt(0).toUpperCase() + again.slice(1)
  switch (codeOf(error)) {
    case "MESH-E-NO-SPACE": {
      const needed = extra.bytes_needed
      const free = extra.bytes_free
      if (needed !== undefined && free !== undefined && needed > free)
        return `Not enough free space: installing it needs ${formatBytes(needed)} free and ${formatBytes(free) || "0 B"} is free. Free ${formatBytes(needed - free)} or more, then ${again}.`
      return `Not enough free space on this computer to install it. Free some space, then ${again}.`
    }
    case "MESH-E-SOURCE-UNREACHABLE":
    case "source_unreachable":
      return `Could not reach ${from ?? "the model's publisher"}. Check the connection, then ${again}: the download goes on from where it stopped.`
    case "MESH-E-SOURCE-GONE":
      if (entry?.link) return `${from ?? "The address"} no longer has this model.`
      return `${from ?? "The model's publisher"} no longer has this version of the model. It comes back once the catalog points at a new one.`
    case "MESH-E-DIGEST":
    case "integrity_error":
      return `The download did not match ${entry?.link ? "what its publisher names" : "the catalog"}, so it was deleted. ${Again} to download it again.`
    case "MESH-E-CONVERT-MISMATCH":
      return `The installed model did not match the catalog, so it was removed. Update CavCode (${updateCommand}), then ${again}.`
    case "MESH-E-CATALOG-SIGNATURE":
      return "The model list could not be verified, so nothing was installed. Try again later."
    case "MESH-E-CATALOG-ROLLBACK":
      return "The model list received is older than the one this computer already has, so it was not used. Try again later."
    case "MESH-E-FORMAT-NEWER":
      return `A newer version of CavCode or CavChat installed this model. Update CavCode (${updateCommand}) to use it.`
    case "MESH-E-ENGINE-TOO-OLD":
      return `This model needs a newer version of CavCode. Update CavCode (${updateCommand}), then ${again}.`
    case "MESH-E-RECONVERT":
      return `This model has to be converted again for this version of CavCode. ${Again}.`
    case "MESH-E-UNSUPPORTED": {
      const reason = (extra.reason ?? message.split("MESH-E-UNSUPPORTED:")[1] ?? "").trim()
      return `This model does not run on this computer${reason ? `: ${reason}` : ""}.`
    }
    case "model_retired":
      return "This model is no longer offered, so it cannot be installed. An installed copy can still be removed."
    case "model_not_found":
    case "unknown_model":
      return "The catalog no longer has this model. See the models with: cavcode models"
    case "cancelled":
      return `The install was stopped. ${Again} to go on from where it stopped.`
    case "pull_interrupted":
      return `The install stopped before it finished. ${Again} to go on from where it stopped.`
    default:
      return message
  }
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
  /** The installed models that came from a link: their entries, which no catalog has. */
  readonly links?: readonly CatalogModel[]
  /** CavChat's installed models that CavCode cannot use. */
  readonly others?: readonly OtherModel[]
}

/** The note CavCode shows next to a CavChat model it can use, and the reason it cannot use the others. */
export const chatNote = "chat model — less reliable for coding"
export const otherNote = "can't use tools"

/** Every entry the cache knows: CavCode's, CavChat's and those of the models installed from a link. */
export function knownEntries(cache: Cache) {
  return [...(cache.catalog ?? []), ...(cache.shared ?? []), ...(cache.links ?? [])]
}

/** The models installed from a link that CavCode can use, as entries to list with the catalog's. */
export function linked(cache: Cache) {
  const usable = new Set(cache.models.map((model) => model.id))
  return (cache.links ?? []).filter((entry) => usable.has(entry.id))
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
export function build(models: readonly InstalledModel[], known: readonly CatalogModel[]): Cache {
  // The links' entries are made again from what is installed now.
  const entries = known.filter((entry) => !entry.link)
  const links = models.flatMap((model) => entryOf(model) ?? [])
  const byId = new Map([...links, ...entries].map((entry) => [entry.id, entry]))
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
    // Nobody chose a link's model for coding: it is CavCode's when it is a chat model that calls tools.
    if (model.link ? tools === true && (kind ?? "chat") === "chat" : ours(model, entry))
      code.push(cachedModel(model, entry, tools ?? true))
    else if (!model.link && tools === true && (kind === undefined || kind === "chat"))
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
    links,
    others,
  }
}

function store(next: Cache) {
  const previous = cached()
  if (
    JSON.stringify(previous.models) !== JSON.stringify(next.models) ||
    JSON.stringify(previous.catalog) !== JSON.stringify(next.catalog) ||
    JSON.stringify(previous.shared) !== JSON.stringify(next.shared) ||
    JSON.stringify(previous.links) !== JSON.stringify(next.links) ||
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
  const unknown = models.filter((model) => !model.link && !known.has(model.id) && !lookedUp.has(model.id))
  if (!entries.length || unknown.length) {
    for (const model of unknown) lookedUp.add(model.id)
    entries = await fullCatalog(endpoint).catch(() => entries)
  }
  return store(build(models, entries))
}

export const ramGb = () => os.totalmem() / 1024 ** 3

/**
 * The catalog entries this computer can install: not those that need more memory than it has, nor retired ones, nor
 * those that need a newer runtime than this one (`needsNewer`, when the runtime is known).
 */
export function offered(entries: readonly CatalogModel[], runtime?: Runtime) {
  const ram = ramGb()
  return entries.filter(
    (entry) => (!entry.min_ram_gb || entry.min_ram_gb <= ram + 0.5) && !entry.retired && !needsNewer(entry, runtime),
  )
}

/**
 * The first-run pick: the largest recommended entry this computer has the memory for (the catalog may leave any tier
 * out), else the smallest entry that fits. Undefined when nothing fits.
 */
export function recommended(entries: readonly CatalogModel[], runtime?: Runtime) {
  const fits = offered(entries, runtime)
  const size = (entry: CatalogModel) => entry.size_bytes ?? (entry.min_ram_gb ?? 0) * 1e9
  const picks = fits.filter((entry) => tier(entry)).sort((a, b) => size(b) - size(a))
  if (picks[0]) return picks[0]
  return [...fits].sort((a, b) => size(a) - size(b))[0]
}

/**
 * What installing the entry downloads now: for an installed model with an update, what the update downloads
 * (`update_bytes`, SOURCES.md §9); for one to convert again, nothing when it converts from the store, else its
 * version's download; otherwise, or when the runtime does not say, the whole model.
 */
export function downloadSize(
  entry: Pick<
    CatalogModel,
    | "installed"
    | "update_available"
    | "update_bytes"
    | "download_bytes"
    | "size_bytes"
    | "reconvert"
    | "reconvert_bytes"
    | "convert"
    | "sources"
  >,
) {
  const whole = entry.download_bytes ?? entry.size_bytes
  if (entry.installed && entry.update_available) return entry.update_bytes ?? whole
  if (entry.installed && entry.reconvert) return reconvertsFromStore(entry) ? 0 : reconvertBytes(entry)
  return whole
}

/**
 * Whether converting the installed copy again downloads nothing. The runtime says so from 0.9.12 (`reconvert_bytes`
 * 0: converted from the store, or every file already in its downloads). Before it, only one model file kept as it is
 * (`keep`, not Ollama's one file per tensor) is converted again from the store; any other conversion downloads its
 * version's files again (SOURCES.md §6). CavChat follows the same rule.
 */
export function reconvertsFromStore(entry: Pick<CatalogModel, "convert" | "sources" | "reconvert_bytes">) {
  if (typeof entry.reconvert_bytes === "number") return entry.reconvert_bytes === 0
  const perTensor = (entry.sources ?? []).some((source) => {
    const files = source?.layers?.files
    return Array.isArray(files) && files.length > 0
  })
  return entry.convert?.type === "keep" && !perTensor
}

/**
 * What converting the installed copy again downloads: the runtime's figure (`reconvert_bytes`, 0.9.12 onward, less
 * what its downloads already hold); before it, its version's download when the version installed is the catalog's, and
 * undefined when it is an older one, whose size the catalog does not give.
 */
export function reconvertBytes(
  entry: Pick<CatalogModel, "update_available" | "download_bytes" | "size_bytes" | "reconvert_bytes">,
) {
  if (typeof entry.reconvert_bytes === "number") return entry.reconvert_bytes
  return entry.update_available ? undefined : (entry.download_bytes ?? entry.size_bytes)
}

/** True when pulling the entry converts its installed copy again (no update to install instead). */
export function convertsAgain(entry: Pick<CatalogModel, "installed" | "update_available" | "reconvert">) {
  return entry.installed === true && entry.reconvert === true && !entry.update_available
}

/**
 * What a pull of the entry is about to do, as the CLI and the interface say it: "Installing Qwen3 0.6B (523 MB) from
 * Ollama", "Updating … (downloads 683 MB) …", "Converting … again (downloads 575 MB) …", "… again (nothing to download)".
 */
export function pullLine(
  entry: Pick<
    CatalogModel,
    | "id"
    | "name"
    | "installed"
    | "update_available"
    | "update_bytes"
    | "download_bytes"
    | "size_bytes"
    | "reconvert"
    | "reconvert_bytes"
    | "convert"
    | "sources"
    | "publisher"
  >,
) {
  const name = entry.name ?? entry.id
  const from = publisher(entry)
  const size = formatBytes(downloadSize(entry))
  if (convertsAgain(entry)) {
    if (reconvertsFromStore(entry)) return `Converting ${name} again (nothing to download)`
    return `Converting ${name} again (downloads ${size || "it again"})${from ? ` from ${from}` : ""}`
  }
  const update = entry.installed && entry.update_available
  const verb = !entry.installed ? "Installing" : update ? "Updating" : "Checking"
  return `${verb} ${name}${size ? ` (${update ? `downloads ${size}` : size})` : ""}${from ? ` from ${from}` : ""}`
}

/** True when the installed copy must be converted again and that downloads it again: the user starts it. */
export function asksToReconvert(entry: Pick<CatalogModel, "reconvert" | "reconvert_bytes" | "convert" | "sources">) {
  return entry.reconvert === true && !reconvertsFromStore(entry)
}

/** A model to convert again, as the list says it: "converts again when used", "convert again · downloads 575 MB". */
export function reconvertLabel(
  entry: Pick<
    CatalogModel,
    "update_available" | "download_bytes" | "size_bytes" | "reconvert_bytes" | "convert" | "sources"
  >,
) {
  if (reconvertsFromStore(entry)) return "converts again when used (nothing to download)"
  const size = formatBytes(reconvertBytes(entry))
  return `convert again · downloads ${size || "it again"}`
}

/**
 * What the user is told when a model must be converted again and that downloads it again (`MESH-E-RECONVERT`): CavCode
 * never downloads without being asked. `then` is how to start it, as `explain` says it.
 */
export function reconvertMessage(
  entry: Pick<CatalogModel, "id" | "name" | "update_available" | "download_bytes" | "size_bytes" | "reconvert_bytes">,
  then = `run cavcode models pull ${entry.id}`,
) {
  const size = formatBytes(reconvertBytes(entry))
  return `${entry.name ?? entry.id} has to be converted again for this version of CavCode, which downloads it again${size ? ` (${size})` : ""}. To do it, ${then}.`
}

/** An update, with what it downloads: "update · downloads 683 MB". */
export function updateLabel(entry: Pick<CatalogModel, "update_bytes" | "download_bytes" | "size_bytes">) {
  const size = formatBytes(entry.update_bytes ?? entry.download_bytes ?? entry.size_bytes)
  return size ? `update · downloads ${size}` : "update available"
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
