// One verified direct connection (DIRECT.md §3.4, §3.7): frames both ways on a byte stream, the keepalive, and the
// ways it is lost. It is a PathTransport, so the session's outbox writes on it like on the relay.
import type { Clock, Timer } from "./clock"
import { FrameDecoder, FrameOpener, FrameSealer } from "./frames"
import { verifyResumeProof, wipe } from "./keys"
import { PathClosed, type PathTransport } from "./paths"
import { type DirectKind, kinds, limits, type Message, pingMessage, pongMessage, type Timing } from "./protocol"
import type { ByteStream } from "./stream"

/** What a passed handshake hands over: the stream, its frame state, and what the session needs to resume. */
export interface Verified {
  readonly kind: DirectKind
  /** The client's `conn`, base64url: the connection's path id. */
  readonly conn: string
  /** The offer it used, base64url, and the resume key derived from its secret (§3.8). */
  readonly offer: string
  readonly resumeKey: Uint8Array
  readonly stream: ByteStream
  /** Host to client, counting from 0. */
  readonly sealer: FrameSealer
  /** Client to host, past frame 0. */
  readonly opener: FrameOpener
  /** Holds whatever arrived after frame 0. */
  readonly decoder: FrameDecoder
}

export interface ConnectionEvents {
  message(message: Message, size: number): void
  /** The connection died without a planned close: error, close, silence, a bad frame, a peer too slow. Called once. */
  lost(reason: string): void
  /** An `iroh` connection's route changed: it may carry traffic only while `direct` (DIRECT.md §4.3 step 3). */
  route?(): void
}

type State = "new" | "open" | "retired" | "closed"

export class DirectConnection implements PathTransport {
  readonly id: string
  readonly kind: DirectKind
  readonly offer: string
  private readonly resumeKey: Uint8Array
  private readonly stream: ByteStream
  private readonly sealer: FrameSealer
  private readonly opener: FrameOpener
  private readonly decoder: FrameDecoder
  private events?: ConnectionEvents
  private state: State = "new"
  private lastSent: number
  private lastReceived: number
  private timer?: Timer
  private drained: (() => void)[] = []

  constructor(
    verified: Verified,
    private readonly clock: Clock,
    private readonly timing: Pick<Timing, "idle" | "silence">,
  ) {
    this.id = verified.conn
    this.kind = verified.kind
    this.offer = verified.offer
    this.resumeKey = verified.resumeKey
    this.stream = verified.stream
    this.sealer = verified.sealer
    this.opener = verified.opener
    this.decoder = verified.decoder
    this.lastSent = this.lastReceived = clock.now()
    this.stream.listen({
      data: (chunk) => this.receive(chunk),
      drain: () => this.release(),
      closed: (error) => this.fail(error ? "error" : "closed"),
      route: () => {
        if (this.state === "open") this.events?.route?.()
      },
    })
  }

  get alive() {
    return this.state === "new" || this.state === "open"
  }

  /** Whether traffic may move onto this connection now: always on `lan`; on `iroh` only on an IP path (§4.3). */
  get direct() {
    return this.stream.direct !== false
  }

  /** On `iroh`: whether the peer is on this network or on the internet, for the status (§3.9). */
  get network() {
    return this.stream.network ?? undefined
  }

  /** Starts delivering messages (what arrived since the handshake first) and the keepalive. */
  start(events: ConnectionEvents) {
    if (this.state !== "new") return
    this.events = events
    this.state = "open"
    this.schedule()
    this.receive(new Uint8Array(0))
  }

  /**
   * Writes the frames of one message back to back, then waits while the socket holds more than its high-water mark.
   * A peer that lets more than `writeMax` pile up is too slow, and the connection is lost.
   */
  async write(frames: readonly string[]) {
    if (!this.alive) throw new PathClosed(this.id)
    for (const frame of frames) this.stream.write(this.sealer.seal(frame))
    this.lastSent = this.clock.now()
    if (this.stream.buffered > limits.writeMax) return this.fail("slow")
    if (this.stream.buffered > limits.writeHighWater) await new Promise<void>((resolve) => this.drained.push(resolve))
    if (!this.alive) throw new PathClosed(this.id)
  }

  /** Whether `proof` proves, for `channel`, the offer this connection used (§3.8), in constant time. */
  proves(channel: string, proof: Uint8Array) {
    return this.alive && verifyResumeProof(this.resumeKey, channel, proof)
  }

  /** A planned close: what is queued goes out, then the stream ends. No loss is reported. */
  retire() {
    if (!this.alive) return
    this.finish("retired")
    this.stream.end()
  }

  /** Closes at once without reporting a loss: the session decided. */
  close() {
    if (this.state === "closed") return
    const wasAlive = this.alive
    this.finish("closed")
    if (wasAlive) this.stream.destroy()
  }

  /** The connection is lost: it closes and the session hears it once. */
  fail(reason: string) {
    if (!this.alive) return
    const events = this.events
    this.close()
    events?.lost(reason)
  }

  private finish(state: State) {
    this.state = state
    this.timer?.cancel()
    wipe(this.resumeKey)
    this.release()
  }

  private release() {
    const waiting = this.drained
    this.drained = []
    for (const resolve of waiting) resolve()
  }

  private receive(chunk: Uint8Array) {
    if (this.state === "new") {
      // Not started yet: hold the bytes; a peer that floods before the session takes the connection is dropped.
      this.decoder.append(chunk)
      if (this.decoder.pending > 2 * limits.frameMax) this.fail("protocol")
      return
    }
    if (this.state !== "open") return
    let frames: Uint8Array[]
    try {
      frames = this.decoder.push(chunk)
    } catch {
      return this.fail("protocol")
    }
    if (!frames.length) return
    this.lastReceived = this.clock.now()
    for (const sealed of frames) {
      if (this.state !== "open") return
      let opened: { message: Message; size: number }
      try {
        opened = this.opener.open(sealed)
      } catch {
        return this.fail("protocol")
      }
      const { message } = opened
      if (message.t === kinds.ping) void this.write([JSON.stringify(pongMessage)]).catch(() => {})
      else if (message.t === kinds.pong || message.t === kinds.auth) continue
      else this.events?.message(message, opened.size)
    }
  }

  /** One timer for both rules: a ping after `idle` without sending, a loss after `silence` without receiving. */
  private schedule() {
    this.timer?.cancel()
    if (this.state !== "open") return
    const due = Math.min(this.lastSent + this.timing.idle, this.lastReceived + this.timing.silence)
    this.timer = this.clock.after(Math.max(0, due - this.clock.now()), () => this.tick())
  }

  private tick() {
    if (this.state !== "open") return
    const now = this.clock.now()
    if (now - this.lastReceived >= this.timing.silence) return this.fail("silent")
    if (now - this.lastSent >= this.timing.idle) void this.write([JSON.stringify(pingMessage)]).catch(() => {})
    this.schedule()
  }
}
