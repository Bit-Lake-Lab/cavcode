// The /download dialog (FORK.md §6, cavchat-cloud docs/SOURCES.md §9): its rows for catalog v5 entries (where a model
// comes from, retired models, those that need a newer CavCode, too large ones), and the licence view, rendered
// without a terminal.
import "./lib/home"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import type { CatalogModel } from "../src/mesh/types"
import { catalogOptions, sizeLine, status } from "../src/tui/catalog-options"
import { License } from "../src/tui/models"

const entry = (id: string, more: Partial<CatalogModel> = {}): CatalogModel => ({
  id,
  name: id.toUpperCase(),
  version: 1,
  size_bytes: 523_000_000,
  context_length: 32768,
  min_ram_gb: 2,
  products: ["chat", "code"],
  publisher: "ollama",
  importer_min: 1,
  ...more,
})
const view = (installed: string[] = [], more = {}) => ({
  installed: new Set(installed),
  downloading: () => false,
  ram: 16,
  ...more,
})

test("a row says where the model comes from", () => {
  expect(sizeLine(entry("a"))).toBe("523 MB · 32k context · from Ollama")
  expect(sizeLine(entry("b", { publisher: "hf", capabilities: { vision: true } }))).toBe(
    "523 MB · 32k context · images · from Hugging Face",
  )
  // Our own hub's models (and a hub's catalog) name no publisher.
  expect(sizeLine(entry("c", { publisher: "cavsdb" }))).toBe("523 MB · 32k context")
  expect(sizeLine(entry("d", { publisher: undefined, sources: [{ kind: "hf" }] }))).toContain("from Hugging Face")
})

test("the rows: installed, available, retired only while installed, newer CavCode, too large", () => {
  const models = [
    entry("installed"),
    entry("update", { update_available: true, update_bytes: 683_000_000 }),
    entry("update-unknown", { update_available: true, download_bytes: 3_580_000_000 }),
    entry("available", { recommended: { code: "small" } }),
    entry("retired", { retired: true }),
    entry("retired-here", { retired: true }),
    entry("future", { importer_min: 2 }),
    entry("huge", { min_ram_gb: 512 }),
  ]
  const options = catalogOptions(
    { models, importer: 1 },
    view(["installed", "update", "update-unknown", "retired-here"], { model: "installed" }),
  )
  const rows = Object.fromEntries(options.map((option) => [option.value.id, option]))
  expect(Object.keys(rows)).toEqual([
    "installed",
    "update",
    "update-unknown",
    "available",
    "retired-here",
    "future",
    "huge",
  ])
  expect(rows.installed).toMatchObject({
    category: "Installed",
    description: "523 MB · 32k context · from Ollama · default",
  })
  // An update says what it downloads on this computer (SOURCES.md §9), else the whole model.
  expect(rows.update!.description).toEndWith("update · downloads 683 MB")
  expect(rows["update-unknown"]!.description).toEndWith("update · downloads 3.6 GB")
  expect(rows.available).toMatchObject({ category: "Available", disabled: false })
  expect(rows.available!.description).toEndWith("recommended for small computers")
  expect(rows["retired-here"]).toMatchObject({ category: "Installed" })
  expect(rows["retired-here"]!.description).toEndWith("retired: no longer offered, remove only (ctrl+d)")
  expect(rows.future).toMatchObject({ category: "Needs a newer CavCode", disabled: false })
  expect(rows.future!.description).toEndWith("needs a newer CavCode (cavcode upgrade)")
  expect(rows.huge).toMatchObject({ category: "Too large for this computer", disabled: true })
  // An install in progress says so, whatever else is true.
  expect(status(entry("available"), view([], { downloading: () => true }), { importer: 1 })).toBe("installing")
  // An update that needs a newer CavCode is not offered as one.
  expect(status(entry("u", { update_available: true, importer_min: 3 }), view(["u"]), { importer: 1 })).toBe(
    "update needs a newer CavCode",
  )
})

test("a version that needs a runtime feature this one lacks is marked, never offered (SOURCES.md §6)", () => {
  const runtime = { importer: 1, features: ["sources", "range-install"] }
  const models = [
    entry("tensors", { requires: ["ollama-tensors"] }),
    entry("has", { requires: ["sources"] }),
    entry("odd", { requires: "ollama-tensors" as never }),
  ]
  const rows = Object.fromEntries(
    catalogOptions({ models, ...runtime }, view()).map((option) => [option.value.id, option]),
  )
  expect(rows.tensors).toMatchObject({ category: "Needs a newer CavCode" })
  expect(rows.tensors!.description).toEndWith("needs a newer CavCode (cavcode upgrade)")
  expect(rows.has).toMatchObject({ category: "Available" })
  // A malformed `requires` is ignored rather than breaking the dialog.
  expect(rows.odd).toMatchObject({ category: "Available" })
  // With the runtime's features unknown, nothing is marked: the runtime still refuses what it cannot install.
  expect(status(entry("t", { requires: ["ollama-tensors"] }), view(), { importer: 1 })).toBe("")
  // An installed model whose update needs the feature says so instead of offering the update.
  expect(status(entry("u", { update_available: true, requires: ["ollama-tensors"] }), view(["u"]), runtime)).toBe(
    "update needs a newer CavCode",
  )
})

test("a model to convert again says whether that downloads it, and how much (SOURCES.md §6)", () => {
  const keep = entry("keep", {
    installed: true,
    reconvert: true,
    convert: { type: "keep" },
    download_bytes: 3_580_000_000,
  })
  const quant = entry("quant", {
    installed: true,
    reconvert: true,
    convert: { type: "Q8_0" },
    download_bytes: 575_000_000,
  })
  const tensors = entry("tensors", {
    installed: true,
    reconvert: true,
    convert: { type: "keep" },
    sources: [{ kind: "ollama", layers: { files: [{ name: "a" }] } }],
    download_bytes: 113_000_000,
  })
  const rows = Object.fromEntries(
    catalogOptions({ models: [keep, quant, tensors], importer: 2 }, view(["keep", "quant", "tensors"])).map(
      (option) => [option.value.id, option],
    ),
  )
  expect(rows.keep!.description).toEndWith("converts again when used (nothing to download)")
  expect(rows.quant!.description).toEndWith("convert again · downloads 575 MB")
  // Ollama's one file per tensor is downloaded again even when kept as it is.
  expect(rows.tensors!.description).toEndWith("convert again · downloads 113 MB")
  // An update converts anyway, as it installs: the update is what the row offers.
  expect(status({ ...quant, update_available: true, update_bytes: 10_000_000 }, view(["quant"]), { importer: 2 })).toBe(
    "update · downloads 10.0 MB",
  )
})

test("the licence view shows the publisher's text under the licence's name and link", async () => {
  const theme = { text: { base: "#ffffff", muted: "#888888" } }
  const app = await testRender(
    () => (
      <License
        context={{ theme } as never}
        name="Qwen3 0.6B"
        named="Apache-2.0 · https://www.apache.org/licenses/LICENSE-2.0"
        text={"Apache License\nVersion 2.0, January 2004"}
      />
    ),
    { width: 80, height: 30 },
  )
  await app.renderOnce()
  const frame = app.captureCharFrame()
  expect(frame).toContain("Qwen3 0.6B: licence")
  expect(frame).toContain("Apache-2.0 · https://www.apache.org/licenses/LICENSE-2.0")
  expect(frame).toContain("Apache License")
  expect(frame).toContain("Version 2.0, January 2004")
  expect(frame).toContain("Esc closes")
  app.renderer.destroy()
})
