// The LAN listener (DIRECT.md §1 rule 5, §3.5): one TCP port, listened on only the addresses the offers list, open
// only while an offer is open. It refuses sources outside the local networks, more than 16 connections in handshake
// (4 from one source), and sources that failed too often; it closes a handshake after 5 s. A verified connection goes
// to the session that owns the offer.
import net from "net"
import type { Clock } from "./clock"
import type { Verified } from "./connection"
import { PathHandshake, type HandshakeFailure, type HandshakeResult } from "./handshake"
import { isAllowedSource, sourceKey } from "./address"
import type { Offer, OfferOwner, OfferRegistry } from "./offers"
import { limits, timing } from "./protocol"
import { type ByteStream, socketStream } from "./stream"
import { Throttle } from "./throttle"

export interface ListeningServer {
  readonly port: number
  close(): void
}

/** Listens on one local address, abstracted so tests can count binds; the default is node:net. */
export interface ServerFactory {
  listen(host: string, port: number, onStream: (stream: ByteStream) => void): Promise<ListeningServer>
}

export const tcpServers: ServerFactory = {
  listen: (host, port, onStream) =>
    new Promise((resolve, reject) => {
      const server = net.createServer({ noDelay: true }, (socket) => onStream(socketStream(socket)))
      server.once("error", reject)
      server.listen({ host, port, exclusive: true }, () => {
        server.off("error", reject)
        server.on("error", () => {})
        resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() })
      })
    }),
}

/** The listener's port and which of the requested local addresses it listens on. */
export interface Listening {
  readonly port: number
  readonly bound: ReadonlySet<string>
}

/** `start` lost a race with `stop`: whoever asked has nothing left to offer. */
export class ListenerStopped extends Error {
  constructor() {
    super("the listener stopped")
  }
}

export interface ListenerOptions<O extends OfferOwner> {
  readonly offers: OfferRegistry<O>
  readonly clock: Clock
  /** Hands a verified connection to the owner of its offer. */
  readonly accept: (offer: Offer<O>, verified: Verified) => void
  readonly servers?: ServerFactory
  /** A fixed port instead of an ephemeral one (the dev host's `--direct-port`). */
  readonly port?: number
  readonly throttle?: Throttle
  readonly allowed?: (address: string | undefined) => boolean
  readonly deadline?: number
  readonly handshakes?: number
  readonly handshakesPerSource?: number
}

export class LanListener<O extends OfferOwner> {
  private readonly servers = new Map<string, ListeningServer>()
  private listening?: number
  private starting?: Promise<unknown>
  /** Bumped by `stop`: a `start` asked for before it undoes whatever it bound. */
  private generation = 0
  private readonly pending = new Map<PathHandshake<O>, string>()
  private readonly perSource = new Map<string, number>()
  private readonly throttle: Throttle

  constructor(private readonly options: ListenerOptions<O>) {
    this.throttle = options.throttle ?? new Throttle(options.clock)
  }

  get port() {
    return this.listening
  }

  get handshaking() {
    return this.pending.size
  }

  /**
   * Listens on `hosts`, all on one port, where it does not already; resolves to the port and the hosts it listens on.
   * A host that cannot be bound is left out; none at all rejects. A `stop` before it finishes rejects it with
   * `ListenerStopped` and closes what it bound.
   */
  start(hosts: readonly string[]): Promise<Listening> {
    const generation = this.generation
    const previous = this.starting
    const started = (async (): Promise<Listening> => {
      // One start at a time, so every address shares the first one's port.
      await previous?.catch(() => {})
      if (generation !== this.generation) throw new ListenerStopped()
      const opened: [string, ListeningServer][] = []
      let port = this.listening ?? this.options.port ?? 0
      let failure: unknown
      for (const host of new Set(hosts)) {
        if (this.servers.has(host)) continue
        try {
          const server = await (this.options.servers ?? tcpServers).listen(host, port, (stream) =>
            this.connected(stream),
          )
          opened.push([host, server])
          port = server.port
        } catch (error) {
          failure ??= error
        }
      }
      if (generation !== this.generation) {
        for (const [, server] of opened) server.close()
        throw new ListenerStopped()
      }
      for (const [host, server] of opened) this.servers.set(host, server)
      if (this.servers.size) this.listening = port
      const bound = new Set(hosts.filter((host) => this.servers.has(host)))
      if (!bound.size) throw failure ?? new Error("no address to listen on")
      return { port, bound }
    })()
    this.starting = started
    void started
      .catch(() => {})
      .finally(() => {
        if (this.starting === started) this.starting = undefined
      })
    return started
  }

  /** Stops accepting and closes the connections still in handshake. Verified connections are not affected. */
  stop() {
    this.generation++
    for (const server of this.servers.values()) server.close()
    this.servers.clear()
    this.listening = undefined
    for (const handshake of [...this.pending.keys()]) handshake.abort()
  }

  private connected(stream: ByteStream) {
    const source = sourceKey(stream.remoteAddress ?? "")
    const allowed = (this.options.allowed ?? isAllowedSource)(stream.remoteAddress)
    if (
      this.listening === undefined ||
      !allowed ||
      this.throttle.refused(source) ||
      this.pending.size >= (this.options.handshakes ?? limits.handshakes) ||
      (this.perSource.get(source) ?? 0) >= (this.options.handshakesPerSource ?? limits.handshakesPerSource)
    )
      return stream.destroy()
    const handshake: PathHandshake<O> = new PathHandshake(
      stream,
      {
        kind: "lan",
        offers: this.options.offers,
        clock: this.options.clock,
        deadline: this.options.deadline ?? timing.handshake,
      },
      (result) => this.finished(handshake, result),
    )
    this.pending.set(handshake, source)
    this.perSource.set(source, (this.perSource.get(source) ?? 0) + 1)
  }

  private finished(handshake: PathHandshake<O>, result: HandshakeResult<O>) {
    const source = this.pending.get(handshake)
    if (source === undefined) return
    this.pending.delete(handshake)
    const left = (this.perSource.get(source) ?? 1) - 1
    if (left > 0) this.perSource.set(source, left)
    else this.perSource.delete(source)
    if (!result.ok) {
      if (counts(result.reason, handshake.offerKey)) this.throttle.fail(source)
      return
    }
    if (!this.options.offers.use(result.offer)) return result.verified.stream.destroy()
    // The first attempt that passes wins; the others of the same offer close (§3.5 step 3).
    for (const other of [...this.pending.keys()]) if (other.offerKey === result.offer.key) other.abort()
    this.options.accept(result.offer, result.verified)
  }
}

/**
 * Whether a failed handshake counts against its source: it could not prove an offer (`proof`), held its slot until the
 * deadline (`timeout`), or gave up before naming an open offer (`closed` without one), which is how a peer would hold
 * slots without ever reaching the deadline. A second attempt at an offer already used (`sibling`), a peer that gave up
 * after naming an open offer, and the listener closing attempts (`aborted`) do not count.
 */
function counts(reason: HandshakeFailure, offer: string | undefined) {
  return reason === "proof" || reason === "timeout" || (reason === "closed" && offer === undefined)
}
