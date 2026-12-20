// cavcode-path/1 (cavchat-cloud docs/DIRECT.md §3): the tunnel kinds that negotiate a direct path inside the relay
// channel, their limits and timings. Everything here is plain data; the modules next to it do the work.

export const version = 1

/**
 * The paths a channel's data can travel on: the relay, `lan` (a TCP connection on this network), `iroh` (a QUIC stream
 * of the p2p engine, same preamble and frames), and `local` (a session without the relay, DIRECT.md §5.4).
 */
export type PathKind = "relay" | "lan" | "iroh" | "local"

/** The direct kinds whose connections use the keys and frames of cavcode-path/1. */
export type DirectKind = "lan" | "iroh"

/** The path id of the relay channel; a direct connection's path id is its `conn`, base64url. */
export const RELAY = "relay"

export interface LanCandidate {
  readonly host: string
  readonly port: number
}

/** The host's p2p endpoint in an offer (§4.2): the client dials it with these hints. */
export interface IrohCandidate {
  readonly endpoint_id: string
  readonly relay_url: string | null
  readonly direct_addrs: readonly string[]
}

export type Refusal = "disabled" | "unavailable" | "busy"

export const timing = {
  /** An offer must be used within this long after it is sent (§3.2). */
  offer: 60_000,
  /** Preamble and frame 0 must arrive within this long after the TCP connection opens (§1 rule 5). */
  handshake: 5_000,
  /** A direct connection sends `path.ping` after this long without sending anything (§3.7). */
  idle: 15_000,
  /** A direct connection with nothing received for this long is lost (§3.7). */
  silence: 45_000,
  /** A side that started a planned switch back and has not seen the other's after this long treats it as lost (§3.6). */
  switchBack: 10_000,
  /**
   * An `iroh` connection must be on a direct path within this long after `path.auth`, and goes back to the relay after
   * this long through an iroh relay (§4.3 step 3).
   */
  directWait: 10_000,
  /** How long a session on a direct path outlives its relay socket, waiting for `path.resume` (§3.8). */
  grace: 600_000,
  /**
   * Path reports wait this long and send the path as it is then, so changes in a row make one report, and a report
   * rarely crosses the relay's `close` of a channel the app just left (the relay ignores those).
   */
  report: 1_000,
}

export type Timing = typeof timing

export const limits = {
  /** Unexpired offers per channel (§1 rule 4). */
  offers: 4,
  /** LAN candidates in an offer (§3.2), and direct addresses in its `iroh` part. */
  candidates: 8,
  /** Connections in handshake at once on the listener (§1 rule 5). */
  handshakes: 16,
  /** Of those, from one source: an IPv4 address or an IPv6 /64 (§1 rule 5). */
  handshakesPerSource: 4,
  /** Failed handshakes from one source (IPv4 address, IPv6 /64) within `throttleWindow` before it is refused for `throttleBlock`. */
  throttleFailures: 10,
  throttleWindow: 60_000,
  throttleBlock: 60_000,
  /** Sources the throttle remembers; the oldest is forgotten beyond this. */
  throttleAddresses: 1024,
  /** Largest frame plaintext, and the range of a frame's length field (ciphertext and tag) (§3.4). */
  plaintext: 1_048_576,
  frameMin: 17,
  frameMax: 1_048_592,
  /** Frame 0 carries only `path.auth`; anything bigger fails the handshake before it is buffered. */
  handshakeFrame: 4096,
  /** Messages waiting for their path's turn, per path, in bytes (§3.6). */
  held: 16 * 1024 * 1024,
  /** Bytes queued on a direct socket beyond which the next message waits for it to drain. */
  writeHighWater: 1024 * 1024,
  /** Bytes queued on a direct socket beyond which the peer is too slow and the connection is lost. */
  writeMax: 32 * 1024 * 1024,
}

/** QUIC application close codes on `cavcode/path/1` and `cavcode/local/1` (§4.3); any other code reads as a loss. */
export const closeCodes = {
  normal: 0,
  notAllowed: 1,
  certificate: 2,
  revoked: 3,
  expired: 4,
  shutdown: 5,
  limit: 6,
  timeout: 7,
} as const

export type Message = Record<string, unknown> & { readonly t?: unknown }

/** `path.*` kinds; a kind this version does not know is ignored, as every other unknown tunnel kind is. */
export const kinds = {
  hello: "path.hello",
  offer: "path.offer",
  candidates: "path.candidates",
  switch: "path.switch",
  lost: "path.lost",
  resume: "path.resume",
  resumed: "path.resumed",
  auth: "path.auth",
  ping: "path.ping",
  pong: "path.pong",
  cert: "path.cert",
  info: "path.info",
} as const

export const isPathMessage = (message: Message) => typeof message.t === "string" && message.t.startsWith("path.")

export function offerMessage(input: {
  readonly offer: string
  readonly secret: string
  readonly lan: readonly LanCandidate[]
  readonly iroh?: IrohCandidate
}): Message {
  return {
    t: kinds.offer,
    v: version,
    offer: input.offer,
    secret: input.secret,
    expires_in: timing.offer / 1000,
    lan: input.lan,
    ...(input.iroh ? { iroh: input.iroh } : {}),
  }
}

export const refusalMessage = (refused: Refusal): Message => ({ t: kinds.offer, v: version, refused })

/** The last message a side writes on its current path in one direction; `conn` names the direct connection. */
export function switchMessage(path: PathKind, conn?: string): Message {
  return conn ? { t: kinds.switch, v: version, path, conn } : { t: kinds.switch, v: version, path }
}

export const lostMessage = (conn: string, reason: string): Message => ({ t: kinds.lost, v: version, conn, reason })

export const resumedMessage = (ok: boolean): Message => ({ t: kinds.resumed, v: version, ok })

export const authMessage = (role: "host" | "client"): Message => ({ t: kinds.auth, v: version, role })

export const pingMessage: Message = { t: kinds.ping, v: version }
export const pongMessage: Message = { t: kinds.pong, v: version }

/**
 * The paths a `path.hello` lists, or undefined when it is not one this version understands. A hello of this version
 * without a usable list lists nothing: it still gets an answer (a refusal), as every hello does (§3.2).
 */
export function helloPaths(message: Message): readonly string[] | undefined {
  if (message.t !== kinds.hello || message.v !== version) return undefined
  if (!Array.isArray(message.paths)) return []
  return message.paths.filter((path): path is string => typeof path === "string").slice(0, 8)
}

/** An endpoint id as iroh prints it: 64 lowercase hex digits. */
export const isEndpointID = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value)

/** The endpoint a `path.hello` that lists `iroh` announces (§4.2); undefined when it has none or a malformed one. */
export function helloEndpoint(message: Message): string | undefined {
  const iroh = message.iroh
  if (!iroh || typeof iroh !== "object" || Array.isArray(iroh)) return undefined
  const id = (iroh as Record<string, unknown>).endpoint_id
  return isEndpointID(id) ? id : undefined
}

/** Where a `path.switch` moves its direction: `relay`, or the `conn` of a direct connection. */
export function switchTarget(message: Message): { readonly path: string; readonly conn?: string } | undefined {
  if (message.t !== kinds.switch || message.v !== version || typeof message.path !== "string") return undefined
  if (message.path === RELAY) return { path: RELAY }
  return typeof message.conn === "string" ? { path: message.path, conn: message.conn } : undefined
}

/** Parses a tunnel message; anything but a JSON object is not one. */
export function parseMessage(text: string): Message | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Message) : undefined
}
