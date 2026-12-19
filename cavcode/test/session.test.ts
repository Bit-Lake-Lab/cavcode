// A whole agent turn against the fake runtime: the model asks for a tool, the tool writes a file, the model answers.
// Every request leaves for loopback only.
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { project } from "./lib/home"
import { startFakeMesh } from "./fake/mesh"

const mesh = startFakeMesh({ installed: ["tiny-test"] })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot, recordFetch } = await import("./lib/server")
const { MeshClient } = await import("../src/mesh/client")
const fetches = recordFetch()
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  await MeshClient.sync()
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  fetches.restore()
  mesh.stop()
})

test("a prompt runs the agent loop on the local runtime", async () => {
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  expect(created.status).toBe(200)
  const id = created.body.data.id
  const prompt = await server.call("POST", `/api/session/${id}/prompt`, { text: "Create hello.txt" })
  expect(prompt.status).toBe(200)
  const file = path.join(project, "hello.txt")
  for (let attempt = 0; attempt < 150; attempt++) {
    await Bun.sleep(100)
    const permissions = await server.call("GET", `/api/session/${id}/permission`)
    for (const request of permissions.body?.data ?? [])
      await server.call("POST", `/api/session/${id}/permission/${request.id}/reply`, { decision: "once" })
    const active = await server.call("GET", "/api/session/active")
    if (fs.existsSync(file) && !active.body?.data?.[id]) break
  }
  expect(fs.readFileSync(file, "utf8")).toBe("hello from cavcode\n")
  const messages = await server.call("GET", `/api/session/${id}/message?order=asc`)
  const assistant = messages.body.data.filter((message: { type: string }) => message.type === "assistant")
  expect(assistant.at(-1).content.at(-1).text).toBe("Done.")
  expect(assistant[0].model).toEqual({ id: "tiny-test", providerID: "cavs" })
  const chats = mesh.requests.filter((request) => request.path === "/v1/chat/completions")
  expect(chats.length).toBeGreaterThanOrEqual(2)
  expect(chats.every((request) => request.body.model === "tiny-test")).toBe(true)
  // The model card's sampling reaches the runtime; fields the agent sets itself are left alone.
  expect(chats.every((request) => request.body.top_k === 20 && request.body.min_p === 0)).toBe(true)
})

test("nothing left this machine", () => {
  const remote = fetches.destinations.filter((url) => {
    const host = new URL(url).hostname
    return host !== "127.0.0.1" && host !== "localhost" && host !== "cavcode.local"
  })
  expect(remote).toEqual([])
  expect(fetches.destinations.some((url) => url.endsWith("/v1/chat/completions"))).toBe(true)
})
