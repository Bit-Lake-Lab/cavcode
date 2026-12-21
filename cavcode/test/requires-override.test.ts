// A runtime named by CAVCODE_MESH_URL has no state file to say its features: CavCode asks its status, so a version
// whose `requires` names a feature that runtime lacks is still marked "needs a newer CavCode" (SOURCES.md §6). An older
// runtime ignores `requires`, so this check is what keeps CavCode from offering it.
import "./lib/home"
import { afterAll, expect, test } from "bun:test"
import { defaultCatalog, startFakeMesh } from "./fake/mesh"

const catalog = defaultCatalog.map((entry) =>
  entry.id === "hf-test" ? { ...entry, requires: ["ollama-tensors"] } : entry,
)
const mesh = startFakeMesh({ features: ["sources", "range-install"], catalog })
process.env.CAVCODE_MESH_URL = mesh.url
process.env.CAVCODE_MESH_TOKEN = mesh.token

const { MeshClient } = await import("../src/mesh/client")

afterAll(() => mesh.stop())

test("the features of a runtime named by CAVCODE_MESH_URL come from its status", async () => {
  const info = await MeshClient.catalogInfo()
  expect(info.features).toEqual(["sources", "range-install"])
  const entry = info.models.find((model) => model.id === "hf-test")!
  expect(MeshClient.missingFeatures(entry, info)).toEqual(["ollama-tensors"])
  expect(MeshClient.needsNewer(entry, info)).toBe(true)
  expect(MeshClient.offered(info.models, info).map((model) => model.id)).not.toContain("hf-test")
  expect(
    MeshClient.recommended(
      info.models.filter((model) => model.id === "hf-test"),
      info,
    ),
  ).toBeUndefined()
})
