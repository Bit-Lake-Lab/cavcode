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
  expect(flag(args, "--api-token")).toMatch(/^[0-9a-f]{64}$/)
  expect(flag(args, "--require")).toBe(`signed-by ${MeshConfig.signingKey}`)
  expect(flag(args, "--catalog-key")).toBe("cavchat/catalog.json")
  expect(flag(args, "--idle-exit")).toBe("900")
  // No config.json catalog: the runtime reads our backend's, built in.
  expect(args).not.toContain("--catalog")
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
  expect(catalog.map((entry) => entry.id)).toEqual(["tiny-test", "huge-test", "hf-test", "retired-test", "future-test"])
  // Not offered: too large for this computer, retired, or needing a newer importer than the runtime's.
  expect(MeshClient.offered(catalog, { importer: 1 }).map((entry) => entry.id)).toEqual(["tiny-test", "hf-test"])
  expect(MeshClient.recommended(catalog, { importer: 1 })?.id).toBe("tiny-test")
  const phases: string[] = []
  await MeshClient.pull("tiny-test", { onProgress: (progress) => phases.push(progress.phase) })
  expect([...new Set(phases)]).toEqual(["resolve", "download", "verify", "convert", "check", "cleanup"])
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

/** A download made by CavChat, straight on the runtime. */
async function cavchatPull(model: string) {
  const endpoint = await Mesh.ensure()
  const response = await fetch(`${endpoint.url}/v1/models/pull`, {
    method: "POST",
    headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
    body: JSON.stringify({ model }),
  })
  await response.text()
}

/** What a CLI command prints. */
async function printed(body: () => Promise<void>) {
  const write = process.stdout.write.bind(process.stdout)
  let out = ""
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
    return true
  }) as typeof process.stdout.write
  try {
    await body()
  } finally {
    process.stdout.write = write
  }
  return out
}

test("a model only CavChat offers is in the same store: listed apart, and offered only when it calls tools", async () => {
  await cavchatPull("chat-only-test")
  await cavchatPull("chat-tools-test")
  expect((await MeshClient.installed()).map((model) => model.id).sort()).toEqual(["chat-only-test", "chat-tools-test"])
  const cache = await MeshClient.sync()
  expect(cache.models).toEqual([
    expect.objectContaining({ id: "chat-tools-test", name: "Chat Tools Test", chat: true }),
  ])
  expect(cache.others).toEqual([
    { id: "chat-only-test", name: "Chat Only Test", kind: "chat", size: 2_000_000, context: 8192 },
  ])

  const models = await import("../src/cli/models")
  const table = await printed(() => models.list({ json: false, all: false }))
  expect(table).toContain("Also installed (from CavChat)")
  expect(table).toMatch(/chat-tools-test\s+Chat Tools Test.*chat model — less reliable for coding/)
  expect(table).toMatch(/chat-only-test\s+Chat Only Test.*can't use tools/)
  expect(table).toContain("Download a model made for coding with: cavcode models pull tiny-test")
  const json = JSON.parse(await printed(() => models.list({ json: true, all: false })))
  expect(json.find((item: { id: string }) => item.id === "chat-tools-test")).toMatchObject({
    installed: true,
    from_cavchat: true,
    usable: true,
  })
  expect(json.find((item: { id: string }) => item.id === "chat-only-test")).toMatchObject({ usable: false })

  expect(await printed(() => models.use({ id: "chat-tools-test" }))).toContain("chat model — less reliable for coding")
  await expect(models.use({ id: "chat-only-test" })).rejects.toThrow("can't use tools")
  const { Settings } = await import("../src/settings")
  expect(Settings.read().model).toBe("chat-tools-test")

  // Removing either one removes it from CavChat too, and says so.
  const entry = MeshClient.findInstalled(MeshClient.cached(), "chat-only-test")?.entry
  expect(MeshClient.removalMessage(entry as never)).toContain("CavChat uses it too")
  await expect(models.remove({ id: "chat-only-test", force: false })).rejects.toThrow("CavChat uses Chat Only Test too")
  await printed(() => models.remove({ id: "chat-only-test", force: true }))
  await printed(() => models.remove({ id: "chat-tools-test", force: true }))
  expect(Settings.read().model).toBeUndefined()
  expect(await MeshClient.installed()).toEqual([])
  expect(MeshClient.cached()).toMatchObject({ models: [], others: [] })
})

test("an unknown model fails the pull with the runtime's message", async () => {
  await expect(MeshClient.pull("nope")).rejects.toThrow("model nope is not in the catalog")
})

test("config.json in the runtime folder picks the catalog, as CavChat reads it", async () => {
  await Mesh.stop()
  fs.writeFileSync(Paths.runtimeConfig, JSON.stringify({ catalog: "hub", source: "http://127.0.0.1:8787" }))
  expect(Mesh.catalog()).toBe("hub")
  await Mesh.ensure()
  const args = starts().at(-1)!
  expect(flag(args, "--catalog")).toBe("hub")
  expect(flag(args, "--source")).toBe("http://127.0.0.1:8787")
  await Mesh.stop()
  fs.writeFileSync(Paths.runtimeConfig, JSON.stringify({ catalog: "  " }))
  expect(Mesh.catalog()).toBeUndefined()
  fs.rmSync(Paths.runtimeConfig)
  expect(Mesh.catalog()).toBeUndefined()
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
