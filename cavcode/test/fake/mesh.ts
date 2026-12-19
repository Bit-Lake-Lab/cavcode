#!/usr/bin/env bun
// A stand-in for `cavs-mesh serve` (contract §1) for tests: catalog, installed models, pull with progress, delete,
// status and a scripted chat completions stream with tool calls. Run as a program it behaves like the real binary
// (`serve --state-file … --api-token …`, ready line, state file, idle exit).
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
}

export const defaultCatalog = [
  {
    id: "tiny-test",
    ref: "tiny-test@v1#gguf-q4_k_m",
    name: "Tiny Test",
    family: "qwen",
    size_bytes: 3_000_000,
    context_length: 32768,
    capabilities: { tools: true, vision: false, reasoning: true },
    min_ram_gb: 1,
    recommended: "small",
    sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 },
  },
  {
    id: "huge-test",
    ref: "huge-test@v1#gguf-q4_k_m",
    name: "Huge Test",
    family: "qwen",
    size_bytes: 90_000_000_000,
    context_length: 131072,
    capabilities: { tools: true, vision: false, reasoning: true },
    min_ram_gb: 4096,
    recommended: "large",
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

export function startFakeMesh(options: FakeMeshOptions = {}) {
  const token = options.token ?? "test-token"
  const catalog = (options.catalog ?? defaultCatalog) as any[]
  const installed = new Set(options.installed ?? [])
  const requests: { method: string; path: string; body?: any }[] = []
  let activity = Date.now()
  const encoder = new TextEncoder()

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
      if (url.pathname === "/v1/models")
        return Response.json({
          object: "list",
          data: catalog
            .filter((entry) => installed.has(entry.id))
            .map((entry) => ({
              id: entry.id,
              object: "model",
              context_length: entry.context_length,
              capabilities: entry.capabilities,
            })),
        })
      if (url.pathname === "/v1/status") return Response.json({ loaded_model: null, device: "cpu", pulls: [] })
      if (url.pathname === "/v1/models/pull" && request.method === "POST") {
        const entry = catalog.find((item) => item.id === body?.model)
        const stream = new ReadableStream({
          async start(controller) {
            const send = (event: string, data: unknown) =>
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
            if (!entry) {
              send("error", { code: "unknown_model", message: `unknown model ${body?.model}` })
              return controller.close()
            }
            const total = entry.size_bytes as number
            send("progress", { phase: "resolving", bytes_done: 0, bytes_total: total })
            for (const share of [0.25, 0.5, 1]) {
              await Bun.sleep(20)
              send("progress", { phase: "downloading", bytes_done: Math.round(total * share), bytes_total: total })
            }
            send("progress", { phase: "verifying", bytes_done: total, bytes_total: total })
            installed.add(entry.id)
            send("progress", { phase: "ready", bytes_done: total, bytes_total: total })
            send("done", { model: entry.id })
            controller.close()
          },
        })
        return new Response(stream, { headers: { "content-type": "text/event-stream" } })
      }
      if (url.pathname.startsWith("/v1/models/") && request.method === "DELETE") {
        installed.delete(decodeURIComponent(url.pathname.slice("/v1/models/".length)))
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
    requests,
    installed,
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
  const stateFile = flag("--state-file")!
  // The pinned version, so CavCode treats it as the runtime it ships with (FAKE_MESH_VERSION tests an older one).
  const version = process.env.FAKE_MESH_VERSION ?? pinned.version
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
    const live = await fetch(`${state.url}/health`)
      .then((response) => response.ok)
      .catch(() => false)
    if (live) {
      console.log(JSON.stringify({ event: "ready", url: state.url, version: state.version }))
      process.exit(0)
    }
  } catch {}
  const mesh = startFakeMesh({
    token: flag("--api-token"),
    installed: process.env.FAKE_MESH_INSTALLED?.split(",").filter(Boolean),
  })
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify({ pid: process.pid, url: mesh.url, token: mesh.token, version }))
  fs.renameSync(`${stateFile}.tmp`, stateFile)
  console.log(JSON.stringify({ event: "ready", url: mesh.url, version }))
  const idle = Number(flag("--idle-exit") ?? "900")
  const exit = () => {
    fs.rmSync(stateFile, { force: true })
    process.exit(0)
  }
  process.on("SIGTERM", exit)
  process.on("SIGINT", exit)
  if (idle > 0) setInterval(() => mesh.idleFor() > idle * 1000 && exit(), 500)
}
