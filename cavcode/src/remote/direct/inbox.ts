// In-order delivery across paths (DIRECT.md §3.6). A receiver reads one path at a time, starting with the relay; a
// `path.switch` read there names the next path. Messages that arrive on another path wait, up to 16 MiB per path,
// and are delivered when it becomes the current one.
import { limits, type Message, RELAY } from "./protocol"

export interface InboxSink {
  /**
   * Where a message moves the reading: undefined when it is not a switch, null for a switch to a path that cannot be
   * read (unknown or already gone: ignored), else the path id to read next.
   */
  switchTarget(message: Message): string | null | undefined
  deliver(message: Message): void
  /** The reading moved to `path` because of a switch. */
  moved(path: string): void
  /** `path` held more than the limit while waiting for its turn. */
  overflow(path: string): void
}

interface Held {
  readonly messages: { readonly message: Message; readonly size: number }[]
  bytes: number
}

export class OrderedInbox {
  private current: string = RELAY
  private readonly held = new Map<string, Held>()
  private draining = false

  constructor(
    private readonly sink: InboxSink,
    private readonly limit = limits.held,
  ) {}

  /** The path being read. */
  get reading() {
    return this.current
  }

  receive(from: string, message: Message, size: number) {
    if (from !== this.current) return this.hold(from, message, size)
    this.dispatch(message)
    this.drain()
  }

  /** Reads `path` from now on (a resumed session keeps reading its direct connection). */
  moveTo(path: string) {
    this.current = path
    this.drain()
  }

  /** Drops what waits on a path that is gone; reading it, the reading goes back to the relay. */
  forget(path: string) {
    this.held.delete(path)
    if (this.current === path) this.moveTo(RELAY)
  }

  /** After a loss: back to the relay, dropping what waited on every other path. */
  reset() {
    for (const path of [...this.held.keys()]) if (path !== RELAY) this.held.delete(path)
    this.moveTo(RELAY)
  }

  private hold(from: string, message: Message, size: number) {
    const queue = this.held.get(from) ?? { messages: [], bytes: 0 }
    queue.messages.push({ message, size })
    queue.bytes += size
    this.held.set(from, queue)
    if (queue.bytes <= this.limit) return
    this.held.delete(from)
    this.sink.overflow(from)
  }

  private dispatch(message: Message) {
    const target = this.sink.switchTarget(message)
    if (target === undefined) return this.sink.deliver(message)
    if (target === null || target === this.current) return
    this.current = target
    this.sink.moved(target)
  }

  /** Delivers what waited on the current path, following the switches among it. */
  private drain() {
    if (this.draining) return
    this.draining = true
    try {
      for (;;) {
        const queue = this.held.get(this.current)
        const next = queue?.messages.shift()
        if (!queue || !next) {
          if (queue) this.held.delete(this.current)
          return
        }
        queue.bytes -= next.size
        this.dispatch(next.message)
      }
    } finally {
      this.draining = false
    }
  }
}
