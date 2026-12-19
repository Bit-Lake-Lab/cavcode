#!/usr/bin/env bun
// A stand-in for `cavs-mesh serve` (contract §1, cavchat-cloud docs/MODELS.md §3) for tests: catalog, installed models,
// pull with progress, delete, status, the events stream of API level 1 and a scripted chat completions stream with tool
// calls. Run as a program it behaves like the real binary (`serve --state-file … --api-token …`, ready line, state file,
// idle exit). `api: 0` behaves like a runtime from before the shared store: no events, no `api` or `streams`.
import fs from "fs"
import path from "path"
import pinned from "../../mesh.json"

export interface ChatTurn {
  readonly content?: string
  readonly reasoning?: string
  readonly tool?: { readonly name: string; readonly arguments: Record<string, unknown> }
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
}

export const defaultCatalog = [
  {
    id: "tiny-test",
    ref: "tiny-test@v1#gguf-q4_k_m",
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
  const catalog = (options.catalog ?? defaultCatalog) as any[]
  const installed = new Set(options.installed ?? [])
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
  })
  const installedModels = () => catalog.filter((entry) => installed.has(entry.id)).map(modelEntry)
  const status = () => ({
    version,
    ...(api >= 1 ? { api } : {}),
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
      if (request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json({ error: { code: "unauthorized", message: "bad token" } }, { status: 401 })
      if (url.pathname === "/v1/catalog")
        return Response.json({
          models: catalog.map((entry) => ({
            ...entry,
            installed: installed.has(entry.id),
            installed_version: installed.has(entry.id) ? "v1" : null,
            update_available: false,
          })),
        })
      if (url.pathname === "/v1/models") return Response.json({ object: "list", data: installedModels() })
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
      if (url.pathname === "/v1/models/pull" && request.method === "POST") {
        const entry = catalog.find((item) => item.id === body?.model)
        const step = options.pullStepMs ?? 20
        const stream = new ReadableStream({
          async start(controller) {
            const send = (event: string, data: unknown) => {
              try {
                controller.enqueue(frame(event, data))
              } catch {}
            }
            if (!entry) {
              send("error", { code: "unknown_model", message: `unknown model ${body?.model}` })
              return controller.close()
            }
            streams++
            const total = entry.size_bytes as number
            const progress = (phase: string, done: number) => {
              const value = { model: entry.id, phase, bytes_done: done, bytes_total: total }
              pulls.set(entry.id, value)
              send("progress", { phase, bytes_done: done, bytes_total: total })
              broadcast("pull", value)
            }
            progress("resolving", 0)
            for (const share of [0.25, 0.5, 1]) {
              await Bun.sleep(step)
              progress("downloading", Math.round(total * share))
            }
            progress("verifying", total)
            installed.add(entry.id)
            progress("ready", total)
            pulls.delete(entry.id)
            streams--
            send("done", { model: entry.id, version: "v1" })
            broadcast("pull_done", { model: entry.id, version: "v1" })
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
        text += chunk({}, turn.tool ? "tool_calls" : "stop")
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
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
    const live = await fetch(`${state.url}/health`)
      .then((response) => response.ok)
      .catch(() => false)
    if (live) {
      console.log(JSON.stringify({ event: "ready", url: state.url, version: state.version, api: state.api }))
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
  })
  const ready = { url: mesh.url, version, ...(api >= 1 ? { api } : {}) }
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
