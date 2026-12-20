// One QUIC stream of the p2p engine as a ByteStream, so the path handshake and the direct connection run on it exactly
// as on a LAN socket (DIRECT.md §4.3). Writes go one at a time, each answered once QUIC took the bytes (the engine's
// back-pressure: a peer that stops reading stops the writer); `buffered` counts what is not answered yet. It also
// carries the stream's route (direct, through an iroh relay, none), which the session needs for the only-direct rule.
import { closeCodes } from "../direct/protocol"
import type { ByteStream, StreamHandlers } from "../direct/stream"
import type { Engine, Network, Route, StreamDescription } from "./engine"
import { EngineError } from "./sidecar"

/** The most bytes one `write` command carries (the engine takes up to 2 MiB; the line is base64 of it). */
const chunk = 512 * 1024

/** After the sidecar answers `BUSY` (too many bytes waiting for it), the write is tried again this much later. */
const busyRetryMs = 50

/** How long a side that finished its direction waits for the peer to finish too before it closes the stream. */
const lingerMs = 5_000

/**
 * The most bytes kept for a stream nobody reads yet (between `stream_opened` and the reader taking it). The first
 * messages of either path are far smaller; a peer that sends more is closed with code 6 instead of growing memory.
 */
export const earlyLimit = 2 * 1024 * 1024

export class EngineStream implements ByteStream {
  readonly streamID: number
  readonly endpointID: string
  private handlers?: StreamHandlers
  private early: Uint8Array[] = []
  private earlyBytes = 0
  private queue: Uint8Array[] = []
  private queued = 0
  private writing = false
  private ending = false
  private finished = false
  private closed = false
  private failure?: Error
  private ended?: { readonly reason: string; readonly code?: number }
  private linger?: ReturnType<typeof setTimeout>
  private route: Route
  private net: Network
  private rtt?: number

  constructor(
    private readonly engine: Engine,
    description: StreamDescription,
  ) {
    this.streamID = description.stream_id
    this.endpointID = description.endpoint_id
    this.route = description.path
    this.net = description.network
    this.rtt = description.rtt_ms
  }

  /** The remote endpoint id: what the LAN socket's address is for the listener. */
  get remoteAddress() {
    return this.endpointID
  }

  get buffered() {
    return this.queued
  }

  /** Whether traffic may move to this stream now: its connection uses an IP path, not an iroh relay (§4.3 step 3). */
  get direct() {
    return this.route === "direct"
  }

  get path(): Route {
    return this.route
  }

  get network(): Network {
    return this.net
  }

  get rttMs() {
    return this.rtt
  }

  get isClosed() {
    return this.closed
  }

  /** Why the stream closed, once it did: `closed`, `peer_closed` with the peer's code, `lost`, `revoked`, … */
  get closedBy() {
    return this.ended
  }

  write(bytes: Uint8Array) {
    if (this.closed || this.ending || !bytes.length) return
    this.queue.push(bytes)
    this.queued += bytes.length
    void this.pump()
  }

  end() {
    if (this.closed || this.ending) return
    this.ending = true
    if (!this.writing && !this.queue.length) this.finish()
  }

  destroy(code: number = closeCodes.normal) {
    if (this.closed) return
    void this.engine.closeStream(this.streamID, code).catch(() => {})
    this.gone("closed")
  }

  listen(next: StreamHandlers) {
    this.handlers = next
    const early = this.early
    this.early = []
    this.earlyBytes = 0
    for (const bytes of early) next.data(bytes)
    if (this.closed) next.closed(this.failure)
  }

  // --- Engine events, routed by Engine.

  /** @internal */ received(base64: string) {
    if (this.closed || !base64) return
    const bytes = Buffer.from(base64, "base64")
    if (this.handlers) return this.handlers.data(bytes)
    this.earlyBytes += bytes.length
    if (this.earlyBytes > earlyLimit) {
      this.early = []
      this.earlyBytes = 0
      void this.engine.closeStream(this.streamID, closeCodes.limit).catch(() => {})
      return this.gone("unread", closeCodes.limit)
    }
    this.early.push(bytes)
  }

  /** @internal */ routed(route: Route, network: Network, rtt?: number) {
    this.route = route
    this.net = network
    this.rtt = rtt
    this.handlers?.route?.()
  }

  /**
   * @internal The peer finished its direction: like a socket without half-open, this side finishes too. The side that
   * finished first closes when the other's end arrives, since by then it has read everything; the other waits for it.
   */
  peerEnded() {
    if (this.finished) return this.close()
    this.end()
  }

  /** @internal The stream is gone: by this side, by the peer (with its code), lost, or the engine stopped. */
  gone(reason: string, code?: number) {
    if (this.closed) return
    this.closed = true
    this.ended = { reason, ...(code === undefined ? {} : { code }) }
    if (this.linger) clearTimeout(this.linger)
    this.queue = []
    this.queued = 0
    const clean = reason === "closed" || (reason === "peer_closed" && (code === undefined || code === 0))
    this.failure = clean ? undefined : new Error(code === undefined ? reason : `${reason} (${code})`)
    this.handlers?.closed(this.failure)
  }

  private async pump() {
    if (this.writing) return
    this.writing = true
    try {
      while (this.queue.length && !this.closed) {
        const bytes = this.take()
        try {
          await this.engine.write(this.streamID, bytes)
        } catch (error) {
          // The sidecar holds too much for all streams (engine 0.2.0 `BUSY`): the same bytes go again shortly.
          if (error instanceof EngineError && error.code === "BUSY" && !this.closed) {
            this.queue.unshift(bytes)
            await Bun.sleep(busyRetryMs)
            continue
          }
          // The stream or the engine is gone; its stream_closed (or the engine's exit) says how.
          if (!this.closed) this.destroy()
          return
        }
        this.queued = Math.max(0, this.queued - bytes.length)
        if (!this.queue.length) this.handlers?.drain()
      }
    } finally {
      this.writing = false
    }
    if (this.ending && !this.closed && !this.queue.length) this.finish()
  }

  /** The next write: queued buffers joined up to one chunk, so many small frames make one command. */
  private take() {
    const first = this.queue.shift()!
    if (first.length >= chunk || !this.queue.length) {
      if (first.length <= chunk) return first
      this.queue.unshift(first.subarray(chunk))
      return first.subarray(0, chunk)
    }
    const parts = [first]
    let size = first.length
    while (this.queue.length && size + this.queue[0]!.length <= chunk) {
      const next = this.queue.shift()!
      parts.push(next)
      size += next.length
    }
    return Buffer.concat(parts, size)
  }

  private finish() {
    if (this.finished || this.closed) return
    this.finished = true
    void this.engine.finish(this.streamID).catch(() => {})
    this.linger = setTimeout(() => this.close(), lingerMs)
  }

  private close() {
    if (this.closed) return
    void this.engine.closeStream(this.streamID, closeCodes.normal).catch(() => {})
    this.gone("closed")
  }
}
