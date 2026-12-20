// The `iroh` path on the host (DIRECT.md §4): the p2p engine's endpoint in offers, its allowlist kept in step with the
// offers, and the handshake on the streams it opens. The engine admits a connection on `cavcode/path/1` only from an
// endpoint a client announced for an open offer (the gate runs in iroh's handshake hooks); this side then checks the
// preamble, the offer and frame 0 exactly as on a LAN socket, plus that the stream comes from the endpoint announced
// for that offer, and removes the entry as soon as the offer is used, expires or its channel closes.
import os from "os"
import { canonicalAddress, socketHost, virtualAddresses } from "./address"
import type { Clock } from "./clock"
import type { Verified } from "./connection"
import { PathHandshake } from "./handshake"
import type { Offer, OfferOwner, OfferRegistry } from "./offers"
import { closeCodes, type IrohCandidate, limits } from "./protocol"
import type { ByteStream } from "./stream"

/** What the iroh path needs of the engine (the sidecar's Engine, or a test double). */
export interface IrohEngine {
  addr(waitMs?: number): Promise<IrohCandidate>
  allow(entry: { endpoint_id: string; offer: string; channel?: string; expires_in_ms?: number }): Promise<unknown>
  disallow(
    which: ({ offer: string } | { channel: string } | { all: true }) & { close_open?: boolean },
  ): Promise<unknown>
}

/** An engine stream the host did not dial, as `stream_opened` describes it. */
export interface IrohStream {
  readonly stream: ByteStream
  readonly endpointID: string
  readonly dialed: boolean
  /** The offers the engine admitted this endpoint for. */
  readonly offers: readonly string[]
}

export interface IrohOptions<O extends OfferOwner> {
  readonly offers: OfferRegistry<O>
  readonly clock: Clock
  readonly deadline: number
  readonly accept: (offer: Offer<O>, verified: Verified) => void
  readonly log?: (message: string) => void
  /** This computer's interfaces (tests pass their own): addresses only on virtual ones are never offered. */
  readonly interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>
}

/**
 * The engine's direct addresses an offer may list. IPv6 link-local ones need a scope id the client cannot know, and the
 * addresses of container and virtual machine interfaces (WSL and Hyper-V's `vEthernet`, Docker, …) mean nothing on the
 * app's network, where another machine may own the same address; the LAN path leaves out the same interfaces.
 */
export function offerableAddresses(
  addresses: readonly string[],
  interfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> = () => os.networkInterfaces(),
) {
  let virtual: Set<string>
  try {
    virtual = virtualAddresses(interfaces())
  } catch {
    virtual = new Set()
  }
  return addresses.filter(
    (address) => !/^\[fe[89ab][0-9a-f]:/i.test(address) && !virtual.has(canonicalAddress(socketHost(address))),
  )
}

export class IrohPath<O extends OfferOwner> {
  private engine?: IrohEngine
  private address?: IrohCandidate
  /** The endpoint each offer was announced for, while its allowlist entry exists. */
  private readonly announced = new Map<string, string>()
  private readonly pending = new Set<PathHandshake<O>>()

  constructor(private readonly options: IrohOptions<O>) {}

  /** Whether offers can carry `iroh`: the engine runs. */
  get available() {
    return !!this.engine
  }

  /** The engine started (or restarted): offers may carry its endpoint. */
  attach(engine: IrohEngine) {
    this.engine = engine
    this.address = undefined
  }

  /** The engine stopped: no more `iroh` in offers, and nothing of its allowlist is left to remove. */
  detach() {
    this.abortAll()
    this.announced.clear()
    this.engine = undefined
    this.address = undefined
  }

  /** The engine's address changed (`addr_changed`): the next offers use the new one. */
  addressChanged(address: IrohCandidate) {
    this.address = address
  }

  /**
   * Admits `endpoint` for `offer` and returns what the offer says about this endpoint, or undefined when the engine
   * cannot take it. The entry exists before the offer is sent, so the client's dial finds it.
   */
  async admit(offer: Offer<O>, endpoint: string, channel?: string): Promise<IrohCandidate | undefined> {
    const engine = this.engine
    if (!engine) return undefined
    try {
      const address =
        this.address?.direct_addrs.length || this.address?.relay_url ? this.address : await engine.addr(1_000)
      if (this.engine !== engine || offer.state !== "open") return undefined
      this.address = address
      const remaining = Math.max(1, offer.expiresAt - this.options.clock.now())
      await engine.allow({ endpoint_id: endpoint, offer: offer.key, channel, expires_in_ms: remaining })
      if (this.engine !== engine) return undefined
      if (offer.state !== "open") {
        void engine.disallow({ offer: offer.key }).catch(() => {})
        return undefined
      }
      this.announced.set(offer.key, endpoint)
      return {
        endpoint_id: address.endpoint_id,
        relay_url: address.relay_url ?? null,
        direct_addrs: offerableAddresses(address.direct_addrs, this.options.interfaces).slice(0, limits.candidates),
      }
    } catch (error) {
      this.options.log?.(
        `direct connections over the internet unavailable: ${error instanceof Error ? error.message : error}`,
      )
      return undefined
    }
  }

  /** The offer was used, expired or revoked: its entry leaves the allowlist and its other attempts close. */
  settled(offer: Offer<O>) {
    if (offer.state !== "used")
      for (const handshake of [...this.pending]) if (handshake.offerKey === offer.key) handshake.abort()
    if (!this.announced.delete(offer.key)) return
    void this.engine?.disallow({ offer: offer.key }).catch(() => {})
  }

  /**
   * A relay channel is gone: whatever was admitted for it leaves the allowlist. When the relay closed the channel
   * (`closeOpen`), the path streams admitted through it close at once too (DIRECT.md §1 rule 8); when only the relay
   * socket dropped they stay, since a detached session lives on its connection for the grace period (§3.8).
   */
  channelClosed(channel: string, closeOpen = false) {
    void this.engine?.disallow({ channel, ...(closeOpen ? { close_open: true } : {}) }).catch(() => {})
  }

  /** A stream the engine opened on `cavcode/path/1`: the handshake of §4.3 step 2, then the owner of its offer. */
  accept(incoming: IrohStream) {
    const { stream } = incoming
    if (incoming.dialed || !this.engine) return stream.destroy(closeCodes.notAllowed)
    if (this.pending.size >= limits.handshakes) return stream.destroy(closeCodes.limit)
    const handshake: PathHandshake<O> = new PathHandshake<O>(
      stream,
      {
        kind: "iroh",
        offers: this.options.offers,
        clock: this.options.clock,
        deadline: this.options.deadline,
        // The engine admitted this endpoint for these offers; the preamble's offer must be one of them, announced by it.
        admit: (offer) => this.announced.get(offer.key) === incoming.endpointID && incoming.offers.includes(offer.key),
      },
      (result) => {
        this.pending.delete(handshake)
        if (!result.ok) return
        if (!this.options.offers.use(result.offer)) return stream.destroy(closeCodes.notAllowed)
        // The first verified connection wins (§4.3 step 5): other attempts with this offer close.
        for (const other of [...this.pending]) if (other.offerKey === result.offer.key) other.abort()
        this.options.accept(result.offer, result.verified)
      },
    )
    this.pending.add(handshake)
  }

  /** Revokes the engine's whole allowlist and closes the attempts in progress (direct off, remote access stops). */
  stop() {
    this.abortAll()
    if (this.announced.size) void this.engine?.disallow({ all: true }).catch(() => {})
    this.announced.clear()
  }

  private abortAll() {
    for (const handshake of [...this.pending]) handshake.abort()
    this.pending.clear()
  }
}
