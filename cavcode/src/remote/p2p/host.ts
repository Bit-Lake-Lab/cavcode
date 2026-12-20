// The p2p engine on the host (DIRECT.md §4, §5): it runs while remote access is on and something needs it, the `iroh`
// path (direct connections on, and the relay lists `iroh`) or local sessions (on, with an engine of 0.2.0 or later).
// It starts with the device key kept in Paths.state, with the relay's iroh relays only when the iroh path needs them
// (no relays at all for local sessions alone), and stays up across relay reconnections so sessions on it outlive the
// relay socket. For local sessions it keeps the certificate fresh while online (at start, then every 24 h, renewing
// under 3 days left, backing off on failures), refreshes the revocation list every 10 minutes, and advertises the
// computer on this network while the engine holds a valid certificate. The engine's identity is tracked exactly: a
// certificate is stored only once the engine took it, and a refused renewal never leaves an identity unpolled.
import { ApiError, SignedOutError } from "../../account/api"
import { AccountStore } from "../../account/store"
import { Brand } from "../../brand"
import { closeCodes } from "../direct/protocol"
import type { DirectService } from "../direct/service"
import { engineVersion, matchesPin, minimumEngine, sidecarBinary, supportsLocal } from "./binary"
import { accountCertificates, type CertificateApi, CertificateStore, pinnedAuthorities } from "./certificate"
import {
  type Authority,
  Engine,
  type EngineStatus,
  type EngineTransport,
  isEngineError,
  type LocalConfigured,
  type LocalEndpoint,
  type Started,
  type StreamDescription,
} from "./engine"
import { DeviceIdentity } from "./identity"
import type { EngineStream } from "./stream"

export const p2pTiming = {
  /** How often the revocation list is fetched while online (§5.2). */
  revocations: 10 * 60_000,
  /** How often the certificate is checked for renewal while online (§5.2). */
  renewal: 24 * 60 * 60_000,
  /** A certificate with less than this left is renewed (§5.2). */
  renewBefore: 3 * 24 * 60 * 60_000,
  /** After a refused renewal the engine keeps the previous certificate only while it has more than this left. */
  keepRefused: 24 * 60 * 60_000,
  /** The wait after a failed renewal; it doubles with each failure in a row, up to `renewRetryMax`. */
  renewRetry: 2 * 60_000,
  renewRetryMax: 6 * 60 * 60_000,
  /** The least time between two certificate requests, whatever asks for them (the API takes 10 an hour). */
  renewMinInterval: 60_000,
  /** The wait before the engine starts again after it exited or failed to start; it doubles up to `restartMax`. */
  restart: 5_000,
  restartMax: 5 * 60_000,
  /** An engine that ran this long before it exited starts again after `restart`, not after a longer wait. */
  stableRun: 60_000,
}

export type P2PTiming = typeof p2pTiming

export interface P2POptions {
  /** The engine binary; by default the one next to CavCode (or `CAVCODE_P2P_BIN` when not built). Null: no engine. */
  readonly binary?: string | null
  /** Starts the engine process; tests and the development host may give their own transport. */
  readonly transport?: (binary: string) => EngineTransport
  /** The engine's version; by default what `--version` prints. Tests with a transport give it here. */
  readonly version?: (binary: string) => string | undefined
  /** Development and tests: no iroh relays at all (direct addresses only). */
  readonly noRelays?: boolean
  /** Development and tests: `http://` iroh relays from the relay are kept (only debug engines take them). */
  readonly allowHttpRelays?: boolean
  /** Development: a fixed UDP port for the path endpoint. */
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

/** The relays a running engine started with: none at all, or a list (empty: iroh's own). */
type RelayMode = { readonly none: true } | { readonly relays: readonly string[] }

const modeKey = (mode: RelayMode | undefined) =>
  !mode ? "" : "none" in mode ? "none" : `relays:${mode.relays.join(" ")}`

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  (a ?? []).join("\n") === (b ?? []).join("\n")

/** The most iroh relays the engine takes (ENGINE_API.md "Limits"). */
const maxRelays = 8

/**
 * The relay's `iroh_relays` as the engine takes them: absolute `https://` URLs without credentials (`http://` only
 * where allowed, for local test relays), no duplicates, at most 8. Anything else is dropped rather than letting one
 * bad entry stop the engine.
 */
export function irohRelayList(urls: readonly unknown[], allowHttp = false): string[] {
  const list: string[] = []
  for (const url of urls) {
    if (list.length === maxRelays) break
    if (typeof url !== "string" || url.length > 512) continue
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) continue
    if (parsed.username || parsed.password || !parsed.hostname) continue
    if (!list.includes(url)) list.push(url)
  }
  return list
}

/** Whether a stored device key can be one: 32 bytes in base64 or base64url, padded or not. */
export function validSecretKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/_-]{43}={0,1}$/.test(value)) return false
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").length === 32
}

/**
 * Certificate requests that failed, per account session, for this process: a new host (remote access turned off and
 * on, a relay reconnection) does not start the backoff over.
 */
const renewals = new Map<string, { failures: number; notBefore: number }>()

/** Tests: forget the certificate request backoff. */
export function resetRenewalBackoff() {
  renewals.clear()
}

interface CertificateInput {
  readonly certificate: string
  readonly discovery_key: string
  readonly revoked: readonly string[]
  /** When the source says it expires (the API's answer or the stored file), epoch milliseconds. */
  readonly expires_at?: number
}

export class HostEngine {
  private engine?: Engine
  private starting?: Promise<void>
  private mode?: RelayMode
  private refusedRelays?: readonly string[]
  private wantedRelays: readonly string[] = []
  private iroh = false
  private online = false
  private localEnabled: boolean
  private stopped = false
  private sessionID?: string
  private endpoint?: string
  private udpPort?: number
  private version?: string
  private localCapable = false
  /** The identity the engine holds now (set when `local_config` succeeds, cleared by `local_clear` or a stop). */
  private configured?: LocalConfigured
  private configuredExpiry = 0
  private advertising?: string
  private readonly warned = new Set<string>()
  private readonly timing: P2PTiming
  private readonly authorities: readonly Authority[]
  private readonly api: CertificateApi
  private timers: ReturnType<typeof setTimeout>[] = []
  private revocationTimer?: ReturnType<typeof setInterval>
  private renewalTimer?: ReturnType<typeof setInterval>
  private expiryTimer?: ReturnType<typeof setTimeout>
  private renewalRetry?: ReturnType<typeof setTimeout>
  private restartTimer?: ReturnType<typeof setTimeout>
  private restartAt = 0
  private restarts = 0
  private startedAt = 0
  private renewing?: Promise<void>

  constructor(
    private readonly context: P2PContext,
    private readonly options: P2POptions = {},
  ) {
    this.localEnabled = options.local ?? true
    this.timing = { ...p2pTiming, ...options.timing }
    this.authorities = options.authorities ?? pinnedAuthorities
    this.api = options.api ?? accountCertificates
  }

  /** The engine's path endpoint id (the device key) while it runs. */
  get endpointID() {
    return this.engine ? this.endpoint : undefined
  }

  /** The path endpoint's UDP port while the engine runs (local sessions use the per-epoch `localEndpoint`). */
  get pathPort() {
    return this.engine ? this.udpPort : undefined
  }

  /** The running engine's version, as it printed it. */
  get engineVersion() {
    return this.engine ? this.version : undefined
  }

  get localOn() {
    return this.localEnabled
  }

  /** The instance name advertised on this network, while local sessions are advertised. */
  get advertised() {
    return this.advertising
  }

  /** This computer's device id as its certificate says, while the engine holds one. */
  get deviceID() {
    return this.configured?.dev
  }

  /** The account of the certificate the engine holds: a local peer must show the same. */
  get account() {
    return this.configured?.acct
  }

  /**
   * The engine's local endpoints, current first (engine 0.2.0 `status.local.endpoints`): what apps dial for a local
   * session. A new one comes every epoch (an hour), so this is read when needed, never kept.
   */
  async localEndpoints(): Promise<readonly LocalEndpoint[]> {
    return (await this.engineStatus())?.local?.endpoints ?? []
  }

  /** What the running engine says about itself (endpoints, advertising, connection attempts), for diagnostics. */
  async engineStatus(): Promise<EngineStatus | undefined> {
    return this.engine?.status().catch(() => undefined)
  }

  /** The relay registered this host: the engine follows its features and relays, and the online duties start. */
  registered(relay: RelayFeatures) {
    if (this.stopped) return
    this.online = true
    this.iroh = relay.features.has("iroh")
    this.wantedRelays = irohRelayList(relay.irohRelays, this.options.allowHttpRelays)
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
    this.timers = []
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
    if (this.sessionID) renewals.delete(this.sessionID)
    await this.stop()
  }

  // --- Lifecycle.

  private get irohWanted() {
    return this.context.direct.isEnabled && this.iroh
  }

  private get wanted() {
    return this.irohWanted || this.localEnabled
  }

  /** The relays the engine should run with: the relay's (or iroh's own) only for the iroh path, otherwise none. */
  private desiredMode(): RelayMode {
    if (this.options.noRelays || !this.irohWanted) return { none: true }
    if (this.refusedRelays && sameList(this.refusedRelays, this.wantedRelays)) return { none: true }
    return { relays: this.wantedRelays }
  }

  private async update() {
    await this.starting?.catch(() => {})
    if (this.stopped) return
    const engine = this.engine
    if (engine && engine.openStreams === 0) {
      if (!this.wanted) return this.shutdown()
      if (modeKey(this.desiredMode()) !== modeKey(this.mode)) {
        this.context.log("p2p engine restarting with other relays")
        await this.shutdown()
      }
    }
    if (this.engine) return this.attachIroh()
    if (!this.wanted || Date.now() < this.restartAt) return
    this.starting = this.start().finally(() => {
      this.starting = undefined
    })
    await this.starting
  }

  private attachIroh() {
    const engine = this.engine
    if (engine && this.irohWanted) this.context.direct.iroh.attach(engine)
    else this.context.direct.iroh.detach()
  }

  private warnOnce(key: string, message: string) {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.context.log(message)
  }

  private async start() {
    const binary = this.options.binary === undefined ? sidecarBinary() : this.options.binary
    if (!binary) {
      if (this.options.binary !== null)
        this.warnOnce(
          "missing",
          "p2p engine not found: direct connections over the internet and local sessions are off",
        )
      return
    }
    // A release runs only the engine it shipped: same size and hash as p2p.json pins for this platform.
    if (this.options.binary === undefined && Brand.built && !matchesPin(binary)) {
      this.warnOnce("pin", "p2p engine next to CavCode is not the one this release ships: it does not run")
      return
    }
    this.version = this.options.version ? this.options.version(binary) : engineVersion(binary)
    this.localCapable = supportsLocal(this.version)
    if (!this.localCapable && this.localEnabled)
      this.warnOnce(
        "old",
        `p2p engine ${this.version ?? "of unknown version"} is older than ${minimumEngine}: local sessions stay off`,
      )
    if (!this.irohWanted && !this.localCapable) return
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
    const result = await this.startEngine(engine, account.sessionId, this.desiredMode())
    if (!result || this.stopped) {
      await engine.stop().catch(() => {})
      if (!result && !this.stopped) this.restartLater("p2p engine did not start")
      return
    }
    this.engine = engine
    this.mode = result.mode
    this.endpoint = result.started.endpoint_id
    this.udpPort = result.started.port
    this.startedAt = Date.now()
    this.context.log(`p2p engine running as ${result.started.endpoint_id}`)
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

  /**
   * Starts the engine with the stored key. The key is replaced only when it is malformed, never because the engine
   * refused a start: a refusal names the relays (or another parameter), so the engine starts again without relays,
   * and local sessions and direct addresses keep working with the same device key.
   */
  private async startEngine(
    engine: Engine,
    sessionID: string,
    mode: RelayMode,
  ): Promise<{ started: Started; mode: RelayMode } | undefined> {
    let key = DeviceIdentity.read(sessionID)
    if (key !== undefined && !validSecretKey(key)) {
      this.context.log("p2p engine: the stored device key is malformed; making a new one")
      DeviceIdentity.forget()
      key = undefined
    }
    const attempt = async (relays: RelayMode) => {
      const started = await engine.start({
        role: "host",
        ...("none" in relays ? { no_relays: true } : relays.relays.length ? { relays: relays.relays } : {}),
        ...(this.options.port ? { port: this.options.port } : {}),
        ...(key ? { secret_key: key } : {}),
      })
      if (started.secret_key) {
        if (validSecretKey(started.secret_key)) DeviceIdentity.write(sessionID, started.secret_key)
        else this.context.log("p2p engine returned a device key that is not 32 bytes; it is not kept")
      }
      return { started, mode: relays }
    }
    try {
      return await attempt(mode)
    } catch (error) {
      let failure = error
      if (isEngineError(error, "INVALID_ARGS") && !("none" in mode)) {
        this.refusedRelays = mode.relays
        this.context.log("p2p engine refused the iroh relays; it runs without relays")
        try {
          return await attempt({ none: true })
        } catch (retry) {
          failure = retry
        }
      }
      this.context.log(`p2p engine did not start: ${failure instanceof Error ? failure.message : failure}`)
      return undefined
    }
  }

  private async shutdown() {
    const engine = this.engine
    this.engine = undefined
    this.mode = undefined
    this.configured = undefined
    this.advertising = undefined
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    this.context.direct.iroh.detach()
    if (engine) {
      await engine.stop().catch(() => {})
      this.context.changed()
    }
  }

  /** The engine exited on its own: its streams are gone; it starts again later if still wanted. */
  private exited(engine: Engine) {
    if (this.engine !== engine) return
    if (Date.now() - this.startedAt >= this.timing.stableRun) this.restarts = 0
    this.engine = undefined
    this.mode = undefined
    this.configured = undefined
    this.advertising = undefined
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    this.context.direct.iroh.detach()
    this.context.changed()
    this.restartLater("p2p engine exited")
  }

  /** Starts the engine again after a wait that doubles with each failure in a row (5 s up to 5 min); logged once. */
  private restartLater(reason: string) {
    const delay = Math.min(this.timing.restart * 2 ** this.restarts, this.timing.restartMax)
    if (this.restarts === 0) this.context.log(`${reason}; starting it again in ${Math.round(delay / 1000)} s`)
    this.restarts++
    this.restartAt = Date.now() + delay
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = this.later(delay, () => {
      this.restartAt = 0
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
    if (!engine || !this.localEnabled || !this.localCapable || !this.sessionID || !this.endpoint) return
    if (this.configured) return
    const stored = CertificateStore.read(this.sessionID, this.endpoint)
    if (!stored) return
    // A stored certificate the engine refuses is of no use: drop it, a new one is requested online.
    if ((await this.configure(engine, stored)) === "refused") CertificateStore.forget()
  }

  /**
   * Gives the engine a certificate. On success the engine's identity is this one: it is tracked, its expiry (the
   * engine-verified `exp`) is scheduled and the computer advertised. A refusal leaves the engine with what it had.
   */
  private async configure(engine: Engine, input: CertificateInput): Promise<LocalConfigured | "refused" | undefined> {
    let identity: LocalConfigured
    try {
      identity = await engine.localConfig({
        certificate: input.certificate,
        authorities: this.authorities,
        revoked: input.revoked,
        discovery_key: input.discovery_key,
      })
    } catch (error) {
      this.context.log(
        `local sessions: the certificate was refused${isEngineError(error) && error.reason ? ` (${error.reason})` : ""}`,
      )
      return isEngineError(error, "CERT_INVALID") ? "refused" : undefined
    }
    if (this.engine !== engine) return undefined
    // A renewal re-checks the open local sessions against the new certificate; those that no longer pass closed.
    if (identity.closed)
      this.context.log(`local sessions: closed ${identity.closed} that the new certificate does not cover`)
    this.configured = identity
    this.configuredExpiry = HostEngine.expiry(identity, input.expires_at)
    this.scheduleExpiry(this.configuredExpiry)
    await this.advertise(engine)
    return identity
  }

  /** When a certificate the engine took expires: its verified `exp`, never later than what the source said. */
  private static expiry(identity: LocalConfigured, stated?: number) {
    const verified = Number.isFinite(identity.exp) && identity.exp > 0 ? identity.exp * 1000 : undefined
    if (verified === undefined) return stated ?? 0
    return stated === undefined ? verified : Math.min(verified, stated)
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
    if (!engine || !sessionID || !endpoint || !this.online || !this.localEnabled || !this.localCapable) return
    const now = Date.now()
    const previous = CertificateStore.read(sessionID, endpoint)
    const expiresAt = this.configured ? this.configuredExpiry : previous?.expires_at
    if (expiresAt !== undefined && expiresAt - now > this.timing.renewBefore) return
    const backoff = renewals.get(sessionID)
    if (backoff && now < backoff.notBefore) return this.retryRenewal(backoff.notBefore - now)
    renewals.set(sessionID, { failures: backoff?.failures ?? 0, notBefore: now + this.timing.renewMinInterval })
    try {
      const proof = await engine.certProof(sessionID)
      const issued = await this.api.issue(proof)
      if (this.engine !== engine) return
      const stated = Date.parse(issued.expires_at)
      const input: CertificateInput = {
        certificate: issued.certificate,
        discovery_key: issued.discovery_key,
        revoked: previous?.revoked ?? [],
        ...(Number.isFinite(stated) ? { expires_at: stated } : {}),
      }
      const result = await this.configure(engine, input)
      if (result === undefined || result === "refused") {
        this.renewalFailed(sessionID)
        if (result === "refused") await this.renewalRefused(engine, previous)
        return
      }
      // Stored only now that the engine holds it, with the expiry the engine verified.
      CertificateStore.write({
        v: 1,
        session_id: sessionID,
        endpoint_id: endpoint,
        certificate: input.certificate,
        expires_at: this.configuredExpiry,
        discovery_key: input.discovery_key,
        revoked: input.revoked,
      })
      renewals.set(sessionID, { failures: 0, notBefore: Date.now() + this.timing.renewMinInterval })
      this.warned.delete("not-configured")
    } catch (error) {
      if (error instanceof SignedOutError) return
      const status = (error as { status?: number }).status
      // A server without a certificate authority answers 503 every time: say it once.
      if (status === 503)
        this.warnOnce("not-configured", "local sessions: the account service does not issue certificates")
      else this.context.log(`local sessions: no certificate (${error instanceof Error ? error.message : error})`)
      this.renewalFailed(sessionID, error instanceof ApiError ? error.retryAfter : undefined)
    }
  }

  /** Waits longer after each failure in a row (2 min doubling to 6 h), at least what the API's Retry-After says. */
  private renewalFailed(sessionID: string, retryAfterSeconds?: number) {
    const failures = (renewals.get(sessionID)?.failures ?? 0) + 1
    const backoff = Math.min(this.timing.renewRetry * 2 ** (failures - 1), this.timing.renewRetryMax)
    const asked = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, 24 * 3600_000) : 0
    const delay = Math.max(backoff, asked, this.timing.renewMinInterval)
    renewals.set(sessionID, { failures, notBefore: Date.now() + delay })
    this.retryRenewal(delay)
  }

  private retryRenewal(delay: number) {
    if (this.renewalRetry) clearTimeout(this.renewalRetry)
    this.renewalRetry = this.later(delay, () => {
      this.renewalRetry = undefined
      void this.renew()
    })
  }

  /**
   * The engine refused the new certificate (it keeps the one it had). The previous certificate stays only while it
   * has more than a day left, given again so the engine certainly holds the one revocations are polled for; otherwise
   * local sessions stop at once (fail closed) until a certificate the engine takes comes.
   */
  private async renewalRefused(engine: Engine, previous: ReturnType<typeof CertificateStore.read>) {
    if (!this.configured) return
    if (previous && this.configuredExpiry - Date.now() > this.timing.keepRefused) {
      const again = await this.configure(engine, previous)
      if (again !== undefined && again !== "refused") return
    }
    this.context.log("local sessions: stopped until the engine accepts a new certificate")
    await this.clearLocal()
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
    if (!this.online || this.stopped || !this.engine || !this.localEnabled || !this.localCapable) return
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
    return timer
  }
}
