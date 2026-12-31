// The first-run pick over catalogs with missing tiers, and the model card's sampling defaults on requests.
import "./lib/home"
import { expect, test } from "bun:test"
import { MeshClient } from "../src/mesh/client"
import type { CatalogModel } from "../src/mesh/types"
import { outputLimit, withSampling } from "../src/plugins/provider"
import { Mesh } from "../src/mesh/ensure"
import { MeshConfig } from "../src/mesh/config"

const gb = 1e9
const ram = MeshClient.ramGb()
const entry = (id: string, size: number, min: number, recommended: string | null = null): CatalogModel => ({
  id,
  size_bytes: size * gb,
  min_ram_gb: min,
  recommended,
})

test("the pick is the largest recommended entry that fits, whatever tiers the catalog has", () => {
  const catalog = [
    entry("small", 6, 1, "small"),
    entry("large", 17, Math.floor(ram) - 1, "large"),
    entry("tiny", 3, 1),
    entry("huge", 40, ram + 100),
  ]
  expect(MeshClient.recommended(catalog)?.id).toBe("large")
  expect(MeshClient.recommended(catalog.filter((item) => item.id !== "large"))?.id).toBe("small")
})

test("without a recommended entry that fits, the pick is the smallest entry that fits", () => {
  expect(
    MeshClient.recommended([entry("big", 20, 1), entry("tiny", 3, 1), entry("huge", 40, ram + 100, "large")])?.id,
  ).toBe("tiny")
  expect(MeshClient.recommended([entry("huge", 40, ram + 100, "small")])).toBeUndefined()
})

test("the pick follows the tier the catalog gives CavCode, not CavChat's", () => {
  const v4 = (id: string, size: number, recommended: CatalogModel["recommended"]): CatalogModel => ({
    id,
    size_bytes: size * gb,
    min_ram_gb: 1,
    products: ["chat", "code"],
    recommended,
  })
  expect(MeshClient.tier(v4("a", 1, { chat: "small", code: "medium" }))).toBe("medium")
  expect(MeshClient.tier(v4("b", 1, { chat: "large" }))).toBeUndefined()
  expect(MeshClient.tier(v4("c", 1, "small"))).toBe("small")
  expect(
    MeshClient.recommended([v4("chat-pick", 9, { chat: "large" }), v4("code-pick", 5, { code: "small" })])?.id,
  ).toBe("code-pick")
})

test("installed models: CavCode's first, then CavChat's that call tools, and apart those it cannot use", () => {
  const entries: CatalogModel[] = [
    { id: "coder", name: "Coder", products: ["chat", "code"], capabilities: { tools: true } },
    { id: "gemma", name: "Gemma", kind: "chat", products: ["chat"], size_bytes: 3 * gb },
    { id: "chatty", name: "Chatty", kind: "chat", products: ["chat"], capabilities: { tools: false } },
    { id: "ears", name: "Ears", kind: "speech_to_text", products: ["chat"] },
  ]
  const cache = MeshClient.build(
    [
      { id: "gemma", capabilities: { tools: true, vision: true }, products: ["chat"], kind: "chat" },
      { id: "coder", capabilities: ["tools"], products: ["chat", "code"] },
      { id: "chatty", products: ["chat"], kind: "chat" },
      { id: "ears", products: ["chat"], kind: "speech_to_text", capabilities: { tools: true } },
      // Not in the catalog and without products: someone else's, named by the runtime.
      { id: "imported", name: "Imported", size_bytes: 5 },
    ],
    entries,
  )
  expect(cache.models.map((model) => [model.id, model.chat ?? false])).toEqual([
    ["coder", false],
    ["gemma", true],
  ])
  expect(cache.others?.map((model) => model.id)).toEqual(["chatty", "ears", "imported"])
  expect(cache.catalog?.map((entry) => entry.id)).toEqual(["coder"])
  expect(cache.shared?.map((entry) => entry.id)).toEqual(["gemma", "chatty", "ears"])
  expect(MeshClient.fromCavchat(cache)).toEqual([
    { id: "gemma", name: "Gemma", size: 3 * gb, context: 32_768, usable: true },
    { id: "chatty", name: "Chatty", kind: "chat", usable: false },
    { id: "ears", name: "Ears", kind: "speech_to_text", usable: false },
    { id: "imported", name: "Imported", size: 5, usable: false },
  ])
  // A CavChat model without a catalog entry is still CavChat's when it is removed.
  expect(MeshClient.findInstalled(cache, "imported")).toMatchObject({ usable: false, entry: { products: ["chat"] } })
  expect(MeshClient.findInstalled(cache, "coder")).toMatchObject({ usable: true, chat: false })
  expect(MeshClient.findInstalled(cache, "missing")).toBeUndefined()
})

test("CavCode lists the models the catalog gives it; older catalogs without products are all CavCode's", () => {
  expect(MeshClient.forCode({ products: ["chat", "code"] })).toBe(true)
  expect(MeshClient.forCode({ products: ["chat"] })).toBe(false)
  expect(MeshClient.forCode({})).toBe(true)
})

const sampling = { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0 }
const chat = (body: Record<string, unknown>) =>
  new Request("http://127.0.0.1:9/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

test("sampling defaults fill only what the request leaves unset", async () => {
  const added = await withSampling(chat({ model: "m", messages: [] }), { sampling })
  expect(JSON.parse(added!)).toEqual({ model: "m", messages: [], ...sampling })
  const kept = await withSampling(chat({ model: "m", temperature: 0.2 }), { sampling })
  expect(JSON.parse(kept!)).toMatchObject({ temperature: 0.2, top_p: 0.95, top_k: 20, min_p: 0 })
  expect(await withSampling(chat({ model: "m", ...sampling }), { sampling })).toBeUndefined()
  expect(await withSampling(chat({ model: "m" }), {})).toBeUndefined()
})

test("the entry's penalties, thoughts' budget and answer length are left to the runtime and the output limit", async () => {
  // cavs-mesh 0.9.15 and 0.9.16 apply the entry's penalties and budget where a request names none; serve ignores
  // `max_tokens` in an entry, which the output limit carries instead.
  const full = {
    ...sampling,
    max_tokens: 4096,
    repetition_penalty: 1.05,
    presence_penalty: 1.5,
    frequency_penalty: 0.1,
    repeat_last_n: 64,
    reasoning_budget: 512,
  }
  const body = JSON.parse((await withSampling(chat({ model: "m", max_tokens: 2048 }), { sampling: full }))!)
  expect(body).toEqual({ model: "m", max_tokens: 2048, ...sampling })
  // A penalty the request sets itself goes as it is.
  const set = JSON.parse((await withSampling(chat({ model: "m", presence_penalty: 0 }), { sampling: full }))!)
  expect(set.presence_penalty).toBe(0)
  expect(set.repetition_penalty).toBeUndefined()
})

test("the output limit is a quarter of the context up to 16 384, and never below the entry's answer length", () => {
  expect(outputLimit({ context: 32_768 })).toBe(8_192)
  expect(outputLimit({ context: 262_144 })).toBe(16_384)
  // qwen3-4b: 4096 asked, 16 384 already.
  expect(outputLimit({ context: 262_144, sampling: { max_tokens: 4096 } })).toBe(16_384)
  // command-r7b-7b: an 8K context would leave it 2048.
  expect(outputLimit({ context: 8_192, sampling: { max_tokens: 4096 } })).toBe(4_096)
  // Never more than the context.
  expect(outputLimit({ context: 2_048, sampling: { max_tokens: 4096 } })).toBe(2_048)
})

test("the pin is cavs-mesh 0.14.0 with its features; an idle runtime without them is replaced", () => {
  expect(MeshConfig.version).toBe("0.14.0")
  expect(MeshConfig.importer).toBe(2)
  expect([...MeshConfig.features]).toEqual([
    "sources",
    "range-install",
    "ollama-tensors",
    "ollama-quant",
    "repetition-penalty",
    "reasoning-budget",
    "delta-v2",
    "structured-output",
    "parallel-answers",
    "links",
  ])
  // 0.9.14 (CavCode 0.2.15 shipped 0.9.10): no penalties, no budget.
  const old = ["sources", "range-install", "ollama-tensors", "ollama-quant"]
  expect(Mesh.older({ api: 1, features: old, version: "0.9.14" })).toBe(true)
  expect(Mesh.older({ api: 1, features: [...MeshConfig.features], version: "0.9.18" })).toBe(true)
  // 0.9.22 (CavCode 0.2.20) does not read the newer model deltas.
  const before = [
    "sources",
    "range-install",
    "ollama-tensors",
    "ollama-quant",
    "repetition-penalty",
    "reasoning-budget",
  ]
  expect(Mesh.older({ api: 1, features: before, version: "0.9.22" })).toBe(true)
  // 0.10.1 (CavCode 0.2.21) answers one conversation at a time.
  expect(Mesh.older({ api: 1, features: [...before, "delta-v2"], version: "0.10.1" })).toBe(true)
  // 0.13.0 (CavCode 0.2.22) installs nothing from a link.
  const without = MeshConfig.features.filter((feature) => feature !== "links")
  expect(Mesh.older({ api: 1, features: without, version: "0.13.0" })).toBe(true)
  // A runtime with every feature: only its version can be older.
  expect(Mesh.older({ api: 1, features: [...MeshConfig.features], version: "0.13.0" })).toBe(true)
  expect(Mesh.older({ api: 1, features: [...MeshConfig.features], version: "0.14.0" })).toBe(false)
  expect(Mesh.older({ api: 1, features: [...MeshConfig.features, "later"], version: "0.14.1" })).toBe(false)
})

test("an entry that needs a feature the runtime lacks needs a newer CavCode, and is not offered", () => {
  const needs = { ...entry("thinks", 1, 1), requires: ["reasoning-budget"] }
  const before = { importer: 2, features: ["sources", "range-install", "ollama-tensors", "ollama-quant"] }
  const now = { importer: 2, features: [...MeshConfig.features] }
  expect(MeshClient.missingFeatures(needs, before)).toEqual(["reasoning-budget"])
  expect(MeshClient.needsNewer(needs, before)).toBe(true)
  expect(MeshClient.offered([needs], before)).toEqual([])
  expect(MeshClient.needsNewer(needs, now)).toBe(false)
  expect(MeshClient.offered([needs], now).map((item) => item.id)).toEqual(["thinks"])
  expect(MeshClient.needsNewer({ ...needs, importer_min: 3 }, now)).toBe(true)
})

test("what converting again downloads is the runtime's figure when it gives one", () => {
  const stale = {
    id: "m",
    name: "M",
    installed: true,
    reconvert: true,
    download_bytes: 575_000_000,
    convert: { type: "Q8_0" },
  } satisfies CatalogModel
  // Before 0.9.12: the version's download.
  expect(MeshClient.reconvertsFromStore(stale)).toBe(false)
  expect(MeshClient.downloadSize(stale)).toBe(575_000_000)
  expect(MeshClient.reconvertLabel(stale)).toBe("convert again · downloads 575 MB")
  // 0.9.12 onward: less what its downloads already hold.
  const part = { ...stale, reconvert_bytes: 200_000_000 }
  expect(MeshClient.downloadSize(part)).toBe(200_000_000)
  expect(MeshClient.reconvertLabel(part)).toBe("convert again · downloads 200 MB")
  expect(MeshClient.pullLine(part)).toBe("Converting M again (downloads 200 MB)")
  expect(MeshClient.reconvertMessage(part)).toContain("which downloads it again (200 MB)")
  // Every file already there: nothing to download, so it converts when used, without asking.
  const none = { ...stale, reconvert_bytes: 0 }
  expect(MeshClient.reconvertsFromStore(none)).toBe(true)
  expect(MeshClient.asksToReconvert(none)).toBe(false)
  expect(MeshClient.downloadSize(none)).toBe(0)
  expect(MeshClient.reconvertLabel(none)).toBe("converts again when used (nothing to download)")
})
