// The host's direct connections, shared by all its sessions for as long as remote access runs: the setting, the
// offers, the LAN listener, which starts with the first offer and stops as soon as no offer is open (a handshake
// still running then could not succeed anyway), and the `iroh` path while the p2p engine runs.
import { type LanAddress, lanAddresses } from "./address"
import { type Clock, systemClock } from "./clock"
import type { Verified } from "./connection"
import { IrohPath } from "./iroh"
import { LanListener, ListenerStopped, type ServerFactory } from "./listener"
import { type OfferOwner, OfferRegistry } from "./offers"
import {
  type LanCandidate,
  limits,
  type Message,
  offerMessage,
  refusalMessage,
  type Timing,
  timing as defaultTiming,
} from "./protocol"

/** A session that can take a verified connection for one of its offers. */
export interface DirectOwner extends OfferOwner {
  /** Its relay channel: the engine's allowlist entries go when it closes. */
  readonly channel?: string
  adopt(verified: Verified): void
}

/** What a `path.hello` asks for: the paths the client can use, and its endpoint when it lists `iroh` (§4.2). */
export interface Hello {
  readonly paths: readonly string[]
  readonly endpoint?: string
}

export interface DirectOptions {
  /** Direct connections on (the default) or off. */
  readonly enabled?: boolean
  readonly clock?: Clock
  readonly timing?: Partial<Timing>
  readonly random?: (length: number) => Uint8Array
  /**
   * The addresses offers list and the local address listened on for each; by default this computer's private
   * addresses on real interfaces, each listened on itself. The dev host passes fixed ones (`fixedAddresses`).
   */
  readonly addresses?: () => Promise<readonly LanAddress[]>
  /** A fixed listener port (the dev host's `--direct-port`); by default an ephemeral one. */
  readonly port?: number
  readonly servers?: ServerFactory
  readonly log?: (message: string) => void
}

export class DirectService {
  readonly clock: Clock
  readonly timing: Timing
  readonly offers: OfferRegistry<DirectOwner>
  readonly iroh: IrohPath<DirectOwner>
  private readonly listener: LanListener<DirectOwner>
  private readonly addresses: () => Promise<readonly LanAddress[]>
  private readonly log: (message: string) => void
  private enabled: boolean

  constructor(options: DirectOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.timing = { ...defaultTiming, ...options.timing }
    this.enabled = options.enabled ?? true
    this.log = options.log ?? (() => {})
    this.addresses = options.addresses ?? (() => lanAddresses())
    this.offers = new OfferRegistry<DirectOwner>({
      clock: this.clock,
      random: options.random,
      ttl: this.timing.offer,
      onSettled: (offer) => {
        this.stopWhenIdle()
        this.iroh.settled(offer)
      },
    })
    this.listener = new LanListener<DirectOwner>({
      offers: this.offers,
      clock: this.clock,
      accept: (offer, verified) => offer.owner.adopt(verified),
      servers: options.servers,
      port: options.port,
      deadline: this.timing.handshake,
    })
    this.iroh = new IrohPath<DirectOwner>({
      offers: this.offers,
      clock: this.clock,
      accept: (offer, verified) => offer.owner.adopt(verified),
      deadline: this.timing.handshake,
      log: this.log,
    })
  }

  get isEnabled() {
    return this.enabled
  }

  /** The listener's port while it runs. */
  get listening() {
    return this.listener.port
  }

  /** Turns direct connections on or off; off revokes every offer and stops the listener. True when it changed. */
  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return false
    this.enabled = enabled
    if (!enabled) this.stop()
    return true
  }

  /**
   * Answers a `path.hello`: an offer with `lan` candidates when the client lists `lan`, and the engine's endpoint when
   * it lists `iroh` with its own endpoint and the engine runs; a refusal when there is nothing to offer (§3.2, §4.2).
   */
  async offer(owner: DirectOwner, hello: Hello): Promise<Message> {
    if (!this.enabled) return refusalMessage("disabled")
    const wantsLan = hello.paths.includes("lan")
    const endpoint = hello.paths.includes("iroh") && this.iroh.available ? hello.endpoint : undefined
    if (!wantsLan && !endpoint) return refusalMessage("unavailable")
    const offer = this.offers.create(owner)
    if (offer === "busy") return refusalMessage("busy")
    const [lan, iroh] = await Promise.all([
      wantsLan ? this.lanCandidates() : Promise.resolve([]),
      endpoint ? this.iroh.admit(offer, endpoint, owner.channel) : Promise.resolve(undefined),
    ])
    if (!this.enabled || offer.state !== "open") return refusalMessage(this.enabled ? "unavailable" : "disabled")
    if (!lan.length && !iroh) {
      this.offers.cancel(offer)
      return refusalMessage("unavailable")
    }
    return offerMessage({ offer: offer.key, secret: Buffer.from(offer.secret).toString("base64url"), lan, iroh })
  }

  /**
   * A relay channel is gone: the engine forgets whatever it admitted for it (§4.2), and with `closeOpen` (the channel
   * was closed, not just its socket dropped) closes the path streams it admitted (§1 rule 8).
   */
  channelClosed(channel: string, closeOpen = false) {
    this.iroh.channelClosed(channel, closeOpen)
  }

  /** Revokes every offer and stops the listener (remote access stops, or direct connections are turned off). */
  stop() {
    this.offers.revokeAll()
    this.listener.stop()
    this.iroh.stop()
  }

  /** This computer's LAN candidates for an offer, with the listener running on each; none when it cannot listen. */
  private async lanCandidates(): Promise<readonly LanCandidate[]> {
    try {
      const addresses = (await this.addresses()).slice(0, limits.candidates)
      if (!addresses.length) return []
      // Only the addresses offered are listened on, all on one port; one that cannot be bound is not offered.
      const { port, bound } = await this.listener.start(addresses.map((address) => address.bind))
      return addresses.filter((address) => bound.has(address.bind)).map((address) => ({ host: address.host, port }))
    } catch (error) {
      if (!(error instanceof ListenerStopped))
        this.log(`direct connections unavailable: ${error instanceof Error ? error.message : error}`)
      return []
    }
  }

  /** No offer open: nothing in handshake can succeed, so the listener and its handshakes close now. */
  private stopWhenIdle() {
    if (!this.offers.hasOpen()) this.listener.stop()
  }
}
