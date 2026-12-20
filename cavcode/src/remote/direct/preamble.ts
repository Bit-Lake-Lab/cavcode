// The first bytes a client writes on a direct connection (DIRECT.md §3.5, §4.3):
//   "CVP1" || type || offer (16) || conn (16), 37 bytes. Type 0x01 on a LAN socket, 0x03 on an iroh stream.
import type { DirectKind } from "./protocol"

export const magic = new Uint8Array([0x43, 0x56, 0x50, 0x31]) // "CVP1"
export const preambleTypes: Readonly<Record<DirectKind, number>> = { lan: 0x01, iroh: 0x03 }
export const pathPreambleLength = 37

export interface PathPreamble {
  readonly offer: Uint8Array
  readonly conn: Uint8Array
}

export function encodePathPreamble(kind: DirectKind, offer: Uint8Array, conn: Uint8Array) {
  if (offer.length !== 16 || conn.length !== 16) throw new Error("offer and conn are 16 bytes")
  const bytes = new Uint8Array(pathPreambleLength)
  bytes.set(magic, 0)
  bytes[4] = preambleTypes[kind]
  bytes.set(offer, 5)
  bytes.set(conn, 21)
  return bytes
}

/** The preamble's type byte once the first 5 bytes are in, or undefined when they are not "CVP1" and a type. */
export function preambleType(head: Uint8Array): number | undefined {
  if (head.length < 5) return undefined
  for (let i = 0; i < magic.length; i++) if (head[i] !== magic[i]) return undefined
  return head[4]
}

/** The offer and conn of a preamble of the given kind, or undefined when it is not one. */
export function decodePathPreamble(kind: DirectKind, bytes: Uint8Array): PathPreamble | undefined {
  if (bytes.length !== pathPreambleLength || preambleType(bytes) !== preambleTypes[kind]) return undefined
  return { offer: bytes.slice(5, 21), conn: bytes.slice(21, 37) }
}
