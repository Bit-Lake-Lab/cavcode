// The runtime's lifecycle and model routes, against the fake runtime run as a program (FORK.md §3.3, §6): the shared
// runtime folder, the move of CavCode 0.1.0's folder, the flags both apps start it with, and the models CavCode lists.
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
const argsFile = path.join(home, "mesh-args.jsonl")
process.env.FAKE_MESH_ARGS = argsFile

const { Mesh } = await import("../src/mesh/ensure")
const { MeshClient } = await import("../src/mesh/client")
const { MeshConfig } = await import("../src/mesh/config")
const { Paths } = await import("../src/paths")

const starts = () =>
  fs
    .readFileSync(argsFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[])
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1]

afterAll(async () => {
  await Mesh.stop()
})

test("the runtime folder is CavChat's shared one", () => {
  expect(Paths.runtime).toBe(path.join(home, "data", "cavchat", "runtime"))
  expect(Paths.runtimeState).toBe(path.join(Paths.runtime, "serve.json"))
  expect(Paths.runtimeLog).toBe(path.join(Paths.runtime, "serve.log"))
  expect(Paths.legacyMesh).toBe(path.join(home, "data", "cavcode", "mesh"))
})

test("nothing runs until a command needs the runtime", async () => {
  expect(await Mesh.current()).toBeUndefined()
})

test("the first start moves CavCode 0.1.0's models into the shared folder, keeping its config.json", async () => {
  // A setup script wrote config.json first, as on a computer where the hub was set up before CavCode 0.2.0 ran.
  fs.mkdirSync(Paths.runtime, { recursive: true })
  fs.writeFileSync(Paths.runtimeConfig, JSON.stringify({ source: MeshConfig.hub }))
  fs.mkdirSync(path.join(Paths.legacyMesh, "models"), { recursive: true })
  fs.writeFileSync(path.join(Paths.legacyMesh, "models", "kept.bin"), "model bytes")
  fs.writeFileSync(path.join(Paths.legacyMesh, "installed.json"), "{}")
  fs.writeFileSync(path.join(Paths.legacyMesh, "config.json"), JSON.stringify({ source: "http://old.invalid" }))
  await Mesh.ensure()
  expect(fs.readFileSync(path.join(Paths.runtime, "models", "kept.bin"), "utf8")).toBe("model bytes")
  expect(fs.existsSync(path.join(Paths.runtime, "installed.json"))).toBe(true)
  expect(JSON.parse(fs.readFileSync(Paths.runtimeConfig, "utf8")).source).toBe(MeshConfig.hub)
  // Nothing deleted: the entry the shared folder already had stays in the old folder.
  expect(fs.readdirSync(Paths.legacyMesh)).toEqual(["config.json"])
  expect(fs.existsSync(Paths.runtimeLog)).toBe(true)
  fs.rmSync(Paths.runtimeConfig)
  // Once the shared folder holds a store, an old folder is left alone.
  fs.mkdirSync(path.join(Paths.legacyMesh, "models"), { recursive: true })
  await Mesh.migrate()
  expect(fs.existsSync(path.join(Paths.legacyMesh, "models"))).toBe(true)
  fs.rmSync(Paths.legacyMesh, { recursive: true })
})

test("with no shared folder at all, the old folder's contents make it", async () => {
  await Mesh.stop()
  const aside = `${Paths.runtime}.aside`
  fs.renameSync(Paths.runtime, aside)
  fs.mkdirSync(path.join(Paths.legacyMesh, "models"), { recursive: true })
  fs.writeFileSync(path.join(Paths.legacyMesh, "models", "kept.bin"), "model bytes")
  await Mesh.migrate()
  expect(fs.readFileSync(path.join(Paths.runtime, "models", "kept.bin"), "utf8")).toBe("model bytes")
  expect(fs.existsSync(Paths.legacyMesh)).toBe(false)
  fs.rmSync(Paths.runtime, { recursive: true })
  fs.renameSync(aside, Paths.runtime)
})

test("it starts with the flags of the contract, the same CavChat uses", () => {
  const args = starts().at(-1)!
  expect(args[0]).toBe("serve")
  expect(flag(args, "--source")).toBe(MeshConfig.hub)
  expect(flag(args, "--data-dir")).toBe(Paths.runtime)
  expect(flag(args, "--state-file")).toBe(Paths.runtimeState)
  expect(flag(args, "--listen")).toBe("127.0.0.1:0")
  expect(flag(args, "--api-token")).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(flag(args, "--require")).toBe(`signed-by ${MeshConfig.signingKey}`)
  expect(flag(args, "--catalog-key")).toBe("cavchat/catalog.json")
  expect(flag(args, "--idle-exit")).toBe("900")
})

test("ensure starts one runtime and every later call reuses it", async () => {
  const [first, second] = await Promise.all([Mesh.ensure(), Mesh.ensure()])
  expect(first.url).toBe(second.url)
  expect(first.api).toBe(1)
  expect(await Mesh.healthy(first)).toBe(true)
  const state = JSON.parse(fs.readFileSync(Paths.runtimeState, "utf8"))
  expect(state.url).toBe(first.url)
  expect((await Mesh.ensure()).pid).toBe(first.pid)
})

test("the catalog lists only CavCode's models; a pull, the cache file and removal", async () => {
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
  expect(MeshClient.cached().models[0]).toMatchObject({
    name: "Tiny Test",
    context: 32768,
    tools: true,
    reasoning: true,
  })
  await MeshClient.remove("tiny-test")
  expect((await MeshClient.sync()).models).toEqual([])
})

test("a model only CavChat offers is installed in the same store but not listed by CavCode", async () => {
  const endpoint = await Mesh.ensure()
  const response = await fetch(`${endpoint.url}/v1/models/pull`, {
    method: "POST",
    headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "chat-only-test" }),
  })
  await response.text()
  expect((await MeshClient.installed()).map((model) => model.id)).toEqual(["chat-only-test"])
  expect((await MeshClient.sync()).models).toEqual([])
  await MeshClient.remove("chat-only-test")
})

test("an unknown model fails the pull with the runtime's message", async () => {
  await expect(MeshClient.pull("nope")).rejects.toThrow("unknown model nope")
})

test("config.json in the runtime folder picks the hub; CAVCODE_HUB_URL still wins", async () => {
  await Mesh.stop()
  fs.writeFileSync(Paths.runtimeConfig, JSON.stringify({ source: "http://127.0.0.1:8787" }))
  expect(Mesh.source()).toBe("http://127.0.0.1:8787")
  await Mesh.ensure()
  expect(flag(starts().at(-1)!, "--source")).toBe("http://127.0.0.1:8787")
  process.env.CAVCODE_HUB_URL = "http://127.0.0.1:9999"
  expect(Mesh.source()).toBe("http://127.0.0.1:9999")
  delete process.env.CAVCODE_HUB_URL
  fs.rmSync(Paths.runtimeConfig)
  expect(Mesh.source()).toBe(MeshConfig.hub)
})

test("a stopped runtime is started again on the next request", async () => {
  const before = await Mesh.ensure()
  await Mesh.stop()
  expect(await Mesh.current()).toBeUndefined()
  const after = await Mesh.ensure()
  expect(after.pid).not.toBe(before.pid)
  expect(await Mesh.healthy(after)).toBe(true)
})

test("the variables move the runtime folder; CAVCHAT_RUNTIME_DIR wins over the old CAVCODE_MODELS_DIR", () => {
  process.env.CAVCODE_MODELS_DIR = path.join(home, "old-models")
  expect(Paths.runtime).toBe(path.join(home, "old-models"))
  expect(Paths.runtimeIsDefault).toBe(false)
  process.env.CAVCHAT_RUNTIME_DIR = path.join(home, "shared")
  expect(Paths.runtime).toBe(path.join(home, "shared"))
  delete process.env.CAVCHAT_RUNTIME_DIR
  delete process.env.CAVCODE_MODELS_DIR
  expect(Paths.runtimeIsDefault).toBe(true)
})
