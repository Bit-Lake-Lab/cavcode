// Refuses a source for a while after too many failed handshakes from it (DIRECT.md §1 rule 5). The listener keys it by
// source (`sourceKey`: an IPv4 address or an IPv6 /64, so rotating addresses within a /64 does not escape it). Bounded:
// it remembers at most `limits.throttleAddresses` sources and forgets the least recently failing one first.
import type { Clock } from "./clock"
import { limits } from "./protocol"

export interface ThrottleLimits {
  readonly failures: number
  readonly window: number
  readonly block: number
  readonly addresses: number
}

const defaults: ThrottleLimits = {
  failures: limits.throttleFailures,
  window: limits.throttleWindow,
  block: limits.throttleBlock,
  addresses: limits.throttleAddresses,
}

interface Entry {
  failures: number[]
  blockedUntil: number
}

export class Throttle {
  private readonly entries = new Map<string, Entry>()

  constructor(
    private readonly clock: Clock,
    private readonly limits: ThrottleLimits = defaults,
  ) {}

  /** Whether a connection from `address` is refused right now. */
  refused(address: string) {
    const entry = this.entries.get(address)
    return !!entry && entry.blockedUntil > this.clock.now()
  }

  /** Records a failed handshake; the `failures`-th within `window` refuses the address for `block`. */
  fail(address: string) {
    const now = this.clock.now()
    const entry = this.entries.get(address) ?? { failures: [], blockedUntil: 0 }
    this.entries.delete(address)
    entry.failures = entry.failures.filter((time) => now - time < this.limits.window)
    entry.failures.push(now)
    if (entry.failures.length >= this.limits.failures) {
      entry.blockedUntil = now + this.limits.block
      entry.failures = []
    }
    this.entries.set(address, entry)
    while (this.entries.size > this.limits.addresses) this.entries.delete(this.entries.keys().next().value!)
  }
}
