// A home that has never listed the models (a new one, or a first CavCode run after CavChat installed a model) offers
// the running runtime's models from the start: `cavcode run -m cavs/<id>` and the interface's first pick resolve the
// model against the list read before the models are offered, not the empty cache (FORK.md §3.3).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import { startFakeMesh } from "./fake/mesh"

// The runtime takes a while to list its models, longer than the server takes to start.
const mesh = startFakeMesh({ installed: ["tiny-test"], listDelayMs: 1_000 })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot } = await import("./lib/server")
const { Paths } = await import("../src/paths")
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  expect(fs.existsSync(Paths.models)).toBe(false)
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  mesh.stop()
})

test("a home with no model list offers the runtime's models from the first request", async () => {
  const models = await server.call("GET", "/api/model")
  expect(models.body.data.map((model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`)).toEqual([
    "cavs/tiny-test",
  ])
  expect(fs.existsSync(Paths.models)).toBe(true)
})
