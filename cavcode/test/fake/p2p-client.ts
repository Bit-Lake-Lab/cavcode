// An app's p2p engine for the tests (cavchat-cloud docs/DIRECT.md §4, §5): the real cavchat-p2p sidecar in the client
// role, driven like the apps drive it: dialing the host's endpoint for an `iroh` offer, and for a local session getting
// a client certificate from the account API, configuring it, dialing the host without the relay and speaking the
// local session's protocol (`path.info`, then the tunnel over length-prefixed JSON).
import fs from "fs"
import path from "path"
import { Engine, type StreamDescription } from "../../src/remote/p2p/engine"
import type { EngineStream } from "../../src/remote/p2p/stream"
import { encodeMessage, MessageDecoder } from "../../src/remote/local/link"
import { testAuthority } from "./authority"

type Json = Record<string, any>

/** The sidecar the tests run: `CAVCODE_P2P_BIN`, else the build pinned in p2p.json if it is on this machine. */
export function testSidecar(): string | undefined {
  const configured = process.env.CAVCODE_P2P_BIN?.trim()
  if (configured) return fs.existsSync(configured) ? configured : undefined
  try {
    const pin = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "..", "..", "p2p.json"), "utf8"))
    const target = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "arm64" ? "arm64" : "x64"}`
    const file = pin.targets?.[target]?.file
    const dist = process.env.CAVCODE_P2P_DIST ?? "/Volumes/Data/cavcode-dist/p2p"
    const candidate = file ? path.join(dist, pin.commit, file) : undefined
    return candidate && fs.existsSync(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

export class P2PClient {
  private constructor(
    readonly engine: Engine,
    readonly endpointID: string,
  ) {}

  static async start(binary: string, options: { noRelays?: boolean } = {}) {
    const engine = Engine.spawn({ binary })
    // A client's streams are the ones it dials; the dial's answer hands them over.
    engine.listen({ stream: () => {} })
    const started = await engine.start({ role: "client", ...(options.noRelays ? { no_relays: true } : {}) })
    return new P2PClient(engine, started.endpoint_id)
  }

  /** Dials the host's endpoint with the offer's hints and returns the stream (§4.3 step 1). */
  async dialPath(iroh: { endpoint_id: string; relay_url: string | null; direct_addrs: readonly string[] }) {
    const description = await this.engine.dialPath({
      endpoint_id: iroh.endpoint_id,
      ...(iroh.relay_url ? { relay_url: iroh.relay_url } : {}),
      direct_addrs: iroh.direct_addrs,
      timeout_ms: 10_000,
    })
    return this.engine.adopt(description)
  }

  /** Gets a client certificate for `sessionId` from the account API and hands it to the engine (§5.2). */
  async certify(api: string, credentials: { idToken: string; sessionId: string }) {
    const proof = await this.engine.certProof(credentials.sessionId)
    const response = await fetch(`${api}/v1/remote/certificate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.idToken}`,
        "x-cavchat-session": credentials.sessionId,
        "content-type": "application/json",
      },
      body: JSON.stringify(proof),
    })
    if (!response.ok) throw new Error(`certificate refused: ${response.status} ${await response.text()}`)
    const issued = (await response.json()) as Json
    return this.engine.localConfig({
      certificate: issued.certificate,
      authorities: [testAuthority],
      discovery_key: issued.discovery_key,
    })
  }

  /** Dials the host on `cavcode/local/1` without relays; the engine runs the certificate exchange (§5.4 steps 1–3). */
  async dialLocal(endpointID: string, addrs: readonly string[]) {
    const description = await this.engine.dialLocal({ endpoint_id: endpointID, addrs, timeout_ms: 5_000 })
    return { stream: this.engine.adopt(description), description }
  }

  stop() {
    return this.engine.stop()
  }
}

/** The app's side of a local session after the certificate exchange: `path.info` both ways, then the tunnel. */
export class LocalClient {
  private readonly decoder = new MessageDecoder()
  private next = 1
  private readonly pending = new Map<number, (response: { status: number; body: any }) => void>()
  private readonly streams = new Map<number, (data: any) => void>()
  private infoResolve!: (info: Json) => void
  /** The host's `path.info`. */
  readonly info: Promise<Json>
  readonly closed: Promise<{ reason: string; code?: number }>
  /** Every message the host sent, in order. */
  readonly received: Json[] = []

  constructor(
    readonly stream: EngineStream,
    readonly description: StreamDescription,
    hello: Json = { t: "path.info", v: 1, name: "Pixel 9", platform: "android" },
  ) {
    this.info = new Promise((resolve) => (this.infoResolve = resolve))
    let closed!: (value: { reason: string; code?: number }) => void
    this.closed = new Promise((resolve) => (closed = resolve))
    stream.listen({
      data: (chunk) => {
        for (const text of this.decoder.push(chunk)) this.receive(JSON.parse(text))
      },
      drain: () => {},
      closed: () => closed(stream.closedBy ?? { reason: "closed" }),
    })
    if (hello) this.send(hello)
  }

  send(message: Json) {
    this.stream.write(encodeMessage(JSON.stringify(message)))
  }

  request(method: string, route: string) {
    const id = this.next++
    const response = new Promise<{ status: number; body: any }>((resolve) => this.pending.set(id, resolve))
    this.send({ t: "req", id, method, path: route, query: {}, body: null })
    return response
  }

  subscribe(route: string, onEvent: (data: any) => void) {
    const id = this.next++
    this.streams.set(id, onEvent)
    this.send({ t: "sub", id, path: route })
  }

  close() {
    this.stream.destroy()
  }

  private receive(message: Json) {
    this.received.push(message)
    if (message.t === "path.info") return this.infoResolve(message)
    if (message.t === "path.ping") return this.send({ t: "path.pong", v: 1 })
    if (message.t === "res") {
      this.pending.get(message.id)?.({ status: message.status, body: message.body })
      this.pending.delete(message.id)
    } else if (message.t === "evt") this.streams.get(message.id)?.(message.data)
  }
}
