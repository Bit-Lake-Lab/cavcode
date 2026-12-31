// Models from a link the user pastes (runtime 0.14.0, feature `links`): a page or file of GitHub, Hugging Face or
// Ollama, or a model file anywhere on the web. The runtime reads only the model's configuration and the headers of its
// weights, and says whether it runs it before anything is downloaded (`POST /v1/models/resolve`); CavCode adds what it
// needs itself, a chat model that calls tools. A model installed this way is in no catalog: it is known by the `link`
// the runtime lists it with (`GET /v1/models`), and shared with CavChat like the others.
import { call, formatBytes, ramGb } from "./client"
import { ensure } from "./ensure"
import {
  type CatalogModel,
  type Endpoint,
  type InstalledModel,
  type LinkAsk,
  type LinkReport,
  MeshError,
} from "./types"

export const Feature = "links"

/** What can be pasted, for the prompts. */
export const accepts = "GitHub, Hugging Face, Ollama, or the address of a .gguf file"

/** True for text that is a link rather than a model's id. */
export function isLink(text: string) {
  return /^https?:\/\//i.test(text.trim())
}

/** The link as the runtime wants it: people paste addresses without `https://`. */
export function normalize(text: string) {
  const link = text.trim().replace(/^<(.*)>$/, "$1")
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(link) || !/^[\w-]+(\.[\w-]+)+\//.test(link) ? link : `https://${link}`
}

/** Reads what the link holds and whether this computer's runtime runs it. Nothing is downloaded. */
export async function resolve(ask: LinkAsk, options: { endpoint?: Endpoint; signal?: AbortSignal } = {}) {
  const runtime = options.endpoint ?? (await ensure())
  // An older runtime CavChat keeps busy: it is replaced once it is idle.
  if (runtime.features && !runtime.features.includes(Feature)) throw new MeshError("links_unsupported", "")
  const response = await call(runtime, "/v1/models/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ask),
    signal: options.signal,
  })
  return (await response.json()) as LinkReport
}

/** True when the link holds several models and one has to be chosen (`variants`). */
export function mustChoose(report: LinkReport) {
  return !report.supported && report.code === "MESH-E-CHOOSE" && report.variants.length > 0
}

const kinds: Record<string, string> = {
  speech_to_text: "a speech-to-text model",
  text_to_speech: "a text-to-speech model",
  embedding: "an embedding model",
}

/**
 * Why CavCode cannot install what the link holds, in plain words; undefined when it can. The runtime's own refusal
 * first, then CavCode's: it works with chat models that call tools, and CavChat takes the others.
 */
export function refusal(report: LinkReport) {
  if (!report.supported) return `This model is not supported: ${sentence(report.reason ?? "the runtime cannot run it")}`
  if (report.kind && report.kind !== "chat")
    return `${report.name} is ${kinds[report.kind] ?? "not a chat model"}, and CavCode works with chat models. You can add it in CavChat.`
  if (!report.capabilities?.tools)
    return `${report.name} cannot call tools, which CavCode needs to read and change files. You can add it in CavChat to chat with it.`
  return undefined
}

function sentence(text: string) {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

/** What to know before installing: the runtime's notes, and a model larger than this computer's memory. */
export function warnings(report: LinkReport, ram = ramGb()) {
  const out = [...(report.notes ?? [])].map(sentence)
  if (report.checked === false) out.push("It could not be checked beforehand: it is checked once downloaded.")
  const size = report.installed_bytes ?? report.size_bytes
  if (size && size / 1024 ** 3 > ram)
    out.push(`It takes ${formatBytes(size)}, more than this computer's memory: it may be very slow or not load.`)
  if (typeof report.bytes_free === "number" && report.bytes_needed && report.bytes_needed > report.bytes_free)
    out.push(
      `Installing it needs ${formatBytes(report.bytes_needed)} free, and ${formatBytes(report.bytes_free)} is free.`,
    )
  return out
}

/** "downloads 2.5 GB · 40k context · images · Apache-2.0 · from Hugging Face". */
export function summary(report: LinkReport) {
  return [
    report.size_bytes ? `downloads ${formatBytes(report.size_bytes)}` : "",
    report.context_length ? `${Math.round(report.context_length / 1024)}k context` : "",
    report.capabilities?.vision ? "images" : "",
    report.license ? `licence ${report.license}` : "no licence named",
    `from ${report.repo ?? host(report.url)}`,
  ]
    .filter(Boolean)
    .join(" · ")
}

export function host(url: string) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** The catalog entry CavCode shows for a model installed from a link; undefined for the catalog's own models. */
export function entryOf(model: InstalledModel): CatalogModel | undefined {
  if (!model.link) return undefined
  const { capabilities } = model
  return {
    id: model.id,
    name: model.name ?? model.id,
    kind: model.kind,
    products: model.products ?? ["chat", "code"],
    publisher: model.link.publisher,
    size_bytes: model.size_bytes,
    context_length: model.context_length,
    ...(capabilities && !Array.isArray(capabilities)
      ? { capabilities: capabilities as CatalogModel["capabilities"] }
      : {}),
    installed: true,
    link: model.link,
  }
}

/** A link that could not be read, in plain words. */
export function explain(error: unknown) {
  const code = error instanceof MeshError ? error.code : undefined
  const message = error instanceof Error ? error.message : String(error)
  const said = sentence(message.replace(/^(?:[a-z ]+: )?(?:MESH-E-[A-Z-]+: )?/, "") || "The link could not be read")
  switch (code) {
    case "links_unsupported":
      return "The model runtime in use is an older one, started by another app. Close CavChat, then try again."
    case "MESH-E-SOURCE-UNREACHABLE":
      return `Could not reach that address. Check the connection, then try again.`
    case "MESH-E-SOURCE-GONE":
      return `There is nothing at that address, or it is private: ${said}`
    case "MESH-E-SOURCE-DENIED":
      return "That model is private, or its page asks to accept its terms first, so CavCode cannot read it."
    case "MESH-E-UNSUPPORTED":
      return `This link is not supported: ${said}`
    case "invalid_request":
      return `This is not a link to a model: ${said} It can be of ${accepts}.`
    default:
      return said
  }
}

export * as MeshLinks from "./links"
