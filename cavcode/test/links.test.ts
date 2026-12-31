// Models from a link (runtime 0.14.0, `POST /v1/models/resolve`), against the fake runtime run as a program: the check
// before the download, the refusals in plain words, a link with several models, the install, and the model afterwards in
// the list, as the default, and removed.
import "./lib/home"
import { afterAll, expect, test } from "bun:test"
import fs from "fs"
import { Option } from "effect"
import path from "path"
import { home } from "./lib/home"

const wrapper = path.join(home, "cavs-mesh")
fs.writeFileSync(
  wrapper,
  `#!/bin/sh\nexec "${process.execPath}" "${path.join(import.meta.dir, "fake", "mesh.ts")}" "$@"\n`,
  { mode: 0o755 },
)
process.env.CAVCODE_MESH_BIN = wrapper
process.env.FAKE_MESH_PULL_STEP_MS = "10"
process.env.FAKE_MESH_FEATURES = "sources,links"

const { Mesh } = await import("../src/mesh/ensure")
const { MeshClient } = await import("../src/mesh/client")
const { MeshLinks } = await import("../src/mesh/links")
const { MeshError } = await import("../src/mesh/types")
const models = await import("../src/cli/models")
const { Settings } = await import("../src/settings")

afterAll(async () => {
  delete process.env.FAKE_MESH_FEATURES
  await Mesh.stop()
})

async function printed(body: () => Promise<void>) {
  const write = process.stdout.write.bind(process.stdout)
  const writeErr = process.stderr.write.bind(process.stderr)
  let out = ""
  const capture = ((chunk: string | Uint8Array) => {
    out += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)
    return true
  }) as typeof process.stdout.write
  process.stdout.write = capture
  process.stderr.write = capture
  try {
    await body()
  } finally {
    process.stdout.write = write
    process.stderr.write = writeErr
  }
  return out
}

const failure = (id: string, file?: string) =>
  printed(() => models.pull({ id, file: Option.fromNullishOr(file) })).then(
    () => "",
    (error: Error) => error.message,
  )

test("what is a link, and an address pasted without https://", () => {
  expect(MeshLinks.normalize(" huggingface.co/acme/coder ")).toBe("https://huggingface.co/acme/coder")
  expect(MeshLinks.normalize("<https://github.com/a/b>")).toBe("https://github.com/a/b")
  // A model's id stays one, a dot in it included.
  for (const id of ["qwen3-0.6b", "tiny-test"]) {
    expect(MeshLinks.normalize(id)).toBe(id)
    expect(MeshLinks.isLink(MeshLinks.normalize(id))).toBe(false)
  }
})

test("a model CavCode cannot use is refused before anything is downloaded, with the reason", async () => {
  expect(await failure("https://huggingface.co/acme/old")).toBe(
    "This model is not supported: model_type 'bart' is not one this version runs.",
  )
  expect(await failure("https://huggingface.co/acme/voice")).toContain("is a speech-to-text model")
  expect(await failure("https://huggingface.co/acme/talker")).toContain("cannot call tools")
  expect(await failure("https://github.com/acme/code")).toContain(
    "holds no model's weights.\nIts page links to these, which you can try:\n  https://huggingface.co/acme/coder",
  )
  expect(await failure("https://huggingface.co/acme/nothing")).toStartWith("There is nothing at that address")
  expect((await MeshClient.status()).pulls).toEqual([])
  expect(await MeshClient.installed()).toEqual([])
})

test("a link with several models asks for one: without a terminal, with --file", async () => {
  const told = await failure("https://huggingface.co/acme/several")
  expect(told).toContain("Choose one with --file:")
  expect(told).toContain("a-Q4_K_M.gguf  4.0 MB")
  const out = await printed(() =>
    models.pull({ id: "https://huggingface.co/acme/several", file: Option.some("a-Q4_K_M.gguf") }),
  )
  expect(out).toContain("Ready: hf--acme--several--q4_k_m")
  await models.remove({ id: "hf--acme--several--q4_k_m", force: true })
})

test("a link's model installs, is listed with where it comes from, is the default, and is removed", async () => {
  Settings.update(({ model: _model, ...rest }) => rest)
  const out = await printed(() => models.pull({ id: "huggingface.co/acme/coder" }))
  expect(out).toContain("coder: downloads 5.0 MB · 40k context · licence apache-2.0 · from acme/coder")
  expect(out).toContain("downloading")
  expect(out).toContain("Ready: hf--acme--coder (now the default model)")
  expect(MeshClient.cached().models).toMatchObject([
    { id: "hf--acme--coder", name: "coder", context: 40_960, tools: true },
  ])
  const table = await printed(() => models.list({ json: false, all: false }))
  expect(table).toMatch(/\*\s+hf--acme--coder\s+coder\s+3\.0 MB\s+40k\s+Hugging Face\s+installed/)
  expect(table).not.toContain("Also installed (from CavChat)")
  // Asked for again by its id, and by its link.
  expect(await printed(() => models.pull({ id: "hf--acme--coder" }))).toContain("Ready: hf--acme--coder")
  // Its cached entry survives a refresh with the catalog out of reach, once.
  expect(
    MeshClient.build(await MeshClient.installed(), MeshClient.knownEntries(MeshClient.cached())).links,
  ).toHaveLength(1)
  await printed(() => models.remove({ id: "hf--acme--coder", force: true }))
  expect(MeshClient.cached().links).toEqual([])
  expect(Settings.read().model).toBeUndefined()
})

test("a link's model that CavCode cannot use, added in CavChat, is listed with CavChat's", () => {
  const model = (id: string, more: object) => ({
    id,
    name: id,
    products: ["chat", "code"],
    link: { url: `https://example.com/${id}.gguf`, publisher: "url" },
    ...more,
  })
  const cache = MeshClient.build(
    [
      model("talker", { kind: "chat", capabilities: { tools: false } }),
      model("voice", { kind: "speech_to_text", capabilities: { speech_to_text: true } }),
      model("coder", { kind: "chat", capabilities: { tools: true } }),
    ],
    [],
  )
  expect(cache.models.map((item) => item.id)).toEqual(["coder"])
  expect(cache.others?.map((item) => item.id)).toEqual(["talker", "voice"])
  expect(MeshClient.publisher(cache.links![0])).toBe("example.com")
})

test("what the check says before installing", () => {
  const report = {
    id: "x",
    url: "https://example.com/x.gguf",
    name: "x",
    supported: true,
    variants: [],
    installed_bytes: 64 * 1024 ** 3,
  }
  expect(MeshLinks.warnings(report, 16)[0]).toContain("more than this computer's memory")
  expect(MeshLinks.warnings({ ...report, bytes_needed: 3e9, bytes_free: 1e9 }, 128)).toEqual([
    "Installing it needs 3.0 GB free, and 1.0 GB is free.",
  ])
  expect(
    MeshLinks.explain(new MeshError("MESH-E-UNSUPPORTED", "unsupported: MESH-E-UNSUPPORTED: a.com: a web page")),
  ).toBe("This link is not supported: a.com: a web page.")
})

test("an older runtime another app keeps busy says so instead of an unknown route", async () => {
  const endpoint = await Mesh.ensure()
  const error = await MeshLinks.resolve(
    { url: "https://huggingface.co/acme/coder" },
    { endpoint: { ...endpoint, features: ["sources"] } },
  ).catch((error) => error)
  expect(MeshLinks.explain(error)).toContain("Close CavChat")
})
