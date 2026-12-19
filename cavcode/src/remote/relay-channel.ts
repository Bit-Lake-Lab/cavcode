// One relay channel (cavchat-cloud docs/CAVCODE.md §4): its cavcode-remote/1 cipher, frames opened strictly in order,
// frames sealed and sent in order. A session uses it as its control plane and as the `relay` path; on resume another
// session takes it over, cipher state and all.
import type { Cipher } from "./crypto"
import { PathClosed, type PathTransport } from "./direct/paths"
import { RELAY } from "./direct/protocol"

export class RelayChannel {
  private open = true
  private inbound = Promise.resolve()
  private outbound = Promise.resolve()
  /** Where opened frames go: the session that owns the channel now. */
  sink: (text: string) => void = () => {}

  constructor(
    readonly id: string,
    private readonly cipher: Cipher,
    /** Sends a relay message on the host's socket. */
    private readonly transmit: (message: Record<string, unknown>) => void,
    /** A frame did not open: the channel must end. */
    private readonly broken: () => void,
  ) {}

  get alive() {
    return this.open
  }

  /** Opens a `data` payload after every earlier one, then hands the text to the sink. */
  receive(payload: string) {
    this.inbound = this.inbound.then(async () => {
      if (!this.open) return
      let text: string
      try {
        text = await this.cipher.open(payload)
      } catch {
        this.open = false
        this.broken()
        return
      }
      if (this.open) this.sink(text)
    })
  }

  /** Seals and sends one tunnel message after every earlier one. Rejects once the channel is gone. */
  send(text: string): Promise<void> {
    const next = this.outbound.then(async () => {
      if (!this.open) throw new PathClosed(RELAY)
      const payload = await this.cipher.seal(text)
      if (!this.open) throw new PathClosed(RELAY)
      this.transmit({ type: "data", channel: this.id, payload })
    })
    this.outbound = next.catch(() => {})
    return next
  }

  /** The channel is gone (closed by the relay, by us, or with the relay socket). */
  close() {
    this.open = false
  }
}

/** The `relay` path of a session: whichever relay channel the session has now. */
export class RelayPath implements PathTransport {
  readonly id = RELAY
  readonly kind = "relay" as const

  constructor(private readonly channel: () => RelayChannel | undefined) {}

  get alive() {
    return !!this.channel()?.alive
  }

  async write(frames: readonly string[]) {
    for (const frame of frames) {
      const channel = this.channel()
      if (!channel?.alive) throw new PathClosed(RELAY)
      await channel.send(frame)
    }
  }
}
