// A model converted by an older importer than its catalog entry accepts is refused at load (409 MESH-E-RECONVERT,
// cavchat-cloud docs/SOURCES.md §6). One kept as it is converts again from the store with nothing downloaded, so CavCode
// converts it and sends the request again; any other would download its files again, so CavCode asks instead and
// downloads nothing (the same rule as CavChat).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { project } from "./lib/home"
import { defaultCatalog, startFakeMesh } from "./fake/mesh"

const catalog = defaultCatalog.map((entry) =>
  entry.id === "tiny-test"
    ? { ...entry, importer_min: 2, convert: { type: "keep" } }
    : entry.id === "hf-test"
      ? { ...entry, importer_min: 2, convert: { type: "Q8_0" } }
      : entry,
)
const mesh = startFakeMesh({ installed: ["tiny-test", "hf-test"], importer: 2, catalog })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { boot } = await import("./lib/server")
const { MeshClient } = await import("../src/mesh/client")
let server: Awaited<ReturnType<typeof boot>>

const stale = (model: string) =>
  fetch(`${mesh.url}/_fake/stale`, { method: "POST", body: JSON.stringify({ model, importer: 1 }) })
const pulls = (model: string) =>
  mesh.requests.filter((request) => request.path === "/v1/models/pull" && request.body?.model === model)

beforeAll(async () => {
  await stale("tiny-test")
  await stale("hf-test")
  await MeshClient.sync()
  server = await boot()
})
afterAll(async () => {
  await server?.close()
  mesh.stop()
})

/** Runs one prompt on `model` and returns the session's messages once it is idle. */
async function prompt(model: string, text: string, file?: string) {
  const created = await server.call("POST", "/api/session", { location: { directory: project } })
  const id = created.body.data.id
  await server.call("POST", `/api/session/${id}/model`, { model: { providerID: "cavs", id: model } })
  await server.call("POST", `/api/session/${id}/prompt`, { text })
  for (let attempt = 0; attempt < 150; attempt++) {
    await Bun.sleep(100)
    const permissions = await server.call("GET", `/api/session/${id}/permission`)
    for (const request of permissions.body?.data ?? [])
      await server.call("POST", `/api/session/${id}/permission/${request.id}/reply`, { decision: "once" })
    const active = await server.call("GET", "/api/session/active")
    if ((!file || fs.existsSync(file)) && !active.body?.data?.[id] && attempt > 3) break
  }
  return (await server.call("GET", `/api/session/${id}/message?order=asc`)).body.data as any[]
}

test("the catalog marks both models, and says which one downloads", async () => {
  const info = await MeshClient.catalogInfo()
  const tiny = info.models.find((model) => model.id === "tiny-test")!
  const hf = info.models.find((model) => model.id === "hf-test")!
  expect(tiny.reconvert).toBe(true)
  expect(hf.reconvert).toBe(true)
  expect(MeshClient.reconvertsFromStore(tiny)).toBe(true)
  expect(MeshClient.asksToReconvert(hf)).toBe(true)
  expect(MeshClient.reconvertLabel(tiny)).toBe("converts again when used (nothing to download)")
  expect(MeshClient.reconvertLabel(hf)).toBe("convert again · downloads 4.0 MB")
})

test("a model kept as it is is converted again from the store, and the request goes on", async () => {
  const file = path.join(project, "hello.txt")
  fs.rmSync(file, { force: true })
  await prompt("tiny-test", "Create hello.txt", file)
  expect(fs.readFileSync(file, "utf8")).toBe("hello from cavcode\n")
  expect(pulls("tiny-test").map((request) => request.body)).toEqual([{ model: "tiny-test", reconvert: true }])
  expect((await MeshClient.catalogInfo()).models.find((model) => model.id === "tiny-test")?.reconvert).toBe(false)
})

test("a model whose conversion downloads it again is not downloaded: the user is told how", async () => {
  const messages = await prompt("hf-test", "Create hello.txt")
  expect(pulls("hf-test")).toEqual([])
  // Said once: the session does not retry what only the user can change. The title and the turn ask one time each.
  const chats = mesh.requests.filter(
    (request) => request.path === "/v1/chat/completions" && request.body?.model === "hf-test",
  )
  expect(chats.filter((request) => (request.body.tools?.length ?? 0) > 0).length).toBe(1)
  expect(chats.length).toBeLessThanOrEqual(2)
  const said = JSON.stringify(messages)
  expect(said).toContain(
    "HF Test has to be converted again for this version of CavCode, which downloads it again (4.0 MB). To do it, choose it in /download in CavCode, or run: cavcode models pull hf-test.",
  )
  expect((await MeshClient.catalogInfo()).models.find((model) => model.id === "hf-test")?.reconvert).toBe(true)
})
