// The host's direct connections, shared by all its sessions for as long as remote access runs: the setting, the
// offers and the LAN listener, which starts with the first offer and stops when no offer or handshake needs it.
import { fixedCandidates, lanCandidates } from "./address"
import { type Clock, systemClock } from "./clock"
import type { Verified } from "./connection"
import { LanListener, type ServerFactory } from "./listener"
import { type OfferOwner, OfferRegistry } from "./offers"
import {
  type LanCandidate,
  type Message,
  offerMessage,
  refusalMessage,
  type Timing,
  timing as defaultTiming,
} from "./protocol"

/** A session that can take a verified connection for one of its offers. */
export interface DirectOwner extends OfferOwner {
  adopt(verified: Verified): void
}

export interface DirectOptions {
  /** Direct connections on (the default) or off. */
  readonly enabled?: boolean
  readonly clock?: Clock
  readonly timing?: Partial<Timing>
  readonly random?: (length: number) => Uint8Array
  /** The LAN candidates for the listener's port; by default this computer's private addresses. */
  readonly candidates?: (port: number) => Promise<readonly LanCandidate[]>
  /** A fixed listener port; by default an ephemeral one. */
  readonly port?: number
  readonly servers?: ServerFactory
  readonly log?: (message: string) => void
}

/** Test overrides for checks across devices: `CAVCODE_DIRECT_ADDRESSES` (hosts to offer) and `CAVCODE_DIRECT_PORT`. */
export function environmentOptions(env: NodeJS.ProcessEnv = process.env): Pick<DirectOptions, "candidates" | "port"> {
  const hosts = env.CAVCODE_DIRECT_ADDRESSES?.trim()
  const port = Number(env.CAVCODE_DIRECT_PORT)
  return {
    ...(hosts ? { candidates: async (listening: number) => fixedCandidates(hosts, listening) } : {}),
    ...(Number.isInteger(port) && port > 0 && port < 65536 ? { port } : {}),
  }
}

export class DirectService {
  readonly clock: Clock
  readonly timing: Timing
  readonly offers: OfferRegistry<DirectOwner>
  private readonly listener: LanListener<DirectOwner>
  private readonly candidates: (port: number) => Promise<readonly LanCandidate[]>
  private readonly log: (message: string) => void
  private enabled: boolean

  constructor(options: DirectOptions = {}) {
    this.clock = options.clock ?? systemClock
    this.timing = { ...defaultTiming, ...options.timing }
    this.enabled = options.enabled ?? true
    this.log = options.log ?? (() => {})
    this.candidates = options.candidates ?? ((port) => lanCandidates(port))
    this.offers = new OfferRegistry<DirectOwner>({
      clock: this.clock,
      random: options.random,
      ttl: this.timing.offer,
      onSettled: () => this.stopWhenIdle(),
    })
    this.listener = new LanListener<DirectOwner>({
      offers: this.offers,
      clock: this.clock,
      accept: (offer, verified) => offer.owner.adopt(verified),
      idle: () => this.stopWhenIdle(),
      servers: options.servers,
      port: options.port,
      deadline: this.timing.handshake,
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

  /** Answers a `path.hello` that listed `paths`: an offer, or a refusal (§3.2). */
  async offer(owner: DirectOwner, paths: readonly string[]): Promise<Message> {
    if (!this.enabled) return refusalMessage("disabled")
    // Phase 1 offers `lan` only; a client that cannot use it gets nothing it could use.
    if (!paths.includes("lan")) return refusalMessage("unavailable")
    const offer = this.offers.create(owner)
    if (offer === "busy") return refusalMessage("busy")
    let lan: readonly LanCandidate[] = []
    try {
      lan = await this.candidates(await this.listener.start())
    } catch (error) {
      this.log(`direct connections unavailable: ${error instanceof Error ? error.message : error}`)
    }
    if (!this.enabled || offer.state !== "open") return refusalMessage(this.enabled ? "unavailable" : "disabled")
    if (!lan.length) {
      this.offers.cancel(offer)
      return refusalMessage("unavailable")
    }
    return offerMessage({ offer: offer.key, secret: Buffer.from(offer.secret).toString("base64url"), lan })
  }

  /** Revokes every offer and stops the listener (remote access stops, or direct connections are turned off). */
  stop() {
    this.offers.revokeAll()
    this.listener.stop()
  }

  private stopWhenIdle() {
    if (!this.offers.hasOpen() && this.listener.handshaking === 0) this.listener.stop()
  }
}
