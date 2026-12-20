// The paths a session writes on (Strategy): the relay channel, or a direct connection. The outbox only sees this
// interface, so an `iroh` path is one more implementation.
import type { PathKind } from "./protocol"

export interface PathTransport {
  /** `relay`, or the direct connection's `conn` (base64url). */
  readonly id: string
  readonly kind: PathKind
  readonly alive: boolean
  /** Writes the frames of one message in order, as one unit. Rejects when the path is gone. */
  write(frames: readonly string[]): Promise<void>
}

export class PathClosed extends Error {
  constructor(readonly path: string) {
    super(`${path} path is closed`)
  }
}
