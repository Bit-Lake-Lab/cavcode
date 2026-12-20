// With no runtime running, a home that has never listed the models starts the runtime for its first list only when the
// shared folder holds models (CavChat installed some): never on a machine with none (FORK.md §3.3).
import "./lib/home"
import { afterAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"

const fake = path.join(import.meta.dir, "fake", "mesh.ts")
const wrapper = path.join(home, "cavs-mesh")
fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 })
process.env.CAVCODE_MESH_BIN = wrapper
process.env.FAKE_MESH_INSTALLED = "tiny-test"

const { boot } = await import("./lib/server")
const { Mesh } = await import("../src/mesh/ensure")
const { Paths } = await import("../src/paths")

const offered = async (server: Awaited<ReturnType<typeof boot>>) =>
  (await server.call("GET", "/api/model")).body.data.map(
    (model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`,
  )

afterAll(async () => {
  await Mesh.stop()
})

test("a folder with no models starts no runtime", async () => {
  const server = await boot()
  expect(await offered(server)).toEqual([])
  expect(await Mesh.current()).toBeUndefined()
  expect(fs.existsSync(Paths.models)).toBe(false)
  await server.close()
})

test("a folder with models and no list in this home starts the runtime and offers its models from the first request", async () => {
  fs.mkdirSync(path.join(Paths.runtime, "models"), { recursive: true })
  const server = await boot()
  expect(await offered(server)).toEqual(["cavs/tiny-test"])
  expect(await Mesh.current()).toBeDefined()
  await server.close()
})
