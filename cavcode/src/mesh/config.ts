// The pinned model runtime (cavcode/mesh.json): its version and API level, the hub, the catalog file and the key every
// model must be signed by (cavchat-cloud docs/MODELS.md §2, §3).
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
  hub: mesh.hub,
  catalogKey: mesh.catalog_key,
  signingKey: mesh.signing_key,
  targets: mesh.targets as Record<string, MeshTarget>,
}
