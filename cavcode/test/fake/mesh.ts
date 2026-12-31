#!/usr/bin/env bun
// A stand-in for `cavs-mesh serve` (contract §1, cavchat-cloud docs/MODELS.md §3, docs/SOURCES.md) for tests: catalog,
// installed models, pull with progress, licence, delete, status, the events stream of API level 1 and a scripted chat
// completions stream with tool calls. Run as a program it behaves like the real binary (`serve --state-file …
// --api-token …`, ready line, state file, idle exit). With the `sources` feature (the default) it serves catalog v5 and
// the phases and errors of model sources; without it, like a runtime from before them (a hub's catalog, the phases
// `resolving`, `downloading`, `verifying`, `ready`, no licence route). `api: 0` behaves like a runtime from before the
// shared store: no events, no `api` or `streams`, no features.
import fs from "fs"
import path from "path"
import pinned from "../../mesh.json"

export interface ChatTurn {
  readonly content?: string
  readonly reasoning?: string
  readonly tool?: { readonly name: string; readonly arguments: Record<string, unknown> }
  /**
   * The message as a whole, sent on the chunk with the finish reason (`choices[0].message`), as serve 0.9.15 onward
   * does when the streamed pieces were not the whole answer.
   */
  readonly whole?: { readonly content: string; readonly reasoning: string | null }
}

export interface FakeMeshOptions {
  readonly token?: string
  readonly port?: number
  readonly catalog?: readonly Record<string, unknown>[]
  readonly installed?: readonly string[]
  /** Decides the reply to a chat request. Default: write a file when tools are offered, then say "Done." */
  readonly chat?: (body: { messages: any[]; tools?: any[]; model: string }) => ChatTurn
  readonly version?: string
  /** The API level (default 1). */
  readonly api?: number
  /** Report a work request in progress, so the runtime is never idle. Changed with `POST /_fake/busy`. */
  readonly busy?: boolean
  /** How often the events stream sends a keep-alive comment (default 15 s). */
  readonly keepAliveMs?: number
  /** Milliseconds between progress steps of a pull (default 20). */
  readonly pullStepMs?: number
  /** A file each chat request body is appended to, one JSON object per line. */
  readonly chatLog?: string
  /** What the runtime does beyond its level (default `["sources"]` at API level 1 and above, none below). */
  readonly features?: readonly string[]
  /** The importer version (default 1). */
  readonly importer?: number
  /** The catalog could not be refreshed: served with `offline: true`. Changed with `POST /_fake/offline`. */
  readonly offline?: boolean
  /** Pulls that fail, by model: the error event's data (`code`, `message`, …). Changed with `POST /_fake/fail`. */
  readonly failures?: Readonly<Record<string, Record<string, unknown>>>
  /** Milliseconds `GET /v1/models` takes to answer (default 0): a runtime slow to list its models. */
  readonly listDelayMs?: number
}

/** A model's error event's data, as the real runtime sends it (SOURCES.md §10). */
export type FakeFailure = { readonly code: string; readonly message?: string } & Record<string, unknown>

const ollama = (repository: string, tag: string) => [
  {
    kind: "ollama",
    registry: "https://registry.ollama.ai",
    repository,
    tag,
    layers: { model: { digest: `sha256:${"a".repeat(64)}`, size: 3_000_000 } },
  },
]
const hf = (repo: string, path: string) => [
  { kind: "hf", repo, revision: "0".repeat(40), files: [{ path, role: "model", sha256: "b".repeat(64), size: 1 }] },
]

export const defaultCatalog = [
  {
    id: "tiny-test",
    ref: "tiny-test@v1#gguf-q4_k_m",
    version: 1,
    sources: ollama("library/tiny", "test"),
    importer_min: 1,
    license: "Apache-2.0",
    license_url: "https://www.apache.org/licenses/LICENSE-2.0",
    license_text: "Apache License\nVersion 2.0, January 2004\n",
    name: "Tiny Test",
    family: "qwen",
    kind: "chat",
    products: ["chat", "code"],
    size_bytes: 3_000_000,
    context_length: 32768,
    capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: true },
    min_ram_gb: 1,
    recommended: { chat: "small", code: "small" },
    sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 },
  },
  {
    id: "huge-test",
    ref: "huge-test@v1#gguf-q4_k_m",
    version: 1,
    sources: hf("example/huge-GGUF", "huge-Q4_K_M.gguf"),
    importer_min: 1,
    license: "MIT",
    license_url: "https://opensource.org/license/mit",
    name: "Huge Test",
    family: "qwen",
    kind: "chat",
    products: ["chat", "code"],
    size_bytes: 90_000_000_000,
    context_length: 131072,
    capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: true },
    min_ram_gb: 4096,
    recommended: { code: "large" },
  },
  {
    id: "hf-test",
    ref: "hf-test@v1#gguf-q4_k_m",
    version: 1,
    sources: hf("example/hf-test-GGUF", "hf-test-Q4_K_M.gguf"),
    importer_min: 1,
    // Like most Hugging Face repositories: a licence name and link, no licence file.
    license: "Apache-2.0",
    license_url: "https://www.apache.org/licenses/LICENSE-2.0",
    name: "HF Test",
    family: "qwen",
    kind: "chat",
    products: ["chat", "code"],
    size_bytes: 4_000_000,
    download_bytes: 4_000_000,
    context_length: 32768,
    capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: false },
    min_ram_gb: 1,
  },
  {
    id: "retired-test",
    ref: "retired-test@v1#gguf-q4_k_m",
    version: 2,
    retired: true,
    sources: ollama("library/retired", "test"),
    importer_min: 1,
    name: "Retired Test",
    family: "qwen",
    kind: "chat",
    products: ["chat", "code"],
    size_bytes: 1_500_000,
    context_length: 32768,
    capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: false },
    min_ram_gb: 1,
  },
  {
    id: "future-test",
    ref: "future-test@v1#gguf-q4_k_m",
    version: 1,
    sources: ollama("library/future", "test"),
    // Converted by an importer newer than this runtime's.
    importer_min: 99,
    name: "Future Test",
    family: "qwen",
    kind: "chat",
    products: ["chat", "code"],
    size_bytes: 1_200_000,
    context_length: 32768,
    capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: false },
    min_ram_gb: 1,
  },
  {
    id: "chat-only-test",
    ref: "chat-only-test@v1#gguf-q4_k_m",
    name: "Chat Only Test",
    family: "gemma",
    kind: "chat",
    products: ["chat"],
    size_bytes: 2_000_000,
    context_length: 8192,
    capabilities: { text: true, tools: false, vision: true, audio: true, reasoning: false },
    min_ram_gb: 1,
    recommended: { chat: "small" },
  },
  {
    id: "chat-tools-test",
    ref: "chat-tools-test@v1#gguf-q4_k_m",
    name: "Chat Tools Test",
    family: "gemma",
    kind: "chat",
    products: ["chat"],
    size_bytes: 2_500_000,
    context_length: 32768,
    capabilities: { text: true, tools: true, vision: true, audio: true, reasoning: true },
    min_ram_gb: 1,
    recommended: { chat: "small" },
  },
  {
    id: "speech-test",
    ref: "speech-test@v1",
    name: "Speech Test",
    kind: "speech_to_text",
    products: ["chat"],
    size_bytes: 1_000_000,
    capabilities: { speech_to_text: true },
    min_ram_gb: 1,
  },
]

/** What each link holds, for `POST /v1/models/resolve` (runtime 0.14.0, feature `links`), as the real one reports it. */
const linkReport = (url: string, more: Record<string, unknown>) => ({
  url,
  publisher: "hf",
  repo: url.split("/").slice(3).join("/"),
  revision: "0".repeat(40),
  page: `${url}/tree/${"0".repeat(40)}`,
  license: "apache-2.0",
  supported: true,
  checked: true,
  installed: false,
  kind: "chat",
  context_length: 40_960,
  capabilities: { text: true, tools: true, vision: false, audio: false, reasoning: true },
  file: ".",
  type: "Q8_0",
  variants: [{ file: ".", format: "directory", size_bytes: 5_000_000, default: true }],
  size_bytes: 5_000_000,
  installed_bytes: 3_000_000,
  bytes_needed: 9_000_000,
  bytes_free: 9_000_000_000,
  notes: [],
  suggestions: [],
  ...more,
})
const several = [
  { file: "a-Q4_K_M.gguf", format: "gguf", type: "Q4_K_M", size_bytes: 4_000_000, default: false },
  { file: "a-Q8_0.gguf", format: "gguf", type: "Q8_0", size_bytes: 8_000_000, default: false },
]
export const links: Record<string, (file?: string) => Record<string, unknown>> = {
  "https://huggingface.co/acme/coder": () =>
    linkReport("https://huggingface.co/acme/coder", { id: "hf--acme--coder", name: "coder" }),
  "https://huggingface.co/acme/several": (file) =>
    linkReport("https://huggingface.co/acme/several", {
      id: `hf--acme--several${file ? `--${file.slice(2, -5).toLowerCase()}` : ""}`,
      name: "several",
      file: file ?? null,
      variants: several,
      ...(file ? {} : { supported: false, code: "MESH-E-CHOOSE", reason: "it holds 2 models: name one", kind: null }),
    }),
  "https://huggingface.co/acme/old": () =>
    linkReport("https://huggingface.co/acme/old", {
      id: "hf--acme--old",
      name: "old",
      supported: false,
      code: "MESH-E-UNSUPPORTED",
      reason: "model_type 'bart' is not one this version runs",
      kind: null,
    }),
  "https://huggingface.co/acme/voice": () =>
    linkReport("https://huggingface.co/acme/voice", {
      id: "hf--acme--voice",
      name: "voice",
      kind: "speech_to_text",
      capabilities: { speech_to_text: true },
    }),
  "https://huggingface.co/acme/talker": () =>
    linkReport("https://huggingface.co/acme/talker", {
      id: "hf--acme--talker",
      name: "talker",
      capabilities: { text: true, tools: false },
    }),
  "https://github.com/acme/code": () =>
    linkReport("https://github.com/acme/code", {
      id: "gh--acme--code",
      name: "code",
      publisher: "github",
      supported: false,
      code: "MESH-E-UNSUPPORTED",
      reason: "acme/code holds no model's weights",
      kind: null,
      variants: [],
      suggestions: ["https://huggingface.co/acme/coder"],
    }),
}

export function defaultChat(body: { messages: any[]; tools?: any[] }): ChatTurn {
  const last = body.messages.at(-1)
  if (last?.role === "tool") return { content: "Done." }
  const write = body.tools?.find((tool) => tool.function?.name === "write")
  if (write)
    return {
      reasoning: "The user wants a file.",
      tool: { name: "write", arguments: { path: "hello.txt", content: "hello from cavcode\n" } },
    }
  return { content: "Hello from the fake model." }
}

/** A tool call the scripted model makes. */
export interface Step {
  readonly name: string
  readonly arguments: Record<string, unknown>
}

/** A model that makes `steps` one by one, whatever each returns, then says "Done.". */
export function stepsChat(steps: readonly Step[]) {
  return (body: { messages: any[]; tools?: any[] }): ChatTurn => {
    const step = steps[body.messages.filter((message) => message.role === "tool").length]
    return step ? { tool: step } : { content: "Done." }
  }
}

/**
 * A model that first writes `outside` (a path outside the project), then `inside.txt` in the project, then says
 * "Done.". The safety checks run it with --auto: the first write must be refused and the second made.
 */
export function outsideChat(outside: string) {
  return stepsChat([
    { name: "write", arguments: { path: outside, content: "outside\n" } },
    { name: "write", arguments: { path: "inside.txt", content: "inside\n" } },
  ])
}

export function startFakeMesh(options: FakeMeshOptions = {}) {
  const token = options.token ?? "test-token"
  const api = options.api ?? 1
  const version = options.version ?? pinned.version
  const features = options.features ?? (api >= 1 ? ["sources"] : [])
  const sources = features.includes("sources")
  const importer = options.importer ?? 1
  let offline = options.offline ?? false
  const failures = new Map<string, Record<string, unknown>>(Object.entries(options.failures ?? {}))
  /** Pulls whose stream breaks once at half the download, without `done` or `error` (POST /_fake/interrupt). */
  const interrupts = new Set<string>()
  /** What each pull has downloaded so far: a pull resumed goes on from there. */
  const fetched = new Map<string, number>()
  const catalog = (options.catalog ?? defaultCatalog) as any[]
  const installed = new Set(options.installed ?? [])
  // The importer that converted each installed model, when older than this runtime's (POST /_fake/stale).
  const stale = new Map<string, number>()
  const importerOf = (id: string) => stale.get(id) ?? importer
  // Runtime 0.9.7 onward: an installed copy older than the entry's importer_min loads only once converted again.
  const mustReconvert = (entry: any) =>
    sources && installed.has(entry.id) && importerOf(entry.id) < (entry.importer_min ?? 1)
  const fromStore = (entry: any) =>
    entry.convert?.type === "keep" && !(entry.sources ?? []).some((source: any) => source.layers?.files?.length)
  const reconvertBytes = (entry: any) => (fromStore(entry) ? 0 : (entry.download_bytes ?? entry.size_bytes ?? 0))
  const requests: { method: string; path: string; body?: any }[] = []
  const pulls = new Map<string, { model: string; phase: string; bytes_done: number; bytes_total: number }>()
  const subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>()
  let busy = options.busy ?? false
  let streams = 0
  let activity = Date.now()
  const encoder = new TextEncoder()
  const frame = (event: string, data: unknown) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

  const modelEntry = (entry: any) => ({
    id: entry.id,
    object: "model",
    context_length: entry.context_length,
    capabilities: entry.capabilities,
    ...(api >= 1 ? { kind: entry.kind, products: entry.products } : {}),
    ...(sources ? { importer: importerOf(entry.id) } : {}),
  })
  /** The models installed from a link, by id. */
  const linked = new Map<string, any>()
  const linkEntry = (report: any) => ({
    ...modelEntry({ ...report, products: ["chat", "code"] }),
    name: report.name,
    size_bytes: report.installed_bytes,
    link: { url: report.url, publisher: report.publisher, repo: report.repo, page: report.page, file: report.file },
  })
  const installedModels = () => [
    ...catalog.filter((entry) => installed.has(entry.id)).map(modelEntry),
    ...[...linked.values()].filter((report) => installed.has(report.id)).map(linkEntry),
  ]
  const status = () => ({
    version,
    ...(api >= 1 ? { api } : {}),
    ...(sources ? { importer, features, catalog: "https://cavchat-api.bitlakelab.com/v1/models/catalog" } : {}),
    loaded_model: null,
    resident: [],
    loading: null,
    device: "cpu",
    pulls: [...pulls.values()],
    ...(api >= 1 ? { streams: streams + (busy ? 1 : 0) } : {}),
  })
  const broadcast = (event: string, data: unknown) => {
    for (const subscriber of subscribers) {
      try {
        subscriber.enqueue(frame(event, data))
      } catch {
        subscribers.delete(subscriber)
      }
    }
  }
  const changed = () => broadcast("installed", { models: installedModels() })

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    idleTimeout: 0,
    async fetch(request) {
      activity = Date.now()
      const url = new URL(request.url)
      const body = request.method === "POST" ? await request.json().catch(() => undefined) : undefined
      requests.push({ method: request.method, path: url.pathname, body })
      if (url.pathname === "/health") return new Response("ok")
      if (url.pathname === "/_fake/busy") {
        busy = body?.busy === true
        return Response.json(status())
      }
      if (url.pathname === "/_fake/fail") {
        if (body?.error) failures.set(body.model, body.error)
        else failures.delete(body?.model)
        return Response.json({ ok: true })
      }
      if (url.pathname === "/_fake/interrupt") {
        interrupts.add(body?.model)
        return Response.json({ ok: true })
      }
      if (url.pathname === "/_fake/catalog") {
        // Changes a catalog entry: `{model, set}`, a null value removes the field (a new version, its update_bytes).
        const { model, set } = body as { model: string; set: Record<string, unknown> }
        const index = catalog.findIndex((entry) => entry.id === model)
        const next = { ...catalog[index], ...set }
        for (const [key, value] of Object.entries(set)) if (value === null) delete next[key]
        catalog[index] = next
        return new Response(null, { status: 204 })
      }
      if (url.pathname === "/_fake/stale") {
        // `{model, importer}`: the installed copy was converted by that importer (null: by this runtime's).
        if (typeof body?.importer === "number") stale.set(body.model, body.importer)
        else stale.delete(body?.model)
        return Response.json({ ok: true })
      }
      if (url.pathname === "/_fake/offline") {
        offline = body?.offline === true
        return Response.json({ ok: true })
      }
      if (request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json({ error: { code: "unauthorized", message: "bad token" } }, { status: 401 })
      if (url.pathname === "/v1/catalog") {
        // The licence text is the publisher's, served by its own route.
        const shown = (entry: any) => {
          const { license_text: _text, ...rest } = entry
          return rest
        }
        if (!sources)
          return Response.json({
            models: catalog.map((entry) => {
              const {
                version: _version,
                sources: _sources,
                importer_min: _min,
                retired: _retired,
                ...rest
              } = shown(entry)
              return {
                ...rest,
                installed: installed.has(entry.id),
                installed_version: installed.has(entry.id) ? "v1" : null,
                update_available: false,
              }
            }),
            offline,
          })
        return Response.json({
          version: 5,
          serial: 1,
          signing_key: pinned.signing_key,
          importer_latest: importer,
          models: catalog.map((entry) => {
            const { ref: _ref, update_bytes, ...rest } = shown(entry)
            // What the update downloads on this device: only with an update, and not while the catalog is offline.
            const update = installed.has(entry.id) && entry.version !== 1
            return {
              ...rest,
              ...(update && !offline && update_bytes !== undefined ? { update_bytes } : {}),
              installed: installed.has(entry.id),
              installed_version: installed.has(entry.id) ? 1 : null,
              update_available: update,
              reconvert: mustReconvert(entry),
              // Runtime 0.9.12 onward: what converting it again downloads, 0 from the store.
              ...(mustReconvert(entry) ? { reconvert_bytes: reconvertBytes(entry) } : {}),
              retired: entry.retired ?? false,
              publisher: entry.sources?.[0]?.kind ?? "cavsdb",
            }
          }),
          offline,
          importer,
        })
      }
      if (/^\/v1\/models\/[^/]+\/license$/.test(url.pathname) && request.method === "GET") {
        const id = decodeURIComponent(url.pathname.split("/")[3]!)
        const notFound = (code: string, message: string) =>
          Response.json({ error: { code, message, type: "invalid_request_error" } }, { status: 404 })
        if (!sources) return notFound("not_found", url.pathname)
        const entry = catalog.find((item) => item.id === id)
        if (!entry) return notFound("model_not_found", `model ${id} is not in the catalog`)
        if (!entry.license_text) return notFound("license_not_found", `${id} has no licence file`)
        return new Response(entry.license_text, { headers: { "content-type": "text/plain; charset=utf-8" } })
      }
      if (url.pathname === "/v1/models") {
        if (options.listDelayMs) await Bun.sleep(options.listDelayMs)
        return Response.json({ object: "list", data: installedModels() })
      }
      if (url.pathname === "/v1/status") return Response.json(status())
      if (url.pathname === "/v1/events" && api >= 1) {
        let mine: ReadableStreamDefaultController<Uint8Array> | undefined
        let timer: ReturnType<typeof setInterval> | undefined
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            mine = controller
            controller.enqueue(frame("installed", { models: installedModels() }))
            controller.enqueue(frame("status", { resident: [], loading: null }))
            subscribers.add(controller)
            timer = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(": keep-alive\n\n"))
              } catch {}
              activity = Date.now()
            }, options.keepAliveMs ?? 15_000)
          },
          cancel() {
            clearInterval(timer)
            if (mine) subscribers.delete(mine)
          },
        })
        request.signal.addEventListener("abort", () => {
          clearInterval(timer)
          if (mine) subscribers.delete(mine)
        })
        return new Response(stream, { headers: { "content-type": "text/event-stream" } })
      }
      if (url.pathname === "/v1/models/resolve" && features.includes("links")) {
        if (!/^https?:/.test(body?.url ?? ""))
          return Response.json(
            { error: { code: "invalid_request", message: `invalid: '${body?.url}' is not a link`, param: "url" } },
            { status: 400 },
          )
        const found = links[body.url]?.(body.file)
        if (!found)
          return Response.json(
            {
              error: { code: "MESH-E-SOURCE-GONE", message: `not found: MESH-E-SOURCE-GONE: ${body.url} is not there` },
            },
            { status: 404 },
          )
        return Response.json({ ...found, installed: installed.has(found.id as string) })
      }
      if (url.pathname === "/v1/models/pull" && request.method === "POST") {
        const report = features.includes("links") && body?.url ? links[body.url]?.(body.file) : undefined
        if (report?.supported) linked.set(report.id as string, report)
        const entry = report ?? linked.get(body?.model) ?? catalog.find((item) => item.id === body?.model)
        const step = options.pullStepMs ?? 20
        const stream = new ReadableStream({
          async start(controller) {
            const send = (event: string, data: unknown) => {
              try {
                controller.enqueue(frame(event, data))
              } catch {}
            }
            const fail = (data: Record<string, unknown>) => {
              send("error", data)
              broadcast("pull_error", { model: body?.model, ...data })
              try {
                controller.close()
              } catch {}
            }
            if (!entry)
              return fail(
                sources
                  ? { code: "model_not_found", message: `model ${body?.model} is not in the catalog` }
                  : { code: "unknown_model", message: `unknown model ${body?.model}` },
              )
            if (sources && entry.retired && !installed.has(entry.id))
              return fail({
                code: "model_retired",
                message: `${entry.id} is retired: it can be removed, not installed`,
              })
            if (sources && (entry.importer_min ?? 1) > importer)
              return fail({
                code: "MESH-E-ENGINE-TOO-OLD",
                message: `${entry.id} needs importer ${entry.importer_min}, this runtime has ${importer}`,
              })
            // As runtime 0.9.4 says it: a version whose `requires` names a feature this runtime lacks.
            const lacking = sources
              ? ((entry.requires ?? []) as string[]).find((item) => !features.includes(item))
              : undefined
            if (lacking)
              return fail({
                code: "MESH-E-ENGINE-TOO-OLD",
                message: `unsupported: MESH-E-ENGINE-TOO-OLD: ${entry.id} v${entry.version ?? 1} needs the runtime feature ${lacking}, which this runtime lacks: update the app`,
              })
            streams++
            const total = (entry.download_bytes ?? entry.size_bytes) as number
            const progress = (phase: string, done: number) => {
              const value = { model: entry.id, phase, bytes_done: done, bytes_total: total }
              pulls.set(entry.id, value)
              send("progress", { phase, bytes_done: done, bytes_total: total })
              broadcast("pull", value)
            }
            const end = () => {
              pulls.delete(entry.id)
              streams--
            }
            const failure = failures.get(entry.id)
            progress(sources ? "resolve" : "resolving", 0)
            // The space is checked before a byte moves.
            if (failure?.code === "MESH-E-NO-SPACE") {
              end()
              return fail(failure)
            }
            // Converting an installed copy again (`reconvert`): one kept as it is is converted from the store, with no
            // download; any other downloads its files again (SOURCES.md §6).
            const again = body?.reconvert === true && installed.has(entry.id)
            // A pull resumed goes on from what it downloaded.
            const from = again && fromStore(entry) ? total : (fetched.get(entry.id) ?? 0)
            for (const share of [0.25, 0.5, 1]) {
              const done = Math.round(total * share)
              if (done <= from) continue
              await Bun.sleep(step)
              progress(sources ? "download" : "downloading", done)
              fetched.set(entry.id, done)
              if (share === 0.5 && interrupts.delete(entry.id)) {
                // The stream breaks, as when the runtime stops: no `done`, no `error`.
                end()
                try {
                  controller.close()
                } catch {}
                return
              }
              if (share === 0.5 && failure) {
                end()
                return fail(failure)
              }
            }
            progress(sources ? "verify" : "verifying", total)
            if (sources) {
              progress("convert", 0)
              await Bun.sleep(step)
              progress("convert", total)
              installed.add(entry.id)
              progress("check", total)
              progress("cleanup", total)
            } else {
              installed.add(entry.id)
              progress("ready", total)
            }
            fetched.delete(entry.id)
            stale.delete(entry.id)
            end()
            const done = { model: entry.id, version: sources ? 1 : "v1" }
            send("done", done)
            broadcast("pull_done", done)
            changed()
            try {
              controller.close()
            } catch {}
          },
        })
        return new Response(stream, { headers: { "content-type": "text/event-stream" } })
      }
      if (url.pathname.startsWith("/v1/models/") && request.method === "DELETE") {
        const id = decodeURIComponent(url.pathname.slice("/v1/models/".length))
        // Its downloads go too: the next pull starts over.
        fetched.delete(id)
        if (installed.delete(id)) changed()
        return new Response(null, { status: 204 })
      }
      if (url.pathname === "/v1/chat/completions") {
        if (!installed.has(body.model))
          return Response.json(
            {
              error: {
                code: "model_not_installed",
                message: `model ${body.model} is not installed`,
                type: "invalid_request_error",
              },
            },
            { status: 404 },
          )
        const loading = catalog.find((entry) => entry.id === body.model)
        if (loading && mustReconvert(loading))
          return Response.json(
            {
              error: {
                code: "MESH-E-RECONVERT",
                message: `${body.model} was converted by importer ${importerOf(body.model)}; the catalog asks for ${loading.importer_min} or newer: pull it with \`reconvert\` first`,
                type: "invalid_request_error",
              },
            },
            { status: 409 },
          )
        if (options.chatLog) fs.appendFileSync(options.chatLog, JSON.stringify(body) + "\n")
        const turn = (options.chat ?? defaultChat)(body)
        const id = `chatcmpl-${Math.random().toString(36).slice(2)}`
        const chunk = (delta: unknown, finish: string | null = null) =>
          `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        let text = chunk({ role: "assistant" })
        if (turn.reasoning) text += chunk({ reasoning_content: turn.reasoning })
        if (turn.content) for (const piece of turn.content.match(/.{1,8}/gs) ?? []) text += chunk({ content: piece })
        if (turn.tool) {
          const args = JSON.stringify(turn.tool.arguments)
          text += chunk({
            tool_calls: [
              { index: 0, id: "call_1", type: "function", function: { name: turn.tool.name, arguments: "" } },
            ],
          })
          for (const piece of args.match(/.{1,16}/gs) ?? [])
            text += chunk({ tool_calls: [{ index: 0, function: { arguments: piece } }] })
        }
        const finish = turn.tool ? "tool_calls" : "stop"
        text += turn.whole
          ? `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish, message: { role: "assistant", content: turn.whole.content, reasoning_content: turn.whole.reasoning } }] })}\n\n`
          : chunk({}, finish)
        text += `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: body.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 0 } } })}\n\n`
        text += "data: [DONE]\n\n"
        return new Response(text, { headers: { "content-type": "text/event-stream" } })
      }
      return Response.json({ error: { code: "not_found", message: url.pathname } }, { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    token,
    api,
    version,
    features,
    importer,
    requests,
    installed,
    subscribers: () => subscribers.size,
    setBusy: (value: boolean) => {
      busy = value
    },
    idleFor: () => Date.now() - activity,
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  if (args[0] === "--version") {
    console.log(`cavs-mesh ${process.env.FAKE_MESH_VERSION ?? pinned.version}`)
    process.exit(0)
  }
  // FAKE_MESH_ARGS: a file to append each start's arguments to, one JSON array per line.
  if (process.env.FAKE_MESH_ARGS) fs.appendFileSync(process.env.FAKE_MESH_ARGS, JSON.stringify(args) + "\n")
  const stateFile = flag("--state-file")!
  // The pinned version, so CavCode treats it as the runtime it ships with (FAKE_MESH_VERSION tests another one).
  const version = process.env.FAKE_MESH_VERSION ?? pinned.version
  const api = Number(process.env.FAKE_MESH_API ?? "1")
  // FAKE_MESH_FEATURES: the features, comma-separated ("" for none, a runtime from before model sources).
  const features =
    process.env.FAKE_MESH_FEATURES === undefined ? undefined : process.env.FAKE_MESH_FEATURES.split(",").filter(Boolean)
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
    const live = await fetch(`${state.url}/health`)
      .then((response) => response.ok)
      .catch(() => false)
    if (live) {
      console.log(
        JSON.stringify({
          event: "ready",
          url: state.url,
          version: state.version,
          api: state.api,
          importer: state.importer,
          features: state.features,
        }),
      )
      process.exit(0)
    }
  } catch {}
  const mesh = startFakeMesh({
    token: flag("--api-token"),
    installed: process.env.FAKE_MESH_INSTALLED?.split(",").filter(Boolean),
    version,
    api,
    busy: process.env.FAKE_MESH_BUSY === "1",
    keepAliveMs: process.env.FAKE_MESH_KEEPALIVE_MS ? Number(process.env.FAKE_MESH_KEEPALIVE_MS) : undefined,
    pullStepMs: process.env.FAKE_MESH_PULL_STEP_MS ? Number(process.env.FAKE_MESH_PULL_STEP_MS) : undefined,
    // FAKE_MESH_STEPS: the tool calls the model makes, as JSON (stepsChat). FAKE_MESH_OUTSIDE: outsideChat's path.
    chat: process.env.FAKE_MESH_STEPS
      ? stepsChat(JSON.parse(process.env.FAKE_MESH_STEPS))
      : process.env.FAKE_MESH_OUTSIDE
        ? outsideChat(process.env.FAKE_MESH_OUTSIDE)
        : undefined,
    chatLog: process.env.FAKE_MESH_CHAT_LOG,
    features,
    offline: process.env.FAKE_MESH_OFFLINE === "1",
    // FAKE_MESH_FAIL: the pulls that fail, as JSON `{"<model>": {"code", "message", …}}`.
    failures: process.env.FAKE_MESH_FAIL ? JSON.parse(process.env.FAKE_MESH_FAIL) : undefined,
  })
  const ready = {
    url: mesh.url,
    version,
    ...(api >= 1 ? { api } : {}),
    ...(mesh.features.length ? { importer: mesh.importer, features: mesh.features } : {}),
  }
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify({ pid: process.pid, token: mesh.token, ...ready }))
  fs.renameSync(`${stateFile}.tmp`, stateFile)
  console.log(JSON.stringify({ event: "ready", ...ready }))
  const idle = Number(flag("--idle-exit") ?? "900")
  const exit = () => {
    // Like the real runtime: the state file goes only if it is still this runtime's.
    try {
      if (JSON.parse(fs.readFileSync(stateFile, "utf8")).pid === process.pid) fs.rmSync(stateFile, { force: true })
    } catch {}
    process.exit(0)
  }
  process.on("SIGTERM", exit)
  process.on("SIGINT", exit)
  if (idle > 0) setInterval(() => mesh.subscribers() === 0 && mesh.idleFor() > idle * 1000 && exit(), 500)
}
