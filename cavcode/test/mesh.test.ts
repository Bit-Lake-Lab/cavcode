// The runtime's lifecycle and model routes, against the fake runtime run as a program (FORK.md §3.3, §6).
import "./lib/home"
import { afterAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"

const wrapper = path.join(home, "cavs-mesh")
fs.writeFileSync(
  wrapper,
  `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dir, "fake", "mesh.ts")}" "$@"\n`,
  { mode: 0o755 },
)
process.env.CAVCODE_MESH_BIN = wrapper

const { Mesh } = await import("../src/mesh/ensure")
const { MeshClient } = await import("../src/mesh/client")
const { Paths } = await import("../src/paths")

afterAll(async () => {
  await Mesh.stop()
})

test("nothing runs until a command needs the runtime", async () => {
  expect(await Mesh.current()).toBeUndefined()
})

test("ensure starts one runtime and every later call reuses it", async () => {
  const [first, second] = await Promise.all([Mesh.ensure(), Mesh.ensure()])
  expect(first.url).toBe(second.url)
  expect(await Mesh.healthy(first)).toBe(true)
  const state = JSON.parse(fs.readFileSync(Paths.meshState, "utf8"))
  expect(state.url).toBe(first.url)
  expect((await Mesh.ensure()).pid).toBe(first.pid)
})

test("the catalog, a pull with progress, the cache file and removal", async () => {
  const catalog = await MeshClient.catalog()
  expect(catalog.map((entry) => entry.id)).toEqual(["tiny-test", "huge-test"])
  expect(MeshClient.offered(catalog).map((entry) => entry.id)).toEqual(["tiny-test"])
  expect(MeshClient.recommended(catalog)?.id).toBe("tiny-test")
  const phases: string[] = []
  await MeshClient.pull("tiny-test", { onProgress: (progress) => phases.push(progress.phase) })
  expect(phases[0]).toBe("resolving")
  expect(phases).toContain("downloading")
  expect(phases.at(-1)).toBe("ready")
  expect(MeshClient.cached().models.map((model) => model.id)).toEqual(["tiny-test"])
  expect(MeshClient.cached().models[0]).toMatchObject({ context: 32768, tools: true, reasoning: true })
  await MeshClient.remove("tiny-test")
  expect((await MeshClient.sync()).models).toEqual([])
})

test("an unknown model fails the pull with the runtime's message", async () => {
  await expect(MeshClient.pull("nope")).rejects.toThrow("unknown model nope")
})

test("a stopped runtime is started again on the next request", async () => {
  const before = await Mesh.ensure()
  await Mesh.stop()
  expect(await Mesh.current()).toBeUndefined()
  const after = await Mesh.ensure()
  expect(after.pid).not.toBe(before.pid)
  expect(await Mesh.healthy(after)).toBe(true)
})
