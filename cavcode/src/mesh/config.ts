// The pinned model runtime (cavcode/mesh.json): its version, the API level CavCode needs from a running one, the hub,
// the catalog file and the key every model must be signed by (cavchat-cloud docs/MODELS.md §2, §3).
import mesh from "../../mesh.json"

export interface MeshTarget {
  readonly file: string
  readonly sha256: string
}

export const MeshConfig = {
  version: mesh.version,
  commit: mesh.commit,
  /** The lowest runtime API level CavCode uses; an older runtime is replaced when it is idle. */
  api: mesh.api,
  hub: mesh.hub,
  catalogKey: mesh.catalog_key,
  signingKey: mesh.signing_key,
  targets: mesh.targets as Record<string, MeshTarget>,
}
