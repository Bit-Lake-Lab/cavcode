// Models from their publishers (cavchat-cloud docs/SOURCES.md), against the fake runtime run as a program: the catalog
// v5 in `cavcode models` (where a model comes from, retired models, those that need a newer CavCode, the catalog kept
// offline), the licence, installs by phase, every error of §10 in plain words, and an install that resumes.
import "./lib/home"
import { afterAll, beforeEach, expect, test } from "bun:test"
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
process.env.FAKE_MESH_PULL_STEP_MS = "10"

const { Mesh } = await import("../src/mesh/ensure")
const { MeshClient, Tuning } = await import("../src/mesh/client")
const { MeshError } = await import("../src/mesh/types")
const models = await import("../src/cli/models")
const { Settings } = await import("../src/settings")
Tuning.resumeDelayMs = 10

afterAll(async () => {
  await Mesh.stop()
})

/** A test switch of the fake runtime (`/_fake/…`). */
async function fake(route: string, body: unknown) {
  const endpoint = await Mesh.ensure()
  await fetch(`${endpoint.url}/_fake/${route}`, { method: "POST", body: JSON.stringify(body) })
}

/** What a CLI command prints, on stdout and stderr. */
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

beforeEach(async () => {
  await fake("offline", { offline: false })
  for (const model of ["tiny-test", "hf-test"]) await fake("fail", { model, error: null })
})

test("the runtime CavCode starts says it installs from publishers", async () => {
  const endpoint = await Mesh.ensure()
  expect(endpoint.features).toEqual(["sources"])
  expect(endpoint.importer).toBe(1)
  expect(Mesh.has(endpoint, "sources")).toBe(true)
  const status = await MeshClient.status()
  expect(status.features).toEqual(["sources"])
})

test("the list says where each model comes from, and hides retired models that are not installed", async () => {
  const table = await printed(() => models.list({ json: false, all: false }))
  expect(table).toMatch(/ID\s+NAME\s+SIZE\s+CONTEXT\s+FROM\s+STATUS/)
  expect(table).toMatch(/tiny-test\s+Tiny Test\s+3\.0 MB\s+32k\s+Ollama/)
  expect(table).toMatch(/hf-test\s+HF Test\s+4\.0 MB\s+32k\s+Hugging Face/)
  expect(table).not.toContain("retired-test")
  // A model converted by a newer importer than the runtime's is listed only with --all, and says why.
  expect(table).not.toContain("future-test")
  const all = await printed(() => models.list({ json: false, all: true }))
  expect(all).toMatch(/future-test.*needs a newer CavCode \(cavcode upgrade\)/)
  expect(all).not.toContain("retired-test")
  const json = JSON.parse(await printed(() => models.list({ json: true, all: true })))
  expect(json.find((item: { id: string }) => item.id === "tiny-test")).toMatchObject({ from: "Ollama", version: 1 })
  expect(json.find((item: { id: string }) => item.id === "future-test")).toMatchObject({ needs_update: true })
})

test("the catalog kept offline is said so in the list and before an install", async () => {
  await fake("offline", { offline: true })
  expect((await MeshClient.catalogInfo()).offline).toBe(true)
  expect(await printed(() => models.list({ json: false, all: false }))).toContain(MeshClient.offlineNote)
})

test("an install shows its phases, where the model comes from, and makes it the default", async () => {
  const out = await printed(() => models.pull({ id: "tiny-test" }))
  expect(out).toContain("Installing Tiny Test (3.0 MB) from Ollama")
  if (!process.stderr.isTTY)
    for (const phase of ["preparing", "downloading", "verifying", "converting", "checking", "cleaning up"])
      expect(out).toContain(`${phase}\n`)
  expect(out).toContain("Ready: tiny-test (now the default model)")
  expect(Settings.read().model).toBe("tiny-test")
  expect(await printed(() => models.list({ json: false, all: false }))).toMatch(/\*\s+tiny-test.*installed/)
})

test("an update says what it downloads on this computer, and the whole model when the runtime does not say", async () => {
  await printed(() => models.pull({ id: "tiny-test" }))
  // A new version: the runtime says the update downloads 683 MB here (SOURCES.md §9).
  await fake("catalog", { model: "tiny-test", set: { version: 2, update_bytes: 683_000_000 } })
  try {
    expect(await printed(() => models.list({ json: false, all: false }))).toMatch(
      /tiny-test.*update · downloads 683 MB/,
    )
    const json = JSON.parse(await printed(() => models.list({ json: true, all: false })))
    expect(json.find((item: { id: string }) => item.id === "tiny-test")).toMatchObject({
      update_available: true,
      update_bytes: 683_000_000,
      downloads_bytes: 683_000_000,
    })
    expect(json.find((item: { id: string }) => item.id === "hf-test")).toMatchObject({ downloads_bytes: 4_000_000 })
    expect(await printed(() => models.pull({ id: "tiny-test" }))).toContain(
      "Updating Tiny Test (downloads 683 MB) from Ollama",
    )
    // Offline, the runtime cannot say: the whole model is shown.
    await fake("offline", { offline: true })
    expect(await printed(() => models.list({ json: false, all: false }))).toMatch(
      /tiny-test.*update · downloads 3\.0 MB/,
    )
  } finally {
    await fake("offline", { offline: false })
    await fake("catalog", { model: "tiny-test", set: { version: 1, update_bytes: null } })
  }
})

test("the licence: the publisher's text, else the catalog's name and link", async () => {
  const text = await printed(() => models.license({ id: "tiny-test" }))
  expect(text).toContain("Tiny Test · Apache-2.0 · https://www.apache.org/licenses/LICENSE-2.0")
  expect(text).toContain("Apache License\nVersion 2.0, January 2004")
  // Most Hugging Face repositories publish no licence file: the runtime answers license_not_found.
  expect(await MeshClient.license("hf-test")).toBeUndefined()
  expect(await printed(() => models.license({ id: "hf-test" }))).toBe(
    "HF Test: Apache-2.0 · https://www.apache.org/licenses/LICENSE-2.0\n",
  )
  await expect(models.license({ id: "nope" })).rejects.toThrow("Unknown model nope")
})

test("a retired model is not installed; installed, it is listed to be removed", async () => {
  await expect(models.pull({ id: "retired-test" })).rejects.toThrow(
    "This model is no longer offered, so it cannot be installed",
  )
  // The runtime refuses it too, whoever asks.
  await expect(MeshClient.pull("retired-test")).rejects.toMatchObject({ code: "model_retired" })
  // Installed before it was retired: listed, said so, and removed like any other.
  await Mesh.stop()
  process.env.FAKE_MESH_INSTALLED = "retired-test"
  await Mesh.ensure()
  delete process.env.FAKE_MESH_INSTALLED
  const table = await printed(() => models.list({ json: false, all: false }))
  expect(table).toMatch(/retired-test\s+Retired Test.*retired: no longer offered, remove only/)
  await expect(models.pull({ id: "retired-test" })).rejects.toThrow("cavcode models rm retired-test")
  await printed(() => models.remove({ id: "retired-test", force: true }))
  expect(await printed(() => models.list({ json: false, all: false }))).not.toContain("retired-test")
})

test("a model that needs a newer importer asks for a newer CavCode", async () => {
  await expect(models.pull({ id: "future-test" })).rejects.toThrow(
    "This model needs a newer version of CavCode. Update CavCode (cavcode upgrade), then run cavcode models pull future-test.",
  )
  await expect(MeshClient.pull("future-test")).rejects.toMatchObject({ code: "MESH-E-ENGINE-TOO-OLD" })
})

test("a version that needs a runtime feature this one lacks asks for a newer CavCode, and nothing breaks", async () => {
  // The fake runtime has the feature "sources" only (FAKE_MESH_FEATURES): hf-test now needs one it lacks.
  await fake("catalog", { model: "hf-test", set: { requires: ["ollama-tensors"] } })
  try {
    expect(await MeshClient.catalogInfo()).toMatchObject({ features: ["sources"] })
    const table = await printed(() => models.list({ json: false, all: false }))
    expect(table).not.toContain("hf-test")
    expect(await printed(() => models.list({ json: false, all: true }))).toMatch(
      /hf-test.*needs a newer CavCode \(cavcode upgrade\)/,
    )
    const json = JSON.parse(await printed(() => models.list({ json: true, all: true })))
    expect(json.find((item: { id: string }) => item.id === "hf-test")).toMatchObject({
      requires: ["ollama-tensors"],
      needs_update: true,
    })
    await expect(models.pull({ id: "hf-test" })).rejects.toThrow(
      "This model needs a newer version of CavCode. Update CavCode (cavcode upgrade), then run cavcode models pull hf-test.",
    )
    // Asked anyway (an older CavCode, another app), the runtime refuses it with the same code.
    await expect(MeshClient.pull("hf-test")).rejects.toMatchObject({ code: "MESH-E-ENGINE-TOO-OLD" })
    // A feature the runtime has changes nothing.
    await fake("catalog", { model: "hf-test", set: { requires: ["sources"] } })
    expect(await printed(() => models.list({ json: false, all: false }))).toMatch(/hf-test\s+HF Test/)
  } finally {
    await fake("catalog", { model: "hf-test", set: { requires: null } })
  }
})

test("a copy from an older importer: the list says so, and pull converts it again (SOURCES.md §6)", async () => {
  await printed(() => models.pull({ id: "hf-test" }))
  await printed(() => models.pull({ id: "tiny-test" }))
  await fake("catalog", { model: "hf-test", set: { importer_min: 1, convert: { type: "Q8_0" } } })
  await fake("catalog", { model: "tiny-test", set: { convert: { type: "keep" } } })
  await fake("stale", { model: "hf-test", importer: 0 })
  await fake("stale", { model: "tiny-test", importer: 0 })
  try {
    const table = await printed(() => models.list({ json: false, all: false }))
    expect(table).toMatch(/hf-test.*convert again · downloads 4\.0 MB/)
    expect(table).toMatch(/tiny-test.*converts again when used \(nothing to download\)/)
    const json = JSON.parse(await printed(() => models.list({ json: true, all: false })))
    expect(json.find((item: { id: string }) => item.id === "hf-test")).toMatchObject({
      reconvert: true,
      downloads_bytes: 4_000_000,
    })
    expect(json.find((item: { id: string }) => item.id === "tiny-test")).toMatchObject({
      reconvert: true,
      downloads_bytes: 0,
    })
    expect(await printed(() => models.pull({ id: "hf-test" }))).toContain(
      "Converting HF Test again (downloads 4.0 MB) from Hugging Face",
    )
    expect(await printed(() => models.pull({ id: "tiny-test" }))).toContain(
      "Converting Tiny Test again (nothing to download)",
    )
    const after = await printed(() => models.list({ json: false, all: false }))
    expect(after).toMatch(/hf-test.*installed/)
    expect(after).toMatch(/tiny-test.*installed/)
  } finally {
    await fake("stale", { model: "hf-test", importer: null })
    await fake("stale", { model: "tiny-test", importer: null })
    await fake("catalog", { model: "hf-test", set: { convert: null } })
    await fake("catalog", { model: "tiny-test", set: { convert: null } })
  }
})

test("no space: the bytes needed and free, and how much to free", async () => {
  await fake("fail", {
    model: "hf-test",
    error: {
      code: "MESH-E-NO-SPACE",
      message: "MESH-E-NO-SPACE: needs 3000000000 bytes free, 1000000000 available",
      bytes_needed: 3_000_000_000,
      bytes_free: 1_000_000_000,
    },
  })
  await expect(models.pull({ id: "hf-test" })).rejects.toThrow(
    "Not enough free space: installing it needs 3.0 GB free and 1.0 GB is free. Free 2.0 GB or more, then run cavcode models pull hf-test.",
  )
})

test("a source that cannot be reached names the publisher and says the install goes on later", async () => {
  await fake("fail", {
    model: "hf-test",
    error: { code: "MESH-E-SOURCE-UNREACHABLE", message: "every source failed" },
  })
  await expect(models.pull({ id: "hf-test" })).rejects.toThrow(
    "Could not reach Hugging Face. Check the connection, then run cavcode models pull hf-test: the download goes on from where it stopped.",
  )
  // The next pull goes on from what the first one downloaded.
  await fake("fail", { model: "hf-test", error: null })
  const done: number[] = []
  await MeshClient.pull("hf-test", {
    onProgress: (progress) => {
      if (progress.phase === "download") done.push(progress.bytes_done ?? 0)
    },
  })
  expect(done[0]).toBe(4_000_000)
  await MeshClient.remove("hf-test")
})

test("every error of SOURCES.md §10 in plain words, with what to do", () => {
  const entry = { id: "m", name: "M", publisher: "ollama" }
  const say = (code: string, details = {}, message = "") =>
    MeshClient.explain(new MeshError(code, message || code, undefined, details), entry)
  expect(say("MESH-E-NO-SPACE")).toBe(
    "Not enough free space on this computer to install it. Free some space, then run cavcode models pull m.",
  )
  expect(say("MESH-E-DIGEST")).toBe(
    "The download did not match the catalog, so it was deleted. Run cavcode models pull m to download it again.",
  )
  expect(say("MESH-E-CONVERT-MISMATCH")).toContain("Update CavCode (cavcode upgrade)")
  expect(say("MESH-E-SOURCE-UNREACHABLE")).toContain("Could not reach Ollama")
  expect(say("MESH-E-SOURCE-GONE")).toBe(
    "Ollama no longer has this version of the model. It comes back once the catalog points at a new one.",
  )
  expect(say("MESH-E-CATALOG-SIGNATURE")).toBe(
    "The model list could not be verified, so nothing was installed. Try again later.",
  )
  expect(say("MESH-E-CATALOG-ROLLBACK")).toContain("older than the one this computer already has")
  expect(say("MESH-E-FORMAT-NEWER")).toContain("Update CavCode (cavcode upgrade) to use it")
  expect(say("MESH-E-ENGINE-TOO-OLD")).toContain("needs a newer version of CavCode")
  expect(say("MESH-E-UNSUPPORTED", { reason: "MXFP4 tensors" })).toBe(
    "This model does not run on this computer: MXFP4 tensors.",
  )
  expect(say("internal_error", {}, "MESH-E-UNSUPPORTED: MXFP4 tensors")).toBe(
    "This model does not run on this computer: MXFP4 tensors.",
  )
  expect(say("model_retired")).toContain("no longer offered")
  expect(say("model_not_found")).toContain("The catalog no longer has this model")
  expect(say("cancelled")).toBe("The install was stopped. Run cavcode models pull m to go on from where it stopped.")
  // The interface says how to try again in its own words.
  expect(MeshClient.explain(new MeshError("MESH-E-DIGEST", "x"), entry, "pick it again in /download")).toBe(
    "The download did not match the catalog, so it was deleted. Pick it again in /download to download it again.",
  )
  for (const code of MeshClient.Codes) expect(say(code)).not.toBe(code)
  expect(MeshClient.resumable(new MeshError("MESH-E-SOURCE-UNREACHABLE", "x"))).toBe(true)
  expect(MeshClient.resumable(new MeshError("MESH-E-DIGEST", "x"))).toBe(false)
})

test("phases in CavCode's words, from either runtime's names", () => {
  expect(["resolve", "download", "verify", "convert", "check", "cleanup"].map(MeshClient.phaseLabel)).toEqual([
    "preparing",
    "downloading",
    "verifying",
    "converting",
    "checking",
    "cleaning up",
  ])
  expect(["resolving", "downloading", "verifying", "ready"].map(MeshClient.phaseLabel)).toEqual([
    "preparing",
    "downloading",
    "verifying",
    "unpacking",
  ])
  expect(MeshClient.describeProgress({ phase: "download", bytes_done: 220_000_000, bytes_total: 523_000_000 })).toBe(
    "downloading 42% · 220 MB of 523 MB",
  )
  expect(MeshClient.describeProgress({ phase: "convert", bytes_done: 1, bytes_total: 2 })).toBe("converting 50%")
  expect(MeshClient.describeProgress({ phase: "resolve", bytes_done: 0, bytes_total: 0 })).toBe("preparing")
  expect(models.bar({ phase: "download", bytes_done: 50, bytes_total: 100 })).toContain("50%  50 B / 100 B")
})

test("an install whose stream breaks resumes from where it stopped", async () => {
  await fake("interrupt", { model: "hf-test" })
  const downloads: number[] = []
  const resumes: number[] = []
  await MeshClient.pull("hf-test", {
    onProgress: (progress) => {
      if (progress.phase === "download") downloads.push(progress.bytes_done ?? 0)
    },
    onResume: (attempt) => resumes.push(attempt),
  })
  expect(resumes).toEqual([1])
  // Half before the break, then the rest: nothing downloaded twice.
  expect(downloads).toEqual([1_000_000, 2_000_000, 4_000_000])
  expect((await MeshClient.installed()).map((model) => model.id)).toContain("hf-test")
  await MeshClient.remove("hf-test")
})

test("an install that keeps breaking stops and says how to go on", async () => {
  const before = Tuning.resumeAttempts
  Tuning.resumeAttempts = 0
  await fake("interrupt", { model: "hf-test" })
  await expect(models.pull({ id: "hf-test" })).rejects.toThrow(
    "The install stopped before it finished. Run cavcode models pull hf-test to go on from where it stopped.",
  )
  Tuning.resumeAttempts = before
  await MeshClient.pull("hf-test")
  await MeshClient.remove("hf-test")
})
