// The `cavs` provider: the models installed in the local runtime, and nothing else (FORK.md §3.3): CavCode's own and
// CavChat's that call tools.
import fs from "fs"
import { define } from "@opencode/plugin/effect/plugin"
import { Duration, Effect, Schedule } from "effect"
import { Model } from "@opencode/core/model"
import type { PluginInternal } from "@opencode/core/plugin/internal"
import { Mesh } from "../mesh/ensure"
import { MeshClient } from "../mesh/client"
import { MeshEvents } from "../mesh/events"
import { Paths } from "../paths"
import { mtime } from "../util/json-file"
import { providerID } from "../lock/policy"

// Requests leave with this address and the `http.request` hook points them at the live runtime. If the hook did not
// run, the request fails on this machine instead of going anywhere else.
const placeholder = "http://127.0.0.1:9/v1"

/** Knobs the tests change. */
export const Tuning = {
  /** How long starting waits for the runtime's model list before it offers the cached one. */
  firstListMs: 10_000,
}

/**
 * The model list read before the models are offered, so `cavcode run -m cavs/<id>` and the interface's first pick see
 * what the runtime has though this home never listed it (a new home, a model CavChat installed since): from the running
 * runtime; else, when this home has no list yet but the shared folder holds models, from the runtime started for it.
 * Never started for a folder with no models. True when the list was read.
 */
async function firstList() {
  const running = await Mesh.current()
  if (running) return MeshClient.sync(running).then(() => true)
  if (fs.existsSync(Paths.models) || !Mesh.hasStore()) return false
  return MeshClient.sync(await Mesh.ensure()).then(() => true)
}

/** The conversions again in progress, by model: requests that meet the same refusal wait for the same one. */
const converting = new Map<string, Promise<void>>()

/**
 * A model the runtime refused to load until it is converted again (`MESH-E-RECONVERT`, SOURCES.md §6). One converted
 * again from the store downloads nothing, so it is converted now and the request sent again; any other is left to the
 * user, who is told how: CavCode never downloads without being asked (the same rule as CavChat). The answer is a 400,
 * not the runtime's 409, which the session would retry: nothing changes until the user acts.
 */
async function reconverted(id: string, again: () => Promise<Response>): Promise<Response> {
  const entry = (await MeshClient.catalogInfo().catch(() => undefined))?.models.find((item) => item.id === id)
  const how = `choose it in /download in CavCode, or run: cavcode models pull ${id}`
  if (!entry || !MeshClient.reconvertsFromStore(entry))
    return errorResponse(400, "MESH-E-RECONVERT", MeshClient.reconvertMessage(entry ?? { id }, how))
  const running =
    converting.get(id) ??
    MeshClient.pull(id, { reconvert: true }).finally(() => {
      converting.delete(id)
    })
  converting.set(id, running)
  try {
    await running
  } catch (error) {
    return errorResponse(400, "MESH-E-RECONVERT", MeshClient.explain(error, entry, how))
  }
  return again()
}

function errorResponse(status: number, code: string, message: string) {
  return new Response(JSON.stringify({ error: { message, type: "invalid_request_error", code } }), {
    status,
    headers: { "content-type": "application/json" },
  })
}

const samplingFields = ["temperature", "top_p", "top_k", "min_p"] as const

/**
 * The request body with the model card's sampling defaults added where the request leaves them unset (an agent's
 * temperature or top_p, or the user's model settings, win). Undefined when nothing changes. The entry's penalties and
 * thoughts' budget are left out: the runtime applies them where a request names none (cavs-mesh 0.9.15 and 0.9.16),
 * and an older one would drop them.
 */
export async function withSampling(request: Request, model: Pick<MeshClient.CachedModel, "sampling"> | undefined) {
  const sampling = model?.sampling
  if (!sampling || request.method !== "POST") return undefined
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return undefined
  let body: Record<string, unknown>
  try {
    body = JSON.parse(await request.clone().text())
  } catch {
    return undefined
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined
  let changed = false
  for (const field of samplingFields) {
    if (typeof sampling[field] !== "number" || body[field] !== undefined) continue
    body[field] = sampling[field]
    changed = true
  }
  return changed ? JSON.stringify(body) : undefined
}

/**
 * The most a model writes in one answer: a quarter of its context, at most 16 384 tokens, and never less than the
 * answer length its catalog entry asks for (`sampling.max_tokens`, 4096 for a model that thinks even when not asked:
 * the runtime keeps a quarter of it for the answer after the thoughts). The runtime ignores the entry's value, so the
 * request carries it.
 */
export function outputLimit(model: Pick<MeshClient.CachedModel, "context" | "sampling">) {
  const own = Math.min(16_384, Math.floor(model.context / 4))
  const asked = model.sampling?.max_tokens
  return typeof asked === "number" && asked > own ? Math.min(asked, model.context) : own
}

/** How long after the last model request this server keeps following the runtime's events. */
const followFor = 10 * 60_000

/**
 * While CavCode is in use (a model request in the last ten minutes), the server follows the runtime's events, so the
 * models a remote device sees stay in step with what CavChat installs or removes. Then it lets go: an open events stream
 * keeps the runtime from stopping by itself.
 */
function eventsWhileInUse() {
  let lastUse = 0
  let active: AbortController | undefined
  return () => {
    lastUse = Date.now()
    if (active) return
    const controller = new AbortController()
    active = controller
    void MeshEvents.follow({}, controller.signal)
    const timer = setInterval(() => {
      if (Date.now() - lastUse < followFor) return
      clearInterval(timer)
      controller.abort()
      active = undefined
    }, 30_000)
    timer.unref?.()
  }
}

function requestInit(request: Request): RequestInit {
  const headers = new Headers(request.headers)
  headers.delete("content-length")
  return { method: request.method, headers, signal: request.signal }
}

export const ProviderPlugin = define({
  id: "cavcode.provider.cavs",
  effect: Effect.fn(function* (ctx) {
    // Bounded: a runtime slow to answer leaves it to the refresh below.
    const listed = yield* Effect.promise(() => firstList().catch(() => false)).pipe(
      Effect.timeoutOrElse({ duration: Duration.millis(Tuning.firstListMs), orElse: () => Effect.succeed(false) }),
    )
    const loaded = {
      models: MeshClient.cached().models,
      stamp: mtime(Paths.models),
      runtime: mtime(Paths.runtimeState),
    }
    const inUse = eventsWhileInUse()

    yield* ctx.provider.transform((providers) => {
      providers.update(providerID, (provider) => {
        provider.name = "CavCode"
        provider.activation = "enabled"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = {
          baseURL: placeholder,
          provider: providerID,
          apiKey: "cavcode",
          // A first request waits while the runtime loads the model (a minute or more for the large ones, longer on a
          // slow CPU), so no request, header or chunk timeout cuts it off; the user can still interrupt.
          timeout: false,
          headerTimeout: false,
          chunkTimeout: false,
        }
        provider.integrationID = undefined
      })
      for (const model of providers.get(providerID)?.models.values() ?? []) {
        if (!loaded.models.some((item) => item.id === model.id)) providers.models.remove(providerID, model.id)
      }
      for (const item of loaded.models) {
        providers.models.update(providerID, item.id, (model) => {
          model.modelID = Model.ID.make(item.id)
          // CavChat's chat models that call tools are offered too, marked so (cavcode models says more).
          model.name = item.chat ? `${item.name} (chat model)` : item.name
          model.family = item.family ? Model.Family.make(item.family) : undefined
          model.capabilities = {
            tools: item.tools,
            input: ["text", ...(item.vision ? (["image"] as const) : [])],
            output: ["text"],
          }
          model.limit.context = item.context
          model.limit.output = outputLimit(item)
          model.cost = []
          model.compatibility = { maxTokensField: "max_tokens", supportsPromptCacheKey: false }
        })
      }
    })

    // The CLI, the TUI and this plugin rewrite the cache file whenever they see the runtime's model list change. When a
    // runtime starts (CavCode's or CavChat's), the list is read again from it.
    const watch = Effect.gen(function* () {
      const runtime = mtime(Paths.runtimeState)
      if (runtime !== loaded.runtime) {
        loaded.runtime = runtime
        yield* Effect.promise(async () => {
          const endpoint = await Mesh.current()
          if (endpoint) await MeshClient.sync(endpoint).catch(() => undefined)
        })
      }
      const stamp = mtime(Paths.models)
      if (stamp === loaded.stamp) return
      loaded.stamp = stamp
      const next = MeshClient.cached().models
      if (JSON.stringify(next) === JSON.stringify(loaded.models)) return
      loaded.models = next
      yield* ctx.provider.reload()
    })
    yield* watch.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(2))), Effect.forkScoped)

    // Refresh the cache once if the runtime runs and the first list was not read; never start it just to list models.
    yield* Effect.promise(async () => {
      if (listed) return
      const endpoint = await Mesh.current()
      if (endpoint) await MeshClient.sync(endpoint).catch(() => undefined)
    }).pipe(Effect.andThen(watch), Effect.forkScoped)

    yield* ctx.session.hook(
      "http.request",
      (event) =>
        Effect.promise(async () => {
          try {
            const endpoint = await Mesh.ensure()
            inUse()
            const url = new URL(event.request.url)
            const target = new URL(endpoint.url)
            url.protocol = target.protocol
            url.host = target.host
            const body = await withSampling(
              event.request,
              loaded.models.find((item) => item.id === event.model.id),
            )
            const request = new Request(
              url.toString(),
              body === undefined ? event.request : { ...requestInit(event.request), body },
            )
            request.headers.set("authorization", `Bearer ${endpoint.token}`)
            event.request = request
          } catch (error) {
            event.response = errorResponse(
              400,
              "runtime_unavailable",
              error instanceof Error ? error.message : "The model runtime is not available",
            )
          }
        }),
      { providerID },
    )

    yield* ctx.session.hook(
      "http.response",
      (event) =>
        Effect.promise(async () => {
          if (event.response.status === 409) {
            const text = await event.response.clone().text()
            if (!text.includes("MESH-E-RECONVERT")) return
            // Sent again as it left: the same body, headers and signal (the chat requests carry a JSON body).
            const body = await event.request.clone().text()
            const request = new Request(event.request.url, { ...requestInit(event.request), body })
            event.response = await reconverted(event.model.id, () => fetch(request))
            return
          }
          if (event.response.status !== 404) return
          const text = await event.response.clone().text()
          if (!text.includes("model_not_installed")) return
          const model = event.model.id
          event.response = errorResponse(
            404,
            "model_not_installed",
            `The model ${model} is not installed. Download it with /download in CavCode, or run: cavcode models pull ${model}`,
          )
          await Effect.runPromise(Effect.promise(() => MeshClient.sync().catch(() => undefined)))
        }),
      { providerID },
    )
  }),
} satisfies PluginInternal.InternalPlugin)
