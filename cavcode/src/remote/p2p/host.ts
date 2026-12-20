// The p2p engine on the host (DIRECT.md §4, §5): it runs while remote access is on and something needs it, the `iroh`
// path (direct connections on, and the relay lists `iroh`) or local sessions (on, with a certificate). It starts with
// the device key kept in Paths.state, with the relay's iroh relays, and stays up across relay reconnections so
// sessions on it outlive the relay socket. For local sessions it keeps the certificate fresh while online (at start,
// then every 24 h, renewing under 3 days left), refreshes the revocation list every 10 minutes, and advertises the
// computer on this network while the certificate is valid.
import { AccountStore } from "../../account/store"
import { SignedOutError } from "../../account/api"
import { closeCodes } from "../direct/protocol"
import type { DirectService } from "../direct/service"
import { accountCertificates, type CertificateApi, CertificateStore, pinnedAuthorities } from "./certificate"
import {
  type Authority,
  Engine,
  type EngineTransport,
  isEngineError,
  type LocalConfigured,
  type StreamDescription,
} from "./engine"
import { DeviceIdentity } from "./identity"
import { sidecarBinary } from "./sidecar"
import type { EngineStream } from "./stream"

export const p2pTiming = {
  /** How often the revocation list is fetched while online (§5.2). */
  revocations: 10 * 60_000,
  /** How often the certificate is checked for renewal while online (§5.2). */
  renewal: 24 * 60 * 60_000,
  /** A certificate with less than this left is renewed (§5.2). */
  renewBefore: 3 * 24 * 60 * 60_000,
  /** Before the engine is started again after it exited on its own. */
  restart: 5_000,
}

export type P2PTiming = typeof p2pTiming

export interface P2POptions {
  /** The sidecar binary; by default the one next to CavCode (or `CAVCODE_P2P_BIN`). Null turns the engine off. */
  readonly binary?: string | null
  /** Starts the engine process; tests and the development host may give their own transport. */
  readonly transport?: (binary: string) => EngineTransport
  /** Development and tests: no iroh relays at all (direct addresses only). */
  readonly noRelays?: boolean
  /** Development: a fixed UDP port. */
  readonly port?: number
  /** Local sessions on (the default) or off (DIRECT.md §6). */
  readonly local?: boolean
  /** The certificate authorities to trust; production uses the pinned ones. Tests and the development host only. */
  readonly authorities?: readonly Authority[]
  readonly api?: CertificateApi
  readonly timing?: Partial<P2PTiming>
}

export interface P2PContext {
  readonly direct: DirectService
  readonly log: (message: string) => void
  /** The name advertised on this network. */
  readonly name: () => string
  /** A local session the engine admitted (certificates checked): the host decides whether to take it. */
  readonly local: (stream: EngineStream, description: StreamDescription) => void
  /** Something the status shows changed. */
  readonly changed: () => void
}

/** What the relay said when the host registered (DIRECT.md §2.1). */
export interface RelayFeatures {
  readonly features: ReadonlySet<string>
  readonly irohRelays: readonly string[]
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  (a ?? []).join("\n") === (b ?? []).join("\n")

export class HostEngine {
  private engine?: Engine
  private starting?: Promise<void>
  private relays?: readonly string[]
  private wantedRelays?: readonly string[]
  private iroh = false
  private online = false
  private localEnabled: boolean
  private stopped = false
  private sessionID?: string
  private endpoint?: string
  private udpPort?: number
  private configured?: LocalConfigured
  private advertising?: string
  private missing = false
  private readonly timing: P2PTiming
  private readonly authorities: readonly Authority[]
  private readonly api: CertificateApi
  private timers: ReturnType<typeof setTimeout>[] = []
  private revocationTimer?: ReturnType<typeof setInterval>
  private renewalTimer?: ReturnType<typeof setInterval>
  private expiryTimer?: ReturnType<typeof setTimeout>
  private renewing?: Promise<void>
  private notConfigured = false

  constructor(
    private readonly context: P2PContext,
    private readonly options: P2POptions = {},
  ) {
    this.localEnabled = options.local ?? true
    this.timing = { ...p2pTiming, ...options.timing }
    this.authorities = options.authorities ?? pinnedAuthorities
    this.api = options.api ?? accountCertificates
  }

  /** The engine's endpoint id while it runs. */
  get endpointID() {
    return this.engine ? this.endpoint : undefined
  }

  /** The engine's UDP port (IPv4 and IPv6) while it runs. */
  get port() {
    return this.engine ? this.udpPort : undefined
  }

  get localOn() {
    return this.localEnabled
  }

  /** The instance name advertised on this network, while local sessions are advertised. */
  get advertised() {
    return this.advertising
  }

  /** This computer's device id as its certificate says, while local sessions are configured. */
  get deviceID() {
    return this.configured?.dev
  }

  /** The relay registered this host: the engine follows its features and relays, and the online duties start. */
  registered(relay: RelayFeatures) {
    if (this.stopped) return
    this.online = true
    this.iroh = relay.features.has("iroh")
    this.wantedRelays = relay.irohRelays
    void this.update().then(() => this.onlineDuties())
  }

  /** The relay socket closed: the engine keeps running (sessions on it go on), the online duties pause. */
  offline() {
    this.online = false
    if (this.revocationTimer) clearInterval(this.revocationTimer)
    if (this.renewalTimer) clearInterval(this.renewalTimer)
    this.revocationTimer = this.renewalTimer = undefined
  }

  /** Direct connections were turned on or off: the `iroh` path follows. */
  directChanged() {
    void this.update()
  }

  /** Local sessions turned on or off (DIRECT.md §6): off stops advertising and closes the local sessions. */
  setLocal(enabled: boolean) {
    if (enabled === this.localEnabled) return false
    this.localEnabled = enabled
    if (!enabled) void this.clearLocal()
    void this.update().then(() => {
      if (enabled) return this.configureLocal().then(() => this.onlineDuties())
    })
    this.context.changed()
    return true
  }

  /** Remote access stops: the engine shuts down (its streams close with code 5). */
  async stop() {
    this.stopped = true
    this.offline()
    for (const timer of this.timers) clearTimeout(timer)
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    await this.starting?.catch(() => {})
    await this.shutdown()
  }

  /** Sign-out (DIRECT.md §5.1): local sessions close, and the device key and certificate are forgotten. */
  async signedOut() {
    const engine = this.engine
    if (engine) await engine.localClear().catch(() => {})
    DeviceIdentity.forget()
    CertificateStore.forget()
    await this.stop()
  }

  // --- Lifecycle.

  private get wanted() {
    return (this.context.direct.isEnabled && this.iroh) || this.localEnabled
  }

  private async update() {
    await this.starting?.catch(() => {})
    if (this.stopped) return
    const engine = this.engine
    if (engine && !this.wanted && engine.openStreams === 0) return this.shutdown()
    if (engine && !sameList(this.relays, this.wantedRelays) && engine.openStreams === 0 && !this.options.noRelays) {
      this.context.log("p2p engine restarting with the relay's iroh relays")
      await this.shutdown()
    }
    if (this.engine) return this.attachIroh()
    if (!this.wanted) return
    this.starting = this.start().finally(() => {
      this.starting = undefined
    })
    await this.starting
  }

  private attachIroh() {
    const engine = this.engine
    if (engine && this.iroh && this.context.direct.isEnabled) this.context.direct.iroh.attach(engine)
    else this.context.direct.iroh.detach()
  }

  private async start() {
    const binary = this.options.binary === undefined ? sidecarBinary() : this.options.binary
    if (!binary) {
      if (!this.missing && this.options.binary !== null)
        this.context.log("p2p engine not found: direct connections over the internet and local sessions are off")
      this.missing = true
      return
    }
    const account = AccountStore.read()
    if (!account) return
    this.sessionID = account.sessionId
    const engine = this.options.transport
      ? new Engine(this.options.transport(binary))
      : Engine.spawn({ binary, log: this.context.log })
    engine.listen({
      stream: (stream, description) => this.incoming(stream, description),
      address: (address) => {
        if (this.engine === engine) this.context.direct.iroh.addressChanged(address)
      },
      error: (event) => this.context.log(`p2p engine: ${event.message ?? event.code ?? "error"}`),
      streamClosed: () => void this.update(),
      exited: () => this.exited(engine),
    })
    const relays = this.options.noRelays ? undefined : this.wantedRelays
    const started = await this.startEngine(engine, account.sessionId, relays)
    if (!started) return void engine.stop().catch(() => {})
    if (this.stopped) return void engine.stop().catch(() => {})
    this.engine = engine
    this.relays = relays
    this.endpoint = started.endpoint_id
    this.udpPort = started.port
    this.context.log(`p2p engine running as ${started.endpoint_id}`)
    this.attachIroh()
    void engine
      .addr(3_000)
      .then((address) => {
        if (this.engine === engine) this.context.direct.iroh.addressChanged(address)
      })
      .catch(() => {})
    if (this.localEnabled) await this.configureLocal()
    this.context.changed()
  }

  /** Starts the engine with the stored key; a key the engine refuses is replaced by a new one. */
  private async startEngine(engine: Engine, sessionID: string, relays: readonly string[] | undefined) {
    const stored = DeviceIdentity.read(sessionID)
    const options = {
      role: "host" as const,
      ...(relays?.length ? { relays } : {}),
      ...(this.options.noRelays ? { no_relays: true } : {}),
      ...(this.options.port ? { port: this.options.port } : {}),
    }
    try {
      const started = await engine.start({ ...options, ...(stored ? { secret_key: stored } : {}) })
      if (started.secret_key) DeviceIdentity.write(sessionID, started.secret_key)
      return started
    } catch (error) {
      if (stored && isEngineError(error, "INVALID_ARGS")) {
        this.context.log("p2p engine refused the stored device key; making a new one")
        DeviceIdentity.forget()
        try {
          const started = await engine.start(options)
          if (started.secret_key) DeviceIdentity.write(sessionID, started.secret_key)
          return started
        } catch {}
      }
      this.context.log(`p2p engine did not start: ${error instanceof Error ? error.message : error}`)
      return undefined
    }
  }

  private async shutdown() {
    const engine = this.engine
    this.engine = undefined
    this.configured = undefined
    this.advertising = undefined
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    this.context.direct.iroh.detach()
    if (engine) {
      await engine.stop().catch(() => {})
      this.context.changed()
    }
  }

  /** The engine exited on its own: its streams are gone; it starts again a moment later if still wanted. */
  private exited(engine: Engine) {
    if (this.engine !== engine) return
    this.context.log("p2p engine exited")
    this.engine = undefined
    this.configured = undefined
    this.advertising = undefined
    this.context.direct.iroh.detach()
    this.context.changed()
    this.later(this.timing.restart, () => {
      void this.update().then(() => this.onlineDuties())
    })
  }

  private incoming(stream: EngineStream, description: StreamDescription) {
    if (description.alpn === "path")
      return this.context.direct.iroh.accept({
        stream,
        endpointID: description.endpoint_id,
        dialed: description.dialed,
        offers: description.offers ?? [],
      })
    if (description.alpn === "local" && description.peer && this.localEnabled && !description.dialed)
      return this.context.local(stream, description)
    stream.destroy(closeCodes.notAllowed)
  }

  // --- Local sessions (§5).

  /** Hands the stored certificate to the engine, so local sessions work offline too; renewal is an online duty. */
  private async configureLocal() {
    const engine = this.engine
    if (!engine || !this.localEnabled || !this.sessionID || !this.endpoint || this.configured) return
    const stored = CertificateStore.read(this.sessionID, this.endpoint)
    if (stored) await this.apply(engine, stored)
  }

  private async apply(engine: Engine, stored: NonNullable<ReturnType<typeof CertificateStore.read>>) {
    try {
      this.configured = await engine.localConfig({
        certificate: stored.certificate,
        authorities: this.authorities,
        revoked: stored.revoked,
        discovery_key: stored.discovery_key,
      })
    } catch (error) {
      this.configured = undefined
      this.context.log(
        `local sessions: the certificate was refused${isEngineError(error) && error.reason ? ` (${error.reason})` : ""}`,
      )
      if (isEngineError(error, "CERT_INVALID")) CertificateStore.forget()
      return
    }
    this.scheduleExpiry(stored.expires_at)
    await this.advertise(engine)
  }

  private async advertise(engine: Engine) {
    if (!this.configured || !this.localEnabled || this.engine !== engine) return
    try {
      const advertised = await engine.advertiseStart({
        name: this.context.name().slice(0, 60),
        dev: this.configured.dev,
      })
      this.advertising = advertised.instance
    } catch (error) {
      this.advertising = undefined
      this.context.log(
        `local sessions: not advertised on this network (${error instanceof Error ? error.message : error})`,
      )
    }
    this.context.changed()
  }

  /** Gets a new certificate when there is none or it has less than 3 days left. Online only. */
  private renew(): Promise<void> {
    this.renewing ??= this.renewNow().finally(() => {
      this.renewing = undefined
    })
    return this.renewing
  }

  private async renewNow() {
    const engine = this.engine
    const sessionID = this.sessionID
    const endpoint = this.endpoint
    if (!engine || !sessionID || !endpoint || !this.online || !this.localEnabled) return
    const stored = CertificateStore.read(sessionID, endpoint)
    if (stored && stored.expires_at - Date.now() > this.timing.renewBefore) return
    try {
      const proof = await engine.certProof(sessionID)
      const issued = await this.api.issue(proof)
      const expires = Date.parse(issued.expires_at)
      if (!Number.isFinite(expires)) throw new Error("the certificate has no expiry")
      if (this.engine !== engine) return
      const next = {
        v: 1 as const,
        session_id: sessionID,
        endpoint_id: endpoint,
        certificate: issued.certificate,
        expires_at: expires,
        discovery_key: issued.discovery_key,
        revoked: stored?.revoked ?? [],
      }
      CertificateStore.write(next)
      this.notConfigured = false
      await this.apply(engine, next)
    } catch (error) {
      if (error instanceof SignedOutError) return
      const status = (error as { status?: number }).status
      // A server without a certificate authority answers 503 every time: say it once.
      if (status === 503) {
        if (!this.notConfigured) this.context.log("local sessions: the account service does not issue certificates")
        this.notConfigured = true
        return
      }
      this.context.log(`local sessions: no certificate (${error instanceof Error ? error.message : error})`)
    }
  }

  /** Fetches the revocation list and closes local sessions of ended account sessions (§5.2). Online only. */
  private async refreshRevocations() {
    const engine = this.engine
    if (!engine || !this.configured || !this.online || !this.sessionID || !this.endpoint) return
    let revoked: readonly string[]
    try {
      revoked = await this.api.revocations()
    } catch (error) {
      if (!(error instanceof SignedOutError))
        this.context.log(`local sessions: revocations not fetched (${error instanceof Error ? error.message : error})`)
      return
    }
    if (this.engine !== engine) return
    const { closed } = await engine.setRevoked(revoked).catch(() => ({ closed: 0 }))
    if (closed) this.context.log(`local sessions: closed ${closed} of ended account sessions`)
    const stored = CertificateStore.read(this.sessionID, this.endpoint)
    if (stored) CertificateStore.write({ ...stored, revoked: [...revoked] })
  }

  /** While online: revocations now and every 10 minutes, the certificate checked now and every 24 h. */
  private async onlineDuties() {
    if (!this.online || this.stopped || !this.engine || !this.localEnabled) return
    if (!this.renewalTimer) {
      this.renewalTimer = setInterval(() => void this.renew(), this.timing.renewal)
      this.renewalTimer.unref?.()
    }
    await this.renew()
    if (!this.revocationTimer) {
      this.revocationTimer = setInterval(() => void this.refreshRevocations(), this.timing.revocations)
      this.revocationTimer.unref?.()
    }
    await this.refreshRevocations()
  }

  /** At expiry the certificate is no use: local sessions stop until a new one comes. */
  private scheduleExpiry(expiresAt: number) {
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    const delay = Math.min(Math.max(0, expiresAt - Date.now()), 2 ** 31 - 1)
    this.expiryTimer = setTimeout(() => {
      this.context.log("local sessions: the certificate expired")
      void this.clearLocal().then(() => this.renew())
    }, delay)
    this.expiryTimer.unref?.()
  }

  /** Stops advertising and closes local sessions; the certificate stays on disk for later. */
  private async clearLocal() {
    const engine = this.engine
    this.configured = undefined
    this.advertising = undefined
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    if (engine) await engine.localClear().catch(() => {})
    this.context.changed()
  }

  private later(ms: number, run: () => void) {
    const timer = setTimeout(() => {
      this.timers = this.timers.filter((entry) => entry !== timer)
      if (!this.stopped) run()
    }, ms)
    timer.unref?.()
    this.timers.push(timer)
  }
}
