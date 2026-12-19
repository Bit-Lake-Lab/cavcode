// The sending side of a session (DIRECT.md §3.6–3.7): one queue of messages written in order on the current path.
// A switch is a queue entry, so `path.switch` is the last thing written on the old path; a loss moves the queue to
// the relay at once, with `path.lost` first.
import type { PathTransport } from "./paths"

type Entry =
  | { readonly kind: "unit"; readonly frames: readonly string[]; readonly done: () => void }
  | { readonly kind: "switch"; readonly to: PathTransport; readonly message: string; readonly done: () => void }

export interface OutboxEvents {
  /** The direction now writes on `to`; its `path.switch` went out on the previous path. */
  switched(to: PathTransport): void
}

export class Outbox {
  private readonly queue: Entry[] = []
  private current: PathTransport
  private running = false
  private closed = false
  /** Moves on every loss, so a switch written before it does not land after it. */
  private epoch = 0

  constructor(
    initial: PathTransport,
    private readonly events: OutboxEvents,
  ) {
    this.current = initial
  }

  /** The path messages are written on now. */
  get path() {
    return this.current
  }

  /** Where the direction will be once the queued switches are written. */
  get destination() {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const entry = this.queue[i]!
      if (entry.kind === "switch") return entry.to
    }
    return this.current
  }

  /** Queues the frames of one message; resolves once they are written, or dropped with a path that died. */
  send(frames: readonly string[]): Promise<void> {
    return this.enqueue((done) => ({ kind: "unit", frames, done }))
  }

  /** Writes `message` (a `path.switch`) on the current path, then moves to `to`. */
  switchTo(to: PathTransport, message: string): Promise<void> {
    return this.enqueue((done) => ({ kind: "switch", to, message, done }))
  }

  /**
   * A loss: from now on everything goes on `to`, starting with `first` (`path.lost`). Queued switches are dropped;
   * a message being written on the dead path is lost with it.
   */
  interrupt(to: PathTransport, first?: string) {
    this.epoch++
    this.current = to
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const entry = this.queue[i]!
      if (entry.kind === "switch") {
        this.queue.splice(i, 1)
        entry.done()
      }
    }
    if (first !== undefined) this.queue.unshift({ kind: "unit", frames: [first], done: () => {} })
    void this.run()
  }

  /** Drops everything queued; later sends resolve at once. */
  close() {
    this.closed = true
    for (const entry of this.queue.splice(0)) entry.done()
  }

  private enqueue(make: (done: () => void) => Entry): Promise<void> {
    if (this.closed) return Promise.resolve()
    return new Promise((resolve) => {
      this.queue.push(make(resolve))
      void this.run()
    })
  }

  private async run() {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length && !this.closed) {
        const entry = this.queue.shift()!
        const path = this.current
        const epoch = this.epoch
        try {
          if (entry.kind === "unit") await path.write(entry.frames)
          else if (entry.to.alive) {
            await path.write([entry.message])
            if (this.epoch === epoch && entry.to.alive && !this.closed) {
              this.current = entry.to
              this.events.switched(entry.to)
            }
          }
        } catch {
          // The path died under the message (PathClosed), or the message could not be sealed: it is dropped. A path
          // that died reports its own loss, which moves the direction.
        } finally {
          entry.done()
        }
      }
    } finally {
      this.running = false
    }
  }
}
