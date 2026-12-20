// The app's side of cavcode-path/1 (cavchat-cloud docs/DIRECT.md §3, §4) over a real relay channel and a real TCP
// socket or a real p2p engine stream: used by the tests and as a reference for the apps. It is written apart from the
// host's code (only the crypto primitives and the engine's process wrapper are shared, and the contract's vectors
// check the crypto), so the two sides check each other.
import net from "net"
import type { P2PClient } from "./p2p-client"
import { Cipher, deriveKeys, fromBase64url, generate, toBase64url } from "../../src/remote/crypto"
import { FrameDecoder, FrameOpener, FrameSealer } from "../../src/remote/direct/frames"
import { connectionKeys, randomBytes, resumeKey, resumeProof } from "../../src/remote/direct/keys"
import { encodePathPreamble } from "../../src/remote/direct/preamble"

export interface PathClientOptions {
  readonly api: string
  readonly hostID: string
  readonly hostPublicKey: string
  readonly idToken: string
  readonly sessionId: string
}

type Json = Record<string, any>

interface Relay {
  readonly socket: WebSocket
  readonly cipher: Cipher
  readonly channel: string
  readonly opened: Json
  inbound: Promise<void>
  outbound: Promise<void>
  readonly closed: Promise<{ code: number; reason: string }>
}

interface Direct {
  readonly kind: "lan" | "iroh"
  readonly conn: string
  readonly offer: string
  readonly resumeKey: Uint8Array
  write(bytes: Uint8Array): void
  /** Flushes, then closes. */
  end(): void
  destroy(): void
  readonly sealer: FrameSealer
  readonly opener: FrameOpener
  readonly closed: Promise<void>
  dead: boolean
}

/** Opens a relay channel: hello with a fresh key, then the channel's cipher. */
async function openRelay(options: PathClientOptions, onPlain: (relay: Relay, text: string) => void): Promise<Relay> {
  const pair = await generate()
  const keys = await deriveKeys(pair, fromBase64url(options.hostPublicKey), "client")
  const socket = new WebSocket(`${options.api.replace(/^http/, "ws")}/v1/remote/hosts/${options.hostID}/connect`, {
    headers: { authorization: `Bearer ${options.idToken}`, "x-cavchat-session": options.sessionId },
  } as unknown as string[])
  let resolveClosed!: (value: { code: number; reason: string }) => void
  const closed = new Promise<{ code: number; reason: string }>((resolve) => (resolveClosed = resolve))
  return new Promise((resolve, reject) => {
    let relay: Relay | undefined
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ type: "hello", public_key: toBase64url(pair.publicKey) })),
    )
    socket.addEventListener("close", (event) => {
      resolveClosed({ code: event.code, reason: event.reason })
      reject(new Error(`closed ${event.code} ${event.reason}`))
    })
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data))
      if (message.type === "ping") return socket.send(JSON.stringify({ type: "pong" }))
      if (message.type === "opened") {
        relay = {
          socket,
          cipher: new Cipher(keys.send, keys.receive),
          channel: message.channel,
          opened: message,
          inbound: Promise.resolve(),
          outbound: Promise.resolve(),
          closed,
        }
        return resolve(relay)
      }
      if (message.type !== "data" || !relay) return
      const current = relay
      current.inbound = current.inbound.then(async () => onPlain(current, await current.cipher.open(message.payload)))
    })
  })
}

export class PathClient {
  private relay!: Relay
  private direct?: Direct
  /** Where this client writes, and where it reads. */
  private out: "relay" | "direct" = "relay"
  private reading: "relay" | "direct" = "relay"
  private readonly heldRelay: Json[] = []
  private readonly heldDirect: Json[] = []
  private next = 1
  private buffer = ""
  private readonly pending = new Map<number, (response: { status: number; body: any }) => void>()
  private readonly streams = new Map<number, { onEvent: (data: any) => void; end: (reason: string) => void }>()
  private readonly waiters: { match: (message: Json) => boolean; resolve: (message: Json) => void }[] = []
  /** Every `path.*` message the host sent, in order. */
  readonly control: Json[] = []

  private constructor(private readonly options: PathClientOptions) {}

  static async connect(options: PathClientOptions) {
    const client = new PathClient(options)
    client.relay = await openRelay(options, (relay, text) => client.fromRelay(relay, text))
    return client
  }

  get channel() {
    return this.relay.channel
  }

  get opened() {
    return this.relay.opened
  }

  get relayClosed() {
    return this.relay.closed
  }

  get writing() {
    return this.out
  }

  get readingPath() {
    return this.reading
  }

  get directClosed() {
    return this.direct?.closed
  }

  // --- Tunnel.

  request(method: string, path: string, query?: Record<string, string>, body?: unknown) {
    const id = this.next++
    const response = new Promise<{ status: number; body: any }>((resolve) => this.pending.set(id, resolve))
    void this.send({ t: "req", id, method, path, query: query ?? {}, body: body ?? null })
    return response
  }

  async subscribe(path: string, onEvent: (data: any) => void) {
    const id = this.next++
    let end!: (reason: string) => void
    const ended = new Promise<string>((resolve) => (end = resolve))
    this.streams.set(id, { onEvent, end })
    await this.send({ t: "sub", id, path })
    return { id, ended }
  }

  /** Resolves with the next host `path.*` message that matches. */
  waitFor(match: (message: Json) => boolean, timeout = 5_000) {
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for a path message")), timeout)
      this.waiters.push({
        match,
        resolve: (message) => {
          clearTimeout(timer)
          resolve(message)
        },
      })
    })
  }

  /** Sends one message on the current path (relay or direct), in order. */
  send(message: Json) {
    if (this.out === "direct" && this.direct && !this.direct.dead) {
      this.direct.write(this.direct.sealer.seal(JSON.stringify(message)))
      return Promise.resolve()
    }
    return this.sendRelay(message)
  }

  sendRelay(message: Json, relay = this.relay) {
    relay.outbound = relay.outbound.then(async () =>
      relay.socket.send(JSON.stringify({ type: "data", payload: await relay.cipher.seal(JSON.stringify(message)) })),
    )
    return relay.outbound
  }

  // --- Direct path.

  /** `path.hello`, resolving with the host's `path.offer`; with `iroh`, the client's endpoint goes with it (§4.2). */
  async hello(paths: readonly string[] = ["lan"], endpoint?: string) {
    const answer = this.waitFor((message) => message.t === "path.offer")
    await this.send({ t: "path.hello", v: 1, paths, ...(endpoint ? { iroh: { endpoint_id: endpoint } } : {}) })
    return answer
  }

  /**
   * Connects to the offer's LAN candidates like the app (§3.5): preamble and frame 0, the host's `path.auth`, then
   * `path.switch` on the relay as the last message there. `tamper` breaks frame 0 to check the host's refusal.
   */
  async connectLan(offer: Json, options: { tamper?: boolean; candidate?: { host: string; port: number } } = {}) {
    const candidate = options.candidate ?? offer.lan[0]
    const conn = randomBytes(16)
    const socket = net.connect({ host: candidate.host, port: candidate.port })
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", () => resolve())
      socket.once("error", reject)
    })
    socket.on("error", () => {})
    const direct = await this.handshake(
      "lan",
      offer,
      conn,
      {
        write: (bytes) => void socket.write(bytes),
        end: () => void socket.end(),
        destroy: () => void socket.destroy(),
        listen: (onData, onClose) => {
          socket.on("data", onData)
          socket.on("close", onClose)
        },
      },
      options.tamper,
    )
    await this.sendRelay({ t: "path.switch", v: 1, path: "lan", conn: direct.conn })
    this.out = "direct"
    return direct.conn
  }

  /**
   * Connects to the offer's p2p endpoint like the app (§4.3): dials it with the offer's hints through the client's
   * engine, writes the preamble (`0x03`) and frame 0, reads the host's `path.auth`, waits for a direct path (10 s),
   * then writes `path.switch` on the relay (unless `switch` is false).
   */
  async connectIroh(offer: Json, client: P2PClient, options: { tamper?: boolean; switch?: boolean } = {}) {
    const stream = await client.dialPath(offer.iroh)
    const conn = randomBytes(16)
    const direct = await this.handshake(
      "iroh",
      offer,
      conn,
      {
        write: (bytes) => stream.write(bytes),
        end: () => stream.end(),
        destroy: () => stream.destroy(),
        listen: (onData, onClose) =>
          stream.listen({ data: (chunk) => onData(Buffer.from(chunk)), drain: () => {}, closed: () => onClose() }),
      },
      options.tamper,
    )
    const deadline = Date.now() + 10_000
    while (!stream.direct && Date.now() < deadline) await Bun.sleep(50)
    if (!stream.direct) {
      direct.destroy()
      this.direct = undefined
      throw new Error("no direct path within 10 s")
    }
    if (options.switch === false) return { conn: direct.conn, stream }
    await this.sendRelay({ t: "path.switch", v: 1, path: "iroh", conn: direct.conn })
    this.out = "direct"
    return { conn: direct.conn, stream }
  }

  /** Preamble and frame 0 on a fresh byte stream, resolving once the host's `path.auth` opens with the offer's keys. */
  private async handshake(
    kind: "lan" | "iroh",
    offer: Json,
    conn: Uint8Array,
    pipe: {
      write(bytes: Uint8Array): void
      end(): void
      destroy(): void
      listen(onData: (chunk: Buffer) => void, onClose: () => void): void
    },
    tamper?: boolean,
  ) {
    const offerBytes = fromBase64url(offer.offer)
    const secret = fromBase64url(offer.secret)
    const keys = connectionKeys(secret, offerBytes, conn, kind)
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => (resolveClosed = resolve))
    const direct: Direct = {
      kind,
      conn: toBase64url(conn),
      offer: offer.offer,
      resumeKey: resumeKey(secret, offerBytes),
      write: pipe.write,
      end: pipe.end,
      destroy: pipe.destroy,
      sealer: new FrameSealer(keys.frameC2H),
      opener: new FrameOpener(keys.frameH2C),
      closed,
      dead: false,
    }
    const decoder = new FrameDecoder()
    let authed!: () => void
    let refused!: (error: Error) => void
    const auth = new Promise<void>((resolve, reject) => {
      authed = resolve
      refused = reject
    })
    let gotAuth = false
    pipe.listen(
      (chunk) => {
        for (const body of decoder.push(chunk)) {
          const { message } = direct.opener.open(body)
          if (!gotAuth) {
            if (message.t !== "path.auth" || message.role !== "host") return refused(new Error("bad host auth"))
            gotAuth = true
            authed()
            continue
          }
          this.fromDirect(direct, message)
        }
      },
      () => {
        direct.dead = true
        resolveClosed()
        if (!gotAuth) refused(new Error("closed before the host answered"))
      },
    )
    // The host switches as soon as it verified frame 0, and its switch on the relay can arrive before its `path.auth`
    // here: the connection must be known by its `conn` from the preamble on.
    const previous = this.direct
    this.direct = direct
    pipe.write(encodePathPreamble(kind, offerBytes, conn))
    const frame0 = direct.sealer.seal(JSON.stringify({ t: "path.auth", v: 1, role: "client" }))
    if (tamper) frame0[frame0.length - 1]! ^= 1
    pipe.write(frame0)
    try {
      await auth
    } catch (error) {
      if (this.direct === direct) this.direct = previous
      throw error
    }
    return direct
  }

  /** A planned move back to the relay (§3.6): the last frame on the direct connection says so. */
  switchToRelay() {
    if (this.out !== "direct" || !this.direct) return
    this.direct.write(this.direct.sealer.seal(JSON.stringify({ t: "path.switch", v: 1, path: "relay" })))
    this.out = "relay"
  }

  /** Breaks the direct connection as a network would; with `report`, writes `path.lost` like the side that noticed. */
  async breakDirect(report = false) {
    const direct = this.direct
    if (!direct) return
    direct.dead = true
    direct.destroy()
    await direct.closed
    if (report) await this.sendRelay({ t: "path.lost", v: 1, conn: direct.conn, reason: "test" })
    this.resetToRelay()
  }

  /** After the relay socket dropped (§3.8): a new channel whose first message is `path.resume`. */
  async resume(hostID: string, hostPublicKey: string, override?: { offer?: string; proof?: string }) {
    const direct = this.direct!
    const options = { ...this.options, hostID, hostPublicKey }
    const relay = await openRelay(options, (opened, text) => this.fromRelay(opened, text))
    const proof = toBase64url(resumeProof(direct.resumeKey, relay.channel))
    const answer = this.waitFor((message) => message.t === "path.resumed")
    await this.sendRelay(
      { t: "path.resume", v: 1, offer: override?.offer ?? direct.offer, proof: override?.proof ?? proof },
      relay,
    )
    this.relay = relay
    const resumed = await answer
    if (!resumed.ok) {
      direct.destroy()
      this.direct = undefined
      this.out = "relay"
      this.reading = "relay"
    }
    return resumed
  }

  close() {
    this.direct?.destroy()
    this.relay.socket.close(1000)
  }

  // --- Receiving in order.

  private fromRelay(relay: Relay, text: string) {
    if (relay !== this.relay) return
    const message = JSON.parse(text)
    if (message.t === "path.lost") {
      this.control.push(message)
      this.notify(message)
      if (this.direct && message.conn === this.direct.conn) {
        this.direct.dead = true
        this.direct.destroy()
        this.resetToRelay()
      }
      return
    }
    // The answer to path.resume comes on the new channel while this client reads its direct connection.
    if (message.t === "path.resumed") {
      this.control.push(message)
      return this.notify(message)
    }
    if (this.reading !== "relay") return void this.heldRelay.push(message)
    this.dispatch(message)
  }

  private fromDirect(direct: Direct, message: Json) {
    if (direct !== this.direct) return
    if (message.t === "path.ping") return direct.write(direct.sealer.seal(JSON.stringify({ t: "path.pong", v: 1 })))
    if (message.t === "path.pong") return
    if (this.reading !== "direct") return void this.heldDirect.push(message)
    this.dispatch(message)
  }

  private dispatch(message: Json) {
    if (message.t === "path.switch") {
      this.control.push(message)
      if (message.path === "relay") {
        this.reading = "relay"
        // The host left the connection: follow it back, so both directions are on the relay and it can close.
        this.switchToRelay()
        this.drain(this.heldRelay)
        // Both directions back: the client may close the connection.
        if (this.out === "relay" && this.direct) {
          this.direct.dead = true
          this.direct.end()
        }
      } else if (this.direct && message.conn === this.direct.conn) {
        this.reading = "direct"
        this.drain(this.heldDirect)
      }
      this.notify(message)
      return
    }
    if (typeof message.t === "string" && message.t.startsWith("path.")) {
      this.control.push(message)
      return this.notify(message)
    }
    this.tunnel(message)
  }

  private drain(queue: Json[]) {
    for (const message of queue.splice(0)) this.dispatch(message)
  }

  private notify(message: Json) {
    const index = this.waiters.findIndex((waiter) => waiter.match(message))
    if (index >= 0) this.waiters.splice(index, 1)[0]!.resolve(message)
  }

  private tunnel(message: Json) {
    let plain = message
    if (plain.t === "frag") {
      this.buffer += plain.data
      if (plain.more) return
      plain = JSON.parse(this.buffer)
      this.buffer = ""
    }
    if (plain.t === "res") {
      this.pending.get(plain.id)?.({ status: plain.status, body: plain.body })
      this.pending.delete(plain.id)
      const stream = this.streams.get(plain.id)
      if (stream) {
        this.streams.delete(plain.id)
        stream.end(`refused ${plain.status}`)
      }
    } else if (plain.t === "evt") this.streams.get(plain.id)?.onEvent(plain.data)
    else if (plain.t === "end") {
      this.streams.get(plain.id)?.end(plain.reason)
      this.streams.delete(plain.id)
    }
  }

  /** What the app does after a loss (§3.7): back to the relay, pending requests failed, streams ended. */
  private resetToRelay() {
    this.out = "relay"
    this.reading = "relay"
    this.heldDirect.length = 0
    this.buffer = ""
    for (const [id, resolve] of this.pending) resolve({ status: 0, body: { retry: true, id } })
    this.pending.clear()
    for (const stream of this.streams.values()) stream.end("lost")
    this.streams.clear()
    this.drain(this.heldRelay)
  }
}
