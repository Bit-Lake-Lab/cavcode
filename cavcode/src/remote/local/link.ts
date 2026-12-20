// The message layer of a local session (DIRECT.md §5.4 step 5): `length (u32 big-endian) || UTF-8 JSON`, at most
// 1,048,576 bytes, on a QUIC stream the engine already encrypts and authenticates between two certified endpoint keys.
// It keeps the stream alive like a direct connection (§3.7): `path.ping` after 15 s without sending, `path.pong` to
// each ping, and a loss after 45 s without receiving.
import type { Clock, Timer } from "../direct/clock"
import { kinds, limits, type Message, parseMessage, pingMessage, pongMessage, type Timing } from "../direct/protocol"
import type { ByteStream } from "../direct/stream"

export interface LinkEvents {
  message(message: Message): void
  /** The link ended: closed by the peer or the engine (with why), silent, a bad message, a peer too slow. Once. */
  closed(reason: string): void
}

/** The length field and the JSON of one message. */
export function encodeMessage(text: string) {
  const body = Buffer.from(text, "utf8")
  const frame = Buffer.allocUnsafe(4 + body.length)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  return frame
}

/** Splits a byte stream into messages of at most `max` bytes; a longer length field throws. */
export class MessageDecoder {
  private chunks: Buffer[] = []
  private size = 0

  constructor(private readonly max: number = limits.plaintext) {}

  push(chunk: Uint8Array): string[] {
    if (chunk.length) {
      this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      this.size += chunk.length
    }
    const out: string[] = []
    for (;;) {
      if (this.size < 4) return out
      const head = this.peek(4)
      const length = head.readUInt32BE(0)
      if (length > this.max) throw new Error("message too large")
      if (this.size < 4 + length) return out
      const frame = this.take(4 + length)
      out.push(frame.subarray(4).toString("utf8"))
    }
  }

  private peek(n: number) {
    if (this.chunks[0]!.length >= n) return this.chunks[0]!.subarray(0, n)
    return Buffer.concat(this.chunks, this.size).subarray(0, n)
  }

  private take(n: number) {
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks, this.size)
    const frame = Buffer.from(all.subarray(0, n))
    const rest = all.subarray(n)
    this.chunks = rest.length ? [rest] : []
    this.size = rest.length
    return frame
  }
}

export class LocalLink {
  private readonly decoder = new MessageDecoder()
  private events?: LinkEvents
  private early: Uint8Array[] = []
  private open = true
  private lastSent: number
  private lastReceived: number
  private timer?: Timer
  private drained: (() => void)[] = []

  constructor(
    private readonly stream: ByteStream,
    private readonly clock: Clock,
    private readonly timing: Pick<Timing, "idle" | "silence">,
  ) {
    this.lastSent = this.lastReceived = clock.now()
    stream.listen({
      data: (chunk) => (this.events ? this.receive(chunk) : this.early.push(chunk)),
      drain: () => this.release(),
      closed: (error) => this.end(error ? error.message : "closed"),
    })
  }

  get alive() {
    return this.open
  }

  start(events: LinkEvents) {
    this.events = events
    this.schedule()
    const early = this.early
    this.early = []
    for (const chunk of early) this.receive(chunk)
  }

  /** Writes messages in order; waits while the stream holds too much, and drops a peer that lets far too much pile up. */
  async send(texts: readonly string[]) {
    if (!this.open) return
    for (const text of texts) this.stream.write(encodeMessage(text))
    this.lastSent = this.clock.now()
    if (this.stream.buffered > limits.writeMax) return this.fail("slow")
    if (this.stream.buffered > limits.writeHighWater) await new Promise<void>((resolve) => this.drained.push(resolve))
  }

  /** Closes the stream now, telling the peer why with `code`. Not reported as a loss. */
  close(code?: number) {
    if (!this.open) return
    this.finish()
    this.stream.destroy(code)
  }

  private fail(reason: string) {
    if (!this.open) return
    this.stream.destroy()
    this.end(reason)
  }

  private end(reason: string) {
    if (!this.open) return
    const events = this.events
    this.finish()
    events?.closed(reason)
  }

  private finish() {
    this.open = false
    this.timer?.cancel()
    this.release()
  }

  private release() {
    const waiting = this.drained
    this.drained = []
    for (const resolve of waiting) resolve()
  }

  private receive(chunk: Uint8Array) {
    if (!this.open) return
    let texts: string[]
    try {
      texts = this.decoder.push(chunk)
    } catch {
      return this.fail("protocol")
    }
    if (!texts.length) return
    this.lastReceived = this.clock.now()
    for (const text of texts) {
      if (!this.open) return
      const message = parseMessage(text)
      if (!message) return this.fail("protocol")
      if (message.t === kinds.ping) void this.send([JSON.stringify(pongMessage)])
      else if (message.t !== kinds.pong) this.events?.message(message)
    }
  }

  private schedule() {
    this.timer?.cancel()
    if (!this.open) return
    const due = Math.min(this.lastSent + this.timing.idle, this.lastReceived + this.timing.silence)
    this.timer = this.clock.after(Math.max(0, due - this.clock.now()), () => this.tick())
  }

  private tick() {
    if (!this.open) return
    const now = this.clock.now()
    if (now - this.lastReceived >= this.timing.silence) return this.fail("silent")
    if (now - this.lastSent >= this.timing.idle) void this.send([JSON.stringify(pingMessage)])
    this.schedule()
  }
}
