// Boots the CavCode server in this process, the way the background service runs it, and calls its API.
import path from "path"
import { Effect, Scope, Exit } from "effect"
import { ServerFetch } from "@opencode/server/fetch"
import { home, project } from "./home"

export async function boot() {
  const scope = await Effect.runPromise(Scope.make())
  const handler = await Effect.runPromise(
    ServerFetch.make({
      app: { channel: "latest", version: "test" },
      database: { path: ":memory:" },
      config: { directory: path.join(home, "config", "cavcode"), claude: false },
      fs: { filewatcher: false },
      models: { fetch: false },
    }).pipe(Scope.provide(scope)),
  )
  const call = async (method: string, route: string, body?: unknown) => {
    const url = new URL(route, "http://cavcode.local")
    if (method === "GET" && !url.searchParams.has("location[directory]"))
      url.searchParams.set("location[directory]", project)
    const response = await handler(
      new Request(url, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: body === undefined ? {} : { "content-type": "application/json" },
      }),
    )
    const text = await response.text()
    let json: any
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    return { status: response.status, body: json }
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    const plugins = await call("GET", "/api/plugin")
    if (plugins.body?.data?.length) break
    await Bun.sleep(25)
  }
  await Bun.sleep(300)
  return { call, handler, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}

/** Records every destination `fetch` is asked for. */
export function recordFetch() {
  const destinations: string[] = []
  const original = globalThis.fetch
  const wrapped = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    destinations.push(url)
    return original(input as never, init)
  }
  globalThis.fetch = Object.assign(wrapped, original) as typeof fetch
  return {
    destinations,
    restore: () => {
      globalThis.fetch = original
    },
  }
}
