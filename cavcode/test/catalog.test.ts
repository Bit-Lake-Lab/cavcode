// The first-run pick over catalogs with missing tiers, and the model card's sampling defaults on requests.
import "./lib/home"
import { expect, test } from "bun:test"
import { MeshClient } from "../src/mesh/client"
import type { CatalogModel } from "../src/mesh/types"
import { withSampling } from "../src/plugins/provider"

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
