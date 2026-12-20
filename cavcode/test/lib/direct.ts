// Helpers for the direct-path unit tests: a clock moved by hand, an in-memory byte stream pair, and a verified
// connection with the app's end of it.
import type { Clock, Timer } from "../../src/remote/direct/clock"
import type { Verified } from "../../src/remote/direct/connection"
import { FrameDecoder, FrameOpener, FrameSealer } from "../../src/remote/direct/frames"
import { connectionKeys, randomBytes, resumeKey } from "../../src/remote/direct/keys"
import type { Message } from "../../src/remote/direct/protocol"
import type { ByteStream, StreamHandlers } from "../../src/remote/direct/stream"

export class FakeClock implements Clock {
  private time = 1_700_000_000_000
  private timers: { at: number; run: () => void; cancelled: boolean }[] = []

  now() {
    return this.time
  }

  after(ms: number, run: () => void): Timer {
    const timer = { at: this.time + ms, run, cancelled: false }
    this.timers.push(timer)
    return { cancel: () => void (timer.cancelled = true) }
  }

  /** Moves time forward, running each timer that comes due, in order. */
  advance(ms: number) {
    const end = this.time + ms
    for (;;) {
      const due = this.timers.filter((timer) => !timer.cancelled && timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers.splice(this.timers.indexOf(due), 1)
      this.time = Math.max(this.time, due.at)
      due.run()
    }
    this.time = end
  }
}

/** Lets queued microtasks and stream deliveries run. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

export interface TestStream extends ByteStream {
  /** Pretends this many bytes are waiting to be sent. */
  backlog: number
  readonly ended: boolean
  readonly destroyed: boolean
  /** The close codes `destroy` was called with. */
  readonly codes: (number | undefined)[]
  drain(): void
  /** Like an `iroh` stream whose route changed: direct or through an iroh relay. */
  setRoute(direct: boolean, network?: "private" | "public" | null): void
}

/** Two in-memory streams: what one writes, the other receives, on a later tick. */
export function streamPair(remoteAddress = "192.168.0.20"): [TestStream, TestStream] {
  const make = (): TestStream & {
    handlers?: StreamHandlers
    peer?: TestStream & { handlers?: StreamHandlers }
    open: boolean
  } => {
    const self: any = {
      remoteAddress,
      backlog: 0,
      ended: false,
      destroyed: false,
      open: true,
      get buffered() {
        return self.backlog
      },
      write(bytes: Uint8Array) {
        if (!self.open) return
        const copy = new Uint8Array(bytes)
        queueMicrotask(() => self.peer?.open && self.peer.handlers?.data(copy))
      },
      end() {
        self.ended = true
        queueMicrotask(() => close())
      },
      destroy(code?: number) {
        self.codes.push(code)
        self.destroyed = true
        close()
      },
      codes: [],
      setRoute(direct: boolean, network: "private" | "public" | null = direct ? "private" : null) {
        self.direct = direct
        self.network = network
        self.handlers?.route?.()
      },
      listen(handlers: StreamHandlers) {
        self.handlers = handlers
      },
      drain() {
        self.backlog = 0
        self.handlers?.drain()
      },
    }
    const close = () => {
      for (const side of [self, self.peer])
        if (side?.open) {
          side.open = false
          queueMicrotask(() => side.handlers?.closed())
        }
    }
    return self
  }
  const a = make()
  const b = make()
  a.peer = b
  b.peer = a
  return [a, b]
}

/** The app's end of a verified connection: it seals with frame_c2h and opens with frame_h2c. */
export interface AppEnd {
  readonly stream: TestStream
  readonly received: Message[]
  send(message: Message): void
}

export function verifiedPair(
  kind: "lan" | "iroh" = "lan",
  route?: { direct: boolean; network?: "private" | "public" | null },
): { verified: Verified; app: AppEnd; offer: Uint8Array; secret: Uint8Array } {
  const secret = randomBytes(32)
  const offer = randomBytes(16)
  const conn = randomBytes(16)
  const keys = connectionKeys(secret, offer, conn, kind)
  const [host, app] = streamPair()
  if (route) Object.assign(host, { direct: route.direct, network: route.network ?? (route.direct ? "private" : null) })
  const appSealer = new FrameSealer(keys.frameC2H, 1n)
  const appOpener = new FrameOpener(keys.frameH2C)
  const decoder = new FrameDecoder()
  const received: Message[] = []
  app.listen({
    data: (chunk) => {
      for (const body of decoder.push(chunk)) received.push(appOpener.open(body).message)
    },
    drain: () => {},
    closed: () => {},
  })
  return {
    offer,
    secret,
    verified: {
      kind,
      conn: Buffer.from(conn).toString("base64url"),
      offer: Buffer.from(offer).toString("base64url"),
      resumeKey: resumeKey(secret, offer),
      stream: host,
      sealer: new FrameSealer(keys.frameH2C),
      opener: new FrameOpener(keys.frameC2H, 1n),
      decoder: new FrameDecoder(),
    },
    app: { stream: app, received, send: (message) => app.write(appSealer.seal(JSON.stringify(message))) },
  }
}
