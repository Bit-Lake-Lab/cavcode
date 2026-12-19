// The remote host: the background service's socket to the relay (cavchat-cloud docs/API.md, "CavCode remote
// sessions"), one encrypted channel per connected app, each tunnelling the service's own API (remote-api.md).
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
import { type RemoteDevice, RemoteStatusFile, type RemoteStatus } from "./status"
import { type Local, StreamRefused, Tunnel } from "./tunnel"

export interface HostOptions {
  /** The background service's loopback port and password. */
  readonly port: number
  readonly password: string
  readonly name?: string
  readonly log?: (message: string) => void
}

interface Channel {
  readonly id: string
  readonly cipher: Cipher
  readonly tunnel: Tunnel
  readonly device: RemoteDevice
  queue: Promise<void>
  inbound: Promise<void>
}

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
  private readonly channels = new Map<string, Channel>()
  /** Channels whose keys are still being derived; their first frames wait for them. */
  private readonly opening = new Map<string, Promise<void>>()
  private status: Omit<RemoteStatus, "pid" | "updated"> = { state: "connecting", devices: [] }
  private readonly log: (message: string) => void
  private readonly local: Local

  constructor(private readonly options: HostOptions) {
    this.log = options.log ?? (() => {})
    this.local = localAPI(options.port, options.password)
  }

  private publish(change: Partial<Omit<RemoteStatus, "pid" | "updated">>) {
    this.status = { ...this.status, ...change, devices: [...this.channels.values()].map((channel) => channel.device) }
    RemoteStatusFile.write(this.status)
  }

  /** Stays connected, reconnecting with backoff, until the signal aborts or the account is signed out. */
  async run(signal: AbortSignal) {
    const key = await hostKey()
    const name = (this.options.name ?? hostName()).slice(0, 60) || "CavCode"
    this.publish({ state: "connecting", name, fingerprint: await fingerprint(key.publicKey) })
    let delay = 1_000
    while (!signal.aborted) {
      let credentials
      try {
        const account = await AccountSession.fresh()
        credentials = { idToken: account.idToken, sessionId: account.sessionId }
      } catch (error) {
        if (error instanceof SignedOutError) {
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
      this.closeChannels()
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
          this.publish({ state: "signed_out", hostID: undefined, error: problem.message })
          return
        }
      }
      this.publish({ state: "connecting", hostID: undefined, error: result.reason || `closed (${result.code})` })
      if (Date.now() - started > 60_000) delay = 1_000
      await sleep(result.code === 1001 ? 500 : delay, signal)
      delay = Math.min(delay * 2, 60_000)
    }
    this.closeChannels()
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
            this.log(`remote access connected as ${message.host_id}`)
            return this.publish({ state: "connected", hostID: message.host_id, error: undefined })
          case "open": {
            const channelID = String(message.channel ?? "")
            const opened = this.open(key, message, send).finally(() => this.opening.delete(channelID))
            this.opening.set(channelID, opened)
            return
          }
          case "data":
            return this.data(message, send)
          case "close":
            return this.drop(message.channel)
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
      const cipher = new Cipher(keys.send, keys.receive)
      const device: RemoteDevice = {
        channel: channelID,
        id: message.device?.id,
        name: String(message.device?.name ?? "Unknown device").slice(0, 60),
        platform: message.device?.platform,
        fingerprint: await fingerprint(clientKey),
        since: Date.now(),
      }
      const channel: Channel = {
        id: channelID,
        cipher,
        device,
        queue: Promise.resolve(),
        inbound: Promise.resolve(),
        tunnel: new Tunnel(this.local, { projects: () => this.projects() }, (frames) => {
          // One queue entry for all the frames of a message, so the fragments of one never interleave with another's.
          const next = channel.queue.then(async () => {
            for (const text of frames) {
              if (!this.channels.has(channelID)) return
              send({ type: "data", channel: channelID, payload: await cipher.seal(text) })
            }
          })
          channel.queue = next.catch(() => {})
          return next
        }),
      }
      this.channels.set(channelID, channel)
      this.log(`remote device connected: ${device.name}`)
      this.publish({})
    } catch {
      send({ type: "close", channel: channelID })
    }
  }

  private data(message: Record<string, any>, send: (message: unknown) => void) {
    const opening = this.opening.get(String(message.channel ?? ""))
    if (opening) return void opening.then(() => this.data(message, send))
    const channel = this.channels.get(String(message.channel ?? ""))
    if (!channel || typeof message.payload !== "string") return
    const payload = message.payload
    // Frames open strictly in order: each one waits for the previous.
    channel.inbound = channel.inbound.then(async () => {
      if (!this.channels.has(channel.id)) return
      let text: string
      try {
        text = await channel.cipher.open(payload)
      } catch {
        send({ type: "close", channel: channel.id })
        this.drop(channel.id)
        return
      }
      channel.tunnel.receive(text)
    })
  }

  private drop(channelID: string) {
    const opening = this.opening.get(channelID)
    if (opening) return void opening.then(() => this.drop(channelID))
    const channel = this.channels.get(channelID)
    if (!channel) return
    channel.tunnel.close()
    this.channels.delete(channelID)
    this.log(`remote device disconnected: ${channel.device.name}`)
    this.publish({})
  }

  private closeChannels() {
    for (const channel of this.channels.values()) channel.tunnel.close()
    this.channels.clear()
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
