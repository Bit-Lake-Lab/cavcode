// The LAN listener (DIRECT.md §1 rule 5, §3.5): one TCP port on every address, open only while an offer may use it.
// It refuses sources outside the local networks, more than 16 connections in handshake, and addresses that failed
// too often; it closes a handshake after 5 s. A verified connection goes to the session that owns the offer.
import net from "net"
import type { Clock } from "./clock"
import type { Verified } from "./connection"
import { PathHandshake, type HandshakeFailure, type HandshakeResult } from "./handshake"
import { canonicalAddress, isAllowedSource } from "./address"
import type { Offer, OfferOwner, OfferRegistry } from "./offers"
import { limits, timing } from "./protocol"
import { type ByteStream, socketStream } from "./stream"
import { Throttle } from "./throttle"

/** A listening TCP server, abstracted so tests can count binds; the default is node:net on `::` (dual stack). */
export interface ServerFactory {
  listen(port: number, onStream: (stream: ByteStream) => void): Promise<{ port: number; close(): void }>
}

export const tcpServers: ServerFactory = {
  async listen(port, onStream) {
    const bind = (host: string) =>
      new Promise<net.Server>((resolve, reject) => {
        const server = net.createServer({ noDelay: true }, (socket) => onStream(socketStream(socket)))
        server.once("error", reject)
        server.listen({ host, port, exclusive: true }, () => {
          server.off("error", reject)
          server.on("error", () => {})
          resolve(server)
        })
      })
    // `::` takes IPv4 too on dual-stack systems; a system without IPv6 falls back to IPv4 only.
    const server = await bind("::").catch(() => bind("0.0.0.0"))
    const address = server.address() as net.AddressInfo
    return { port: address.port, close: () => server.close() }
  },
}

export interface ListenerOptions<O extends OfferOwner> {
  readonly offers: OfferRegistry<O>
  readonly clock: Clock
  /** Hands a verified connection to the owner of its offer. */
  readonly accept: (offer: Offer<O>, verified: Verified) => void
  /** Nothing is in handshake any more: the owner may stop the listener when no offer is open either. */
  readonly idle?: () => void
  readonly servers?: ServerFactory
  /** A fixed port instead of an ephemeral one (`CAVCODE_DIRECT_PORT`, for tests across devices). */
  readonly port?: number
  readonly throttle?: Throttle
  readonly allowed?: (address: string | undefined) => boolean
  readonly deadline?: number
  readonly handshakes?: number
}

/** Failures that say the peer tried something it could not prove; the others do not count against its address. */
const counted: ReadonlySet<HandshakeFailure> = new Set(["proof", "timeout"])

export class LanListener<O extends OfferOwner> {
  private server?: { port: number; close(): void }
  private starting?: Promise<number>
  private readonly pending = new Set<PathHandshake<O>>()
  private readonly throttle: Throttle

  constructor(private readonly options: ListenerOptions<O>) {
    this.throttle = options.throttle ?? new Throttle(options.clock)
  }

  get port() {
    return this.server?.port
  }

  get handshaking() {
    return this.pending.size
  }

  /** Starts listening if it is not already; resolves to the port. */
  start(): Promise<number> {
    if (this.server) return Promise.resolve(this.server.port)
    this.starting ??= (this.options.servers ?? tcpServers)
      .listen(this.options.port ?? 0, (stream) => this.connected(stream))
      .then((server) => {
        this.server = server
        return server.port
      })
      .finally(() => {
        this.starting = undefined
      })
    return this.starting
  }

  /** Stops accepting and closes the connections still in handshake. Verified connections are not affected. */
  stop() {
    this.server?.close()
    this.server = undefined
    for (const handshake of [...this.pending]) handshake.abort()
  }

  private connected(stream: ByteStream) {
    const address = canonicalAddress(stream.remoteAddress ?? "")
    const allowed = (this.options.allowed ?? isAllowedSource)(stream.remoteAddress)
    if (!this.server || !allowed || this.throttle.refused(address) || this.pending.size >= this.max())
      return stream.destroy()
    const handshake: PathHandshake<O> = new PathHandshake(
      stream,
      { kind: "lan", offers: this.options.offers, clock: this.options.clock, deadline: this.deadline() },
      (result) => this.finished(handshake, address, result),
    )
    this.pending.add(handshake)
  }

  private finished(handshake: PathHandshake<O>, address: string, result: HandshakeResult<O>) {
    this.pending.delete(handshake)
    if (!result.ok) {
      if (counted.has(result.reason)) this.throttle.fail(address)
    } else if (!this.options.offers.use(result.offer)) result.verified.stream.destroy()
    else {
      // The first attempt that passes wins; the others of the same offer close (§3.5 step 3).
      for (const other of [...this.pending]) if (other.offerKey === result.offer.key) other.abort()
      this.options.accept(result.offer, result.verified)
    }
    if (!this.pending.size) this.options.idle?.()
  }

  private max() {
    return this.options.handshakes ?? limits.handshakes
  }

  private deadline() {
    return this.options.deadline ?? timing.handshake
  }
}
