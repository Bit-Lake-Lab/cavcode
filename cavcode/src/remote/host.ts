// The remote host: the background service's socket to the relay (cavchat-cloud docs/API.md, "CavCode remote
// sessions"), one session per connected app, each tunnelling the service's own API (remote-api.md) over its relay
// channel or a direct connection (cavchat-cloud docs/DIRECT.md), and the apps on local sessions through the p2p
// engine, which work without the relay (DIRECT.md §5).
import fs from "fs"
import path from "path"
import { SignedOutError } from "../account/api"
import { AccountSession } from "../account/session"
import { AccountStore } from "../account/store"
import { hostName } from "../account/device"
import { Brand } from "../brand"
import { sse } from "../mesh/client"
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"
import { sleep } from "../util/sleep"
import {
  Cipher,
  deriveKeys,
  exportPrivate,
  fingerprint,
  fromBase64url,
  generate,
  importPrivate,
  type KeyPair,
  protocol,
  toBase64url,
} from "./crypto"
import { closeCodes, type PathKind } from "./direct/protocol"
import { type DirectOptions, DirectService } from "./direct/service"
import type { Timer } from "./direct/clock"
import { LocalSession } from "./local/session"
import type { StreamDescription } from "./p2p/engine"
import { HostEngine, type P2POptions } from "./p2p/host"
import type { EngineStream } from "./p2p/stream"
import { RelayChannel } from "./relay-channel"
import { RemoteSession, type SessionContext, type SessionDevice } from "./session"
import { RemoteStatusFile, type RemoteStatus } from "./status"
import { type Local, StreamRefused } from "./tunnel"

export interface HostOptions {
  /** The background service's loopback port and password. */
  readonly port: number
  readonly password: string
  readonly name?: string
  readonly log?: (message: string) => void
  /** Direct connections: on unless `enabled` is false; tests also inject clocks, servers and addresses. */
  readonly direct?: DirectOptions
  /** The p2p engine: local sessions on unless `local` is false; tests and the dev host pick the binary and authorities. */
  readonly p2p?: P2POptions
}

/** Clients per host, relay channels and local sessions together (cavchat-cloud docs/CAVCODE.md §4, DIRECT.md §5.4). */
const maxClients = 8

/** The relay socket while it is registered, and what the relay said it supports (DIRECT.md §2.1). */
interface RelayLink {
  readonly features: ReadonlySet<string>
  readonly irohRelays: readonly string[]
  send(message: Record<string, unknown>): void
}

/** Path values the relay counts in a `path` report (DIRECT.md §2.2). */
const reported: ReadonlySet<PathKind> = new Set(["relay", "lan", "iroh"])

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 16) : []

/** This computer's remote key, kept so its fingerprint stays the same from one connection to the next. */
export async function hostKey(): Promise<KeyPair> {
  const file = path.join(Paths.state, "remote-key.json")
  const stored = readJson<{ jwk?: JsonWebKey }>(file)
  if (stored?.jwk) {
    try {
      return await importPrivate(stored.jwk)
    } catch {}
  }
  const pair = await generate()
  writeJson(file, { jwk: await exportPrivate(pair) }, 0o600)
  return pair
}

export function localAPI(port: number, password: string): Local {
  const base = `http://127.0.0.1:${port}`
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const url = (route: string, query: URLSearchParams) => {
    const search = query.toString()
    return `${base}${route}${search ? `?${search}` : ""}`
  }
  return {
    async request(method, route, query, body, signal) {
      const withBody = body !== null && body !== undefined && method !== "GET" && method !== "DELETE"
      const response = await fetch(url(route, query), {
        method,
        headers: { authorization, ...(withBody ? { "content-type": "application/json" } : {}) },
        body: withBody ? JSON.stringify(body) : undefined,
        signal,
      })
      if (response.status === 204) return { status: 204, body: null }
      const text = await response.text()
      const json = (response.headers.get("content-type") ?? "").includes("json")
      let parsed: unknown = text
      if (json) {
        try {
          parsed = JSON.parse(text)
        } catch {}
      }
      return { status: response.status, body: parsed }
    },
    async *stream(route, query, signal) {
      const response = await fetch(url(route, query), {
        headers: { authorization, accept: "text/event-stream" },
        signal,
      })
      if (!response.ok) {
        const text = await response.text()
        let body: unknown = text
        try {
          body = JSON.parse(text)
        } catch {}
        throw new StreamRefused(response.status, body)
      }
      for await (const event of sse(response)) {
        try {
          yield JSON.parse(event.data)
        } catch {
          yield event.data
        }
      }
    },
  }
}

export function relayURL() {
  return `${Brand.api.replace(/^http/, "ws")}/v1/remote/host`
}

export class RemoteHost {
  /** Relay channels by id; each hands its frames to the session that owns it now. */
  private readonly channels = new Map<string, RelayChannel>()
  /** Every live session, attached or detached. */
  private readonly sessions = new Set<RemoteSession>()
  /** Apps on local sessions, without the relay. */
  private readonly locals = new Set<LocalSession>()
  /** Channels whose keys are still being derived; their first frames wait for them. */
  private readonly opening = new Map<string, Promise<void>>()
  private status: Omit<RemoteStatus, "pid" | "updated"> = { state: "connecting", devices: [] }
  private readonly log: (message: string) => void
  private readonly local: Local
  private readonly context: SessionContext
  private link?: RelayLink
  /** Path reports waiting to go, by channel. */
  private readonly reports = new Map<string, Timer>()
  readonly direct: DirectService
  readonly p2p: HostEngine
  private name = "CavCode"

  constructor(private readonly options: HostOptions) {
    this.log = options.log ?? (() => {})
    this.local = localAPI(options.port, options.password)
    this.direct = new DirectService({ log: this.log, ...options.direct })
    this.context = {
      local: this.local,
      checks: { projects: () => this.projects() },
      direct: this.direct,
      clock: this.direct.clock,
      timing: this.direct.timing,
      log: this.log,
      changed: () => this.publish({}),
      report: (channel) => this.report(channel),
      resume: (fresh, offer, proof) => this.resume(fresh, offer, proof),
      closed: (session) => {
        if (!this.sessions.delete(session)) return
        this.log(`remote device disconnected: ${session.device.name}`)
        this.publish({})
      },
    }
    this.p2p = new HostEngine(
      {
        direct: this.direct,
        log: this.log,
        name: () => this.name,
        local: (stream, description) => this.acceptLocal(stream, description),
        changed: () => this.publish({}),
      },
      options.p2p,
    )
  }

  private publish(change: Partial<Omit<RemoteStatus, "pid" | "updated">>) {
    this.status = {
      ...this.status,
      ...change,
      direct: this.direct.isEnabled,
      local: this.p2p.localOn,
      advertised: !!this.p2p.advertised,
      devices: [
        ...[...this.sessions].map((session) => session.device),
        ...[...this.locals].flatMap((session) => (session.device ? [session.device] : [])),
      ],
    }
    RemoteStatusFile.write(this.status)
  }

  /**
   * Turns direct connections on or off while running. Off revokes the offers, stops the listener and moves every
   * session back to the relay with a planned switch (DIRECT.md §3.6).
   */
  setDirect(enabled: boolean) {
    if (!this.direct.setEnabled(enabled)) return
    if (!enabled) for (const session of [...this.sessions]) session.directDisabled()
    this.p2p.directChanged()
    this.publish({})
  }

  /** Turns local sessions on or off while running (DIRECT.md §6): off stops advertising and ends the local sessions. */
  setLocal(enabled: boolean) {
    if (!this.p2p.setLocal(enabled)) return
    if (!enabled) for (const session of [...this.locals]) session.close(closeCodes.shutdown)
    this.publish({})
  }

  /** Stays connected, reconnecting with backoff, until the signal aborts or the account is signed out. */
  async run(signal: AbortSignal) {
    try {
      await this.loop(signal)
    } finally {
      this.closeSessions()
      this.direct.stop()
      // Signed out: the device key and certificate go too (DIRECT.md §5.1).
      if (AccountStore.read()) await this.p2p.stop()
      else await this.p2p.signedOut()
    }
  }

  private async loop(signal: AbortSignal) {
    const key = await hostKey()
    const name = (this.options.name ?? hostName()).slice(0, 60) || "CavCode"
    this.name = name
    this.publish({ state: "connecting", name, fingerprint: await fingerprint(key.publicKey) })
    let delay = 1_000
    while (!signal.aborted) {
      let credentials
      try {
        const account = await AccountSession.fresh()
        credentials = { idToken: account.idToken, sessionId: account.sessionId }
      } catch (error) {
        if (error instanceof SignedOutError) {
          this.closeSessions()
          this.publish({ state: "signed_out", error: error.message })
          return
        }
        this.publish({
          state: "error",
          error: `Cannot refresh the account: ${error instanceof Error ? error.message : error}`,
        })
        await sleep(delay, signal)
        delay = Math.min(delay * 2, 60_000)
        continue
      }
      const started = Date.now()
      const result = await this.connect(key, name, credentials, signal)
      this.link = undefined
      this.p2p.offline()
      for (const timer of this.reports.values()) timer.cancel()
      this.reports.clear()
      // A session on a direct path outlives the relay socket for a while; 4401 and turning remote off end them all.
      if (signal.aborted || result.code === 4401) this.closeSessions()
      else this.relayClosed(result.code)
      if (signal.aborted) break
      if (result.code === 4401) {
        // The CavChat session ended: sign out here too.
        AccountStore.clear()
        this.publish({ state: "signed_out", error: "This CavCode session was signed out from your account" })
        return
      }
      if (!result.registered) {
        // The relay refuses an upgrade with an HTTP status the socket does not expose; ask the API what is wrong.
        const problem = await AccountSession.me().then(
          () => undefined,
          (error) => error,
        )
        if (problem instanceof SignedOutError) {
          this.closeSessions()
          this.publish({ state: "signed_out", hostID: undefined, error: problem.message })
          return
        }
      }
      this.publish({ state: "connecting", hostID: undefined, error: result.reason || `closed (${result.code})` })
      if (Date.now() - started > 60_000) delay = 1_000
      await sleep(result.code === 1001 ? 500 : delay, signal)
      delay = Math.min(delay * 2, 60_000)
    }
    this.closeSessions()
    this.publish({ state: "off", hostID: undefined, error: undefined })
  }

  private connect(
    key: KeyPair,
    name: string,
    credentials: { idToken: string; sessionId: string },
    signal: AbortSignal,
  ): Promise<{ code: number; reason: string; registered: boolean }> {
    return new Promise((resolve) => {
      let registered = false
      const socket = new WebSocket(relayURL(), {
        headers: {
          authorization: `Bearer ${credentials.idToken}`,
          "x-cavchat-session": credentials.sessionId,
          "x-cavchat-client": "cli",
          "x-cavchat-version": Brand.version,
        },
      } as unknown as string[])
      let heard = Date.now()
      const watchdog = setInterval(() => {
        // The relay pings every 25 s; silence means the connection is gone.
        if (Date.now() - heard > 90_000) socket.close(4000, "relay silent")
      }, 5_000)
      const abort = () => socket.close(1000, "remote access turned off")
      signal.addEventListener("abort", abort, { once: true })
      const send = (message: unknown) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
      }
      socket.addEventListener("open", () => {
        send({
          type: "register",
          name,
          app_version: Brand.version.slice(0, 30),
          public_key: toBase64url(key.publicKey),
          protocol,
        })
      })
      socket.addEventListener("message", (event) => {
        heard = Date.now()
        let message: Record<string, any>
        try {
          message = JSON.parse(String(event.data))
        } catch {
          return
        }
        switch (message.type) {
          case "ping":
            return send({ type: "pong" })
          case "registered":
            registered = true
            this.link = { features: new Set(strings(message.features)), irohRelays: strings(message.iroh_relays), send }
            this.p2p.registered(this.link)
            this.log(`remote access connected as ${message.host_id}`)
            return this.publish({ state: "connected", hostID: message.host_id, error: undefined })
          case "open": {
            const channelID = String(message.channel ?? "")
            const opened = this.open(key, message, send).finally(() => this.opening.delete(channelID))
            this.opening.set(channelID, opened)
            return
          }
          case "data":
            return this.data(message)
          case "close":
            return this.drop(String(message.channel ?? ""))
        }
      })
      socket.addEventListener("close", (event) => {
        clearInterval(watchdog)
        signal.removeEventListener("abort", abort)
        resolve({ code: event.code, reason: event.reason, registered })
      })
      socket.addEventListener("error", () => {
        // A refused upgrade (401, 409, 503) closes the socket right after; close carries the outcome.
      })
    })
  }

  private async open(key: KeyPair, message: Record<string, any>, send: (message: unknown) => void) {
    const channelID = String(message.channel ?? "")
    if (!channelID || typeof message.public_key !== "string") return
    try {
      const clientKey = fromBase64url(message.public_key)
      const keys = await deriveKeys(key, clientKey, "host")
      const device: SessionDevice = {
        channel: channelID,
        id: message.device?.id,
        name: String(message.device?.name ?? "Unknown device").slice(0, 60),
        platform: message.device?.platform,
        fingerprint: await fingerprint(clientKey),
        since: Date.now(),
      }
      const relay = new RelayChannel(channelID, new Cipher(keys.send, keys.receive), send, () => {
        // A frame that does not open ends the channel.
        send({ type: "close", channel: channelID })
        this.drop(channelID)
      })
      const session = new RemoteSession(this.context, relay, device)
      this.channels.set(channelID, relay)
      this.sessions.add(session)
      this.log(`remote device connected: ${device.name}`)
      this.publish({})
    } catch {
      send({ type: "close", channel: channelID })
    }
  }

  private data(message: Record<string, any>) {
    const channelID = String(message.channel ?? "")
    const opening = this.opening.get(channelID)
    if (opening) return void opening.then(() => this.data(message))
    if (typeof message.payload === "string") this.channels.get(channelID)?.receive(message.payload)
  }

  /** The relay closed a channel (the app left), or a frame did not open: its session ends, direct path included. */
  private drop(channelID: string) {
    const opening = this.opening.get(channelID)
    if (opening) return void opening.then(() => this.drop(channelID))
    const relay = this.channels.get(channelID)
    if (!relay) return
    relay.close()
    this.channels.delete(channelID)
    for (const session of [...this.sessions]) if (session.channel === channelID) session.close()
  }

  /** The relay socket closed: sessions on a direct path wait detached for a resume, the others end. */
  private relayClosed(code: number) {
    for (const relay of this.channels.values()) relay.close()
    this.channels.clear()
    for (const session of [...this.sessions]) session.relayClosed(code)
    this.publish({})
  }

  private closeSessions() {
    for (const relay of this.channels.values()) relay.close()
    this.channels.clear()
    for (const session of [...this.sessions]) session.close()
    for (const session of [...this.locals]) session.close(closeCodes.shutdown)
  }

  /**
   * A local session the engine admitted after checking both certificates (DIRECT.md §5.4): counted with the relay's
   * clients, at most 8 in all; one more is refused with close code 6. The engine already checked the peer's account
   * and role; they are checked here again against the certificate the engine holds, in case it ever did not.
   */
  private acceptLocal(stream: EngineStream, description: StreamDescription) {
    const peer = description.peer
    if (!peer || peer.role !== "client" || !this.p2p.account || peer.acct !== this.p2p.account)
      return stream.destroy(closeCodes.certificate)
    if (this.sessions.size + this.locals.size >= maxClients) return stream.destroy(closeCodes.limit)
    const session = new LocalSession(
      {
        local: this.local,
        checks: this.context.checks,
        clock: this.direct.clock,
        timing: this.direct.timing,
        log: this.log,
        info: () => ({
          name: this.name,
          app_version: Brand.version.slice(0, 30),
          device_id: this.p2p.deviceID ?? AccountStore.read()?.deviceId,
        }),
        changed: () => this.publish({}),
        closed: (closed) => {
          if (this.locals.delete(closed)) this.publish({})
        },
      },
      stream,
      peer,
    )
    this.locals.add(session)
    session.start()
  }

  /**
   * Tells the relay where a channel's data now travels, when it takes such reports (DIRECT.md §2.2): a moment later,
   * with the path as it is then, and only if the channel is still open.
   */
  private report(channel: string) {
    if (!this.link?.features.has("path-report")) return
    this.reports.get(channel)?.cancel()
    this.reports.set(
      channel,
      this.direct.clock.after(this.direct.timing.report, () => {
        this.reports.delete(channel)
        const session = [...this.sessions].find((candidate) => candidate.channel === channel)
        if (!session || !this.link?.features.has("path-report") || !this.channels.get(channel)?.alive) return
        if (reported.has(session.path)) this.link.send({ type: "path", channel, path: session.path })
      }),
    )
  }

  /**
   * `path.resume` on a fresh channel (DIRECT.md §3.8): a detached session with a live connection for that offer and a
   * proof that checks in constant time takes the channel; the fresh session ends without a trace.
   */
  private resume(fresh: RemoteSession, offer: string, proof: string) {
    const channel = fresh.channel
    let bytes: Uint8Array
    try {
      bytes = fromBase64url(proof)
    } catch {
      return false
    }
    if (!channel) return false
    const session = [...this.sessions].find(
      (candidate) => candidate.state === "detached" && candidate.resumableBy(offer),
    )
    if (!session || !session.resumableBy(offer)!.proves(channel, bytes)) return false
    const { session: _session, path: _path, detached: _detached, ...device } = fresh.device
    // A resume comes from the device that held the connection: both must be known, and the same.
    if (!session.device.id || !device.id || session.device.id !== device.id) return false
    this.sessions.delete(fresh)
    const relay = fresh.surrender()
    return !!relay && session.attach(relay, device)
  }

  private async projects() {
    const response = await this.local.request(
      "GET",
      "/api/project",
      new URLSearchParams(),
      null,
      AbortSignal.timeout(10_000),
    )
    const list = Array.isArray(response.body) ? response.body : []
    return list
      .flatMap((project: { canonical?: unknown; sandboxes?: unknown }) => [
        project.canonical,
        ...(Array.isArray(project.sandboxes) ? project.sandboxes : []),
      ])
      .filter((directory): directory is string => typeof directory === "string" && fs.existsSync(directory))
  }
}
