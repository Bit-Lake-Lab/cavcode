// The host's side of a direct connection's handshake (DIRECT.md §3.5 steps 2–3), on any byte stream: the preamble
// names an open offer, and frame 0 opens with that offer's keys and says `path.auth` from the client. Anything else
// closes the stream without an answer. The same code checks `lan` sockets and `iroh` streams.
import type { Clock, Timer } from "./clock"
import type { Verified } from "./connection"
import { FrameDecoder, FrameOpener, FrameSealer } from "./frames"
import { connectionKeys, resumeKey } from "./keys"
import type { Offer, OfferOwner, OfferRegistry } from "./offers"
import { decodePathPreamble, pathPreambleLength, preambleType, preambleTypes } from "./preamble"
import { closeCodes, type DirectKind, kinds, limits, version } from "./protocol"
import type { ByteStream } from "./stream"

/**
 * Why a handshake did not pass. `proof` and `timeout` count against the peer's address; `sibling` (a second attempt
 * with an offer another attempt already used: the peer knew the offer) and `closed` (the peer gave up) do not.
 */
export type HandshakeFailure = "proof" | "timeout" | "sibling" | "closed" | "aborted"

export type HandshakeResult<O extends OfferOwner> =
  | { readonly ok: true; readonly offer: Offer<O>; readonly verified: Verified }
  | { readonly ok: false; readonly reason: HandshakeFailure }

export interface HandshakeOptions<O extends OfferOwner> {
  readonly kind: DirectKind
  readonly offers: OfferRegistry<O>
  readonly clock: Clock
  readonly deadline: number
  /** An extra check of the offer for this stream (on `iroh`: the remote endpoint is the one announced for it). */
  readonly admit?: (offer: Offer<O>) => boolean
}

export class PathHandshake<O extends OfferOwner> {
  private readonly decoder = new FrameDecoder()
  private readonly timer: Timer
  private offer?: Offer<O>
  private material?: { conn: string; opener: FrameOpener; sealer: FrameSealer; resumeKey: Uint8Array }
  private done = false

  constructor(
    private readonly stream: ByteStream,
    private readonly options: HandshakeOptions<O>,
    private readonly finished: (result: HandshakeResult<O>) => void,
  ) {
    this.timer = options.clock.after(options.deadline, () => this.fail("timeout"))
    stream.listen({
      data: (chunk) => this.receive(chunk),
      drain: () => {},
      closed: () => this.fail("closed"),
    })
  }

  /** The offer this attempt named, once its preamble is in. */
  get offerKey() {
    return this.offer?.key
  }

  /** Closes the attempt: another attempt of the same offer won, or the listener stops. */
  abort() {
    this.fail("aborted")
  }

  private receive(chunk: Uint8Array) {
    if (this.done) return
    this.decoder.append(chunk)
    if (!this.material && !this.readPreamble()) return
    if (this.decoder.pending < 4) return
    const length = this.decoder.peek(4).readUInt32BE(0)
    if (length < limits.frameMin || length > limits.handshakeFrame) return this.fail("proof")
    if (this.decoder.pending < 4 + length) return
    try {
      const { message } = this.material!.opener.open(this.decoder.take(4 + length).subarray(4))
      if (message.t !== kinds.auth || message.v !== version || message.role !== "client") return this.fail("proof")
    } catch {
      return this.fail("proof")
    }
    if (this.offer!.state !== "open") return this.fail("sibling")
    this.settle({
      ok: true,
      offer: this.offer!,
      verified: {
        kind: this.options.kind,
        conn: this.material!.conn,
        offer: this.offer!.key,
        resumeKey: this.material!.resumeKey,
        stream: this.stream,
        sealer: this.material!.sealer,
        opener: this.material!.opener,
        // Whatever followed frame 0 stays in it for the connection.
        decoder: this.decoder,
      },
    })
  }

  /** Reads the preamble once it is in: true when it names an open offer this stream may use. */
  private readPreamble() {
    // Five bytes tell whether this is our preamble at all: anything else closes at once.
    if (this.decoder.pending >= 5 && preambleType(this.decoder.peek(5)) !== preambleTypes[this.options.kind]) {
      this.fail("proof")
      return false
    }
    if (this.decoder.pending < pathPreambleLength) return false
    const preamble = decodePathPreamble(this.options.kind, this.decoder.take(pathPreambleLength))
    const offer = preamble && this.options.offers.lookup(preamble.offer)
    const failure: HandshakeFailure | undefined =
      !preamble || !offer
        ? "proof"
        : offer.state !== "open"
          ? "sibling"
          : this.options.admit && !this.options.admit(offer)
            ? "proof"
            : undefined
    if (failure || !preamble || !offer) {
      this.fail(failure ?? "proof")
      return false
    }
    const keys = connectionKeys(offer.secret, preamble.offer, preamble.conn, this.options.kind)
    this.offer = offer
    this.material = {
      conn: Buffer.from(preamble.conn).toString("base64url"),
      opener: new FrameOpener(keys.frameC2H),
      sealer: new FrameSealer(keys.frameH2C),
      resumeKey: resumeKey(offer.secret, preamble.offer),
    }
    return true
  }

  private fail(reason: HandshakeFailure) {
    if (this.done) return
    this.stream.destroy(
      reason === "timeout"
        ? closeCodes.timeout
        : reason === "proof" || reason === "sibling"
          ? closeCodes.notAllowed
          : closeCodes.normal,
    )
    this.settle({ ok: false, reason })
  }

  private settle(result: HandshakeResult<O>) {
    this.done = true
    this.timer.cancel()
    this.finished(result)
  }
}
