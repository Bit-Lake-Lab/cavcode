// Offers (DIRECT.md §3.2, §1 rule 4): single-use secrets sent inside a channel, at most 4 unexpired per channel, 60 s to
// connect. The registry is the factory and the only place offers are looked up, by the listener and by resume.
import type { Clock, Timer } from "./clock"
import { randomBytes, wipe } from "./keys"
import { limits, timing } from "./protocol"

/** Whoever asked for an offer: a session. Only its identity matters here. */
export interface OfferOwner {
  readonly id: string
}

export type OfferState = "open" | "used" | "expired" | "revoked"

export class Offer<O extends OfferOwner = OfferOwner> {
  state: OfferState = "open"
  timer?: Timer

  constructor(
    readonly id: Uint8Array,
    /** The offer id as it travels, base64url; the registry's key. */
    readonly key: string,
    readonly secret: Uint8Array,
    readonly owner: O,
    readonly expiresAt: number,
  ) {}
}

export interface OfferOptions<O extends OfferOwner = OfferOwner> {
  readonly clock: Clock
  readonly random?: (length: number) => Uint8Array
  readonly ttl?: number
  readonly perOwner?: number
  /**
   * Called when an offer stops being open (used, expired, revoked): the listener may stop when none is left, and the
   * p2p engine's allowlist drops its entry.
   */
  readonly onSettled?: (offer: Offer<O>) => void
}

export class OfferRegistry<O extends OfferOwner = OfferOwner> {
  private readonly offers = new Map<string, Offer<O>>()
  private readonly random: (length: number) => Uint8Array
  private readonly ttl: number
  private readonly perOwner: number

  constructor(private readonly options: OfferOptions<O>) {
    this.random = options.random ?? randomBytes
    this.ttl = options.ttl ?? timing.offer
    this.perOwner = options.perOwner ?? limits.offers
  }

  /** A new open offer for `owner`, or "busy" when it already has the most unexpired offers allowed. */
  create(owner: O): Offer<O> | "busy" {
    if (this.openFor(owner) >= this.perOwner) return "busy"
    const id = this.random(16)
    const offer = new Offer(id, Buffer.from(id).toString("base64url"), this.random(32), owner, this.now() + this.ttl)
    offer.timer = this.options.clock.after(this.ttl, () => this.expire(offer))
    this.offers.set(offer.key, offer)
    return offer
  }

  /** The offer with this id while it is open or recently used; an expired, revoked or unknown id gives undefined. */
  lookup(id: Uint8Array): Offer<O> | undefined {
    const offer = this.offers.get(Buffer.from(id).toString("base64url"))
    if (!offer) return undefined
    if (offer.expiresAt <= this.now()) {
      this.expire(offer)
      return undefined
    }
    return offer
  }

  /** Marks an open offer used by its first verified connection; false when it was not open any more. */
  use(offer: Offer<O>) {
    if (offer.state !== "open" || offer.expiresAt <= this.now()) return false
    offer.state = "used"
    wipe(offer.secret)
    this.options.onSettled?.(offer)
    return true
  }

  /** Withdraws an offer that could not be sent. */
  cancel(offer: Offer<O>) {
    this.remove(offer, "revoked")
  }

  /** Revokes every offer of an owner whose channel ended. */
  revoke(owner: O) {
    for (const offer of [...this.offers.values()]) if (offer.owner === owner) this.remove(offer, "revoked")
  }

  /** Revokes every offer (direct connections turned off, remote access stopping). */
  revokeAll() {
    for (const offer of [...this.offers.values()]) this.remove(offer, "revoked")
  }

  /** Whether any offer is still open, which keeps the listener running. */
  hasOpen() {
    const now = this.now()
    for (const offer of this.offers.values()) if (offer.state === "open" && offer.expiresAt > now) return true
    return false
  }

  private openFor(owner: O) {
    const now = this.now()
    let count = 0
    for (const offer of this.offers.values())
      if (offer.owner === owner && offer.state === "open" && offer.expiresAt > now) count++
    return count
  }

  private expire(offer: Offer<O>) {
    this.remove(offer, offer.state === "open" ? "expired" : offer.state)
  }

  private remove(offer: Offer<O>, state: OfferState) {
    if (this.offers.get(offer.key) !== offer) return
    const wasOpen = offer.state === "open"
    offer.timer?.cancel()
    offer.state = state
    wipe(offer.secret)
    this.offers.delete(offer.key)
    if (wasOpen) this.options.onSettled?.(offer)
  }

  private now() {
    return this.options.clock.now()
  }
}
