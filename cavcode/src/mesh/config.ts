// The pinned model runtime (cavcode/mesh.json): its version, the hub and the key every model must be signed by.
import mesh from "../../mesh.json"

export interface MeshTarget {
  readonly file: string
  readonly sha256: string
}

export const MeshConfig = {
  version: mesh.version,
  commit: mesh.commit,
  hub: mesh.hub,
  signingKey: mesh.signing_key,
  targets: mesh.targets as Record<string, MeshTarget>,
}
