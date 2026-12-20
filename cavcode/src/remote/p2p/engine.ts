// The p2p engine as CavCode uses it (cavchat-p2p docs/ENGINE_API.md): typed commands over the sidecar, and one
// EngineStream per QUIC stream, routed from the engine's stream events. Everything security-critical (the allowlist,
// certificate checks, discovery) runs inside the engine; this side decides what to allow and what to do with the bytes.
import { EngineError, type EngineEvent, Sidecar, type SidecarOptions } from "./sidecar"
import { EngineStream } from "./stream"

export { EngineError } from "./sidecar"

export type Role = "host" | "client"

/** The QUIC path a stream's connection uses now: an IP path, an iroh relay, or none yet. */
export type Route = "direct" | "relay" | "none"

/** Whether a direct path's remote address is on this network or on the internet; null on a relay. */
export type Network = "private" | "public" | null

/** A peer's verified certificate fields, on a local session (DIRECT.md §5.2). */
export interface PeerCertificate {
  readonly acct: string
  readonly dev: string
  readonly sid: string
  readonly role: Role
  readonly exp: number
}

/** What `stream_opened` and the dial commands describe. */
export interface StreamDescription {
  readonly stream_id: number
  readonly alpn: "path" | "local"
  /**
   * The remote endpoint. On a local stream (engine 0.2.0) it is a key the peer makes for each epoch and says nothing
   * about who it is: identity comes only from `peer`.
   */
  readonly endpoint_id: string
  readonly dialed: boolean
  readonly path: Route
  readonly network: Network
  readonly rtt_ms?: number
  readonly tag?: string
  /** On a host's `path` stream: the offers the remote endpoint was admitted for. */
  readonly offers?: readonly string[]
  /** On a local stream: the peer's verified certificate. */
  readonly peer?: PeerCertificate
}

/** The endpoint's address for an offer (DIRECT.md §4.2). */
export interface EndpointAddress {
  readonly endpoint_id: string
  readonly relay_url: string | null
  readonly direct_addrs: readonly string[]
}

export interface StartOptions {
  readonly role: Role
  /** The device's secret key (base64url, 32 bytes); without one the engine makes one and returns it once. */
  readonly secret_key?: string
  readonly relays?: readonly string[]
  readonly no_relays?: boolean
  readonly port?: number
}

export interface Started {
  readonly endpoint_id: string
  readonly role: Role
  readonly port: number
  /** Only when the engine generated the key: store it, never log it. */
  readonly secret_key?: string
}

export interface Authority {
  readonly kid: string
  readonly public_key: string
}

/** One of a host's per-epoch local endpoints (engine 0.2.0, DIRECT.md §5.1): what local sessions dial. */
export interface LocalEndpoint {
  readonly endpoint_id: string
  readonly port: number
  readonly epoch?: number
  /** False for a replaced endpoint that only finishes its sessions. */
  readonly accepting?: boolean
}

/** What `status` says (only the parts CavCode reads). */
export interface EngineStatus {
  readonly started: boolean
  readonly endpoint_id?: string
  readonly port?: number
  readonly local?: { readonly configured: boolean; readonly endpoints?: readonly LocalEndpoint[] }
  readonly advertising?: string | null
  /** Connection attempts on every endpoint since `start` (engine 0.2.0, "Admission and floods"). */
  readonly incoming?: {
    readonly accepted: number
    readonly retried: number
    readonly refused: number
    readonly ignored: number
    readonly handshakes: number
  }
}

export interface LocalConfigured {
  readonly acct: string
  readonly dev: string
  readonly sid: string
  readonly role: Role
  readonly exp: number
  readonly closed: number
}

/** The commands this side sends, and the events it routes (the sidecar is one implementation, a test double another). */
export interface EngineTransport {
  request<T = Record<string, unknown>>(method: string, params?: object, data?: Uint8Array): Promise<T>
  onEvent(listener: (event: EngineEvent) => void): () => void
  readonly exited: Promise<unknown>
  close(): Promise<void>
}

export interface EngineHandlers {
  /** A stream the engine opened towards this side (or dialed by it): its first event. */
  stream?(stream: EngineStream, description: StreamDescription): void
  /** The endpoint's address changed: new offer material. */
  address?(address: EndpointAddress): void
  /** A connection the engine refused; `endpoint_id` is null when it was refused before the handshake (0.2.0). */
  rejected?(event: { endpoint_id?: string | null; alpn?: string; reason?: string }): void
  peerFound?(event: { endpoint_id: string; name: string; dev: string; addrs: readonly string[] }): void
  peerLost?(event: { endpoint_id: string }): void
  error?(event: { code?: string; message?: string }): void
  /** A stream closed (the engine may now be idle). */
  streamClosed?(): void
  /** The engine process went away while it was running. */
  exited?(): void
}

export class Engine {
  private readonly streams = new Map<number, EngineStream>()
  private handlers: EngineHandlers = {}
  private stopping = false

  constructor(private readonly transport: EngineTransport) {
    transport.onEvent((event) => this.event(event))
    void transport.exited.then(() => {
      for (const stream of [...this.streams.values()]) stream.gone("shutdown")
      this.streams.clear()
      if (!this.stopping) this.handlers.exited?.()
    })
  }

  static spawn(options: SidecarOptions) {
    return new Engine(new Sidecar(options))
  }

  listen(handlers: EngineHandlers) {
    this.handlers = handlers
  }

  /** Streams open now. */
  get openStreams() {
    return this.streams.size
  }

  start(options: StartOptions) {
    return this.transport.request<Started>("start", options)
  }

  addr(waitMs?: number) {
    return this.transport.request<EndpointAddress>("addr", waitMs ? { wait_ms: waitMs } : {})
  }

  status() {
    return this.transport.request<EngineStatus>("status")
  }

  certProof(sessionID: string) {
    return this.transport.request<{ public_key: string; role: Role; proof: string }>("cert_proof", {
      session_id: sessionID,
    })
  }

  allow(entry: { endpoint_id: string; offer: string; channel?: string; expires_in_ms?: number }) {
    return this.transport.request<{ entries: number }>("allow", entry)
  }

  /** Removes allowlist entries; with `close_open` (engine 0.2.0) also closes the open path streams they admitted. */
  disallow(
    which: ({ offer: string } | { channel: string } | { endpoint_id: string } | { all: true }) & {
      close_open?: boolean
    },
  ) {
    return this.transport.request<{ removed: number; entries: number; closed?: number }>("disallow", which)
  }

  localConfig(config: {
    certificate: string
    authorities: readonly Authority[]
    revoked?: readonly string[]
    discovery_key?: string
  }) {
    return this.transport.request<LocalConfigured>("local_config", config)
  }

  setRevoked(revoked: readonly string[]) {
    return this.transport.request<{ closed: number }>("set_revoked", { revoked })
  }

  localClear() {
    return this.transport.request<{ closed: number }>("local_clear")
  }

  /** Host: advertises the current local endpoint; 0.2.0 also returns that endpoint's id. */
  advertiseStart(input: { name?: string; dev: string }) {
    return this.transport.request<{ instance: string; port: number; endpoint_id?: string }>("advertise_start", input)
  }

  advertiseStop() {
    return this.transport.request("advertise_stop")
  }

  /** Client: browses this network for hosts of the account (`peer_found`, `peer_lost`). */
  browseStart() {
    return this.transport.request("browse_start")
  }

  dialPath(input: {
    endpoint_id: string
    relay_url?: string | null
    direct_addrs?: readonly string[]
    timeout_ms?: number
    tag?: string
  }) {
    return this.transport.request<StreamDescription>("dial_path", input)
  }

  dialLocal(input: { endpoint_id: string; addrs: readonly string[]; timeout_ms?: number; tag?: string }) {
    return this.transport.request<StreamDescription>("dial_local", input)
  }

  /** @internal Used by EngineStream: one write in flight per stream, each answered once QUIC took the bytes. */
  write(streamID: number, data: Uint8Array) {
    return this.transport.request<{ written: number }>("write", { stream_id: streamID }, data)
  }

  /** @internal */ finish(streamID: number) {
    return this.transport.request("finish", { stream_id: streamID })
  }

  /** @internal */ closeStream(streamID: number, code: number) {
    return this.transport.request("close", { stream_id: streamID, code })
  }

  /** The stream a dial returned, registered before its first event can arrive. */
  adopt(description: StreamDescription) {
    return this.streams.get(description.stream_id) ?? this.open(description)
  }

  /** Shuts the engine down and ends the process (stdin closes; the engine closes every stream with code 5). */
  async stop() {
    this.stopping = true
    await this.transport.close()
  }

  private open(description: StreamDescription) {
    const stream = new EngineStream(this, description)
    this.streams.set(description.stream_id, stream)
    return stream
  }

  private event(event: EngineEvent) {
    switch (event.type) {
      case "stream_opened": {
        const description = event as unknown as StreamDescription
        if (typeof description.stream_id !== "number" || this.streams.has(description.stream_id)) return
        const stream = this.open(description)
        if (this.handlers.stream) this.handlers.stream(stream, description)
        else stream.destroy()
        return
      }
      case "stream_data":
      case "path_changed":
      case "stream_end":
      case "stream_closed": {
        const stream = this.streams.get(Number(event.stream_id))
        if (!stream) return
        if (event.type === "stream_data") stream.received(typeof event.data === "string" ? event.data : "")
        else if (event.type === "path_changed")
          stream.routed(event.path as Route, (event.network ?? null) as Network, event.rtt_ms as number | undefined)
        else if (event.type === "stream_end") stream.peerEnded()
        else {
          this.streams.delete(stream.streamID)
          stream.gone(String(event.reason ?? "closed"), typeof event.code === "number" ? event.code : undefined)
          this.handlers.streamClosed?.()
        }
        return
      }
      case "addr_changed":
        return this.handlers.address?.(event as unknown as EndpointAddress)
      case "rejected":
        return this.handlers.rejected?.(event as never)
      case "peer_found":
        return this.handlers.peerFound?.(event as never)
      case "peer_lost":
        return this.handlers.peerLost?.(event as never)
      case "error":
        return this.handlers.error?.(event as never)
    }
  }
}

export const isEngineError = (error: unknown, code?: string): error is EngineError =>
  error instanceof EngineError && (!code || error.code === code)
