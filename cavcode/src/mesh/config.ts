// The pinned model runtime (cavcode/mesh.json): its version, API level and features, the hub, the hub's catalog file and
// the key every model must be signed by (cavchat-cloud docs/MODELS.md §2, §3, docs/SOURCES.md §6). The catalog itself
// comes from our backend: the runtime has its address built in, and the runtime folder's config.json can name another.
import mesh from "../../mesh.json"

export interface MeshTarget {
  readonly file: string
  readonly sha256: string
}

export const MeshConfig = {
  version: mesh.version,
  commit: mesh.commit,
  /**
   * The API level the pinned runtime serves (cavcode/script/bump-mesh.ts reads it from the binary). It is the lowest
   * level CavCode uses: a running runtime below it is replaced by the pinned one when idle.
   */
  api: mesh.api,
  /**
   * What the pinned runtime does beyond its API level (`sources`: catalog v5, models from their publishers). A running
   * runtime that lacks one of them is replaced by the pinned one when idle, like one below the API level.
   */
  features: mesh.features as readonly string[],
  /** The pinned runtime's importer version (SOURCES.md §6). */
  importer: mesh.importer,
  /** The CAVS DB hub: models of a `--catalog hub` and `cavsdb` sources (catalog v5) come from it. */
  hub: mesh.hub,
  catalogKey: mesh.catalog_key,
  signingKey: mesh.signing_key,
  targets: mesh.targets as Record<string, MeshTarget>,
}
