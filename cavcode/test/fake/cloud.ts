// A stand-in for the CavChat account API (device link, sessions, remote relay) and Firebase Authentication, for tests.
// The relay lists its features (cavchat-cloud docs/DIRECT.md §2.1), takes path reports when it lists `path-report`
// (ignoring one for a channel that is no longer open), like the real one closes a host socket with 4400 on a message
// it does not know, and pings every socket every 25 s (cavchat-cloud docs/CAVCODE.md §4), so a host whose traffic is
// all on a direct path still hears from it. The account API signs device certificates with the contract's test
// authority and lists the ended sessions of an account (DIRECT.md §5.2).
import type { ServerWebSocket } from "bun"
import { discoveryKey, signCertificate, testAuthority, verifyProof } from "./authority"

type Socket = ServerWebSocket<{ kind: "host" | "client"; hostID?: string; channel?: string; session: string }>

export interface FakeHost {
  readonly id: string
  readonly name: string
  readonly public_key: string
  readonly project?: string
  readonly app_version?: string
  /** The device of the account session the host registered with: the same after a re-registration under a new id. */
  readonly device_id: string | null
  readonly device_name: string | null
  readonly platform: string | null
  readonly connected_at: string
  readonly socket: Socket
  readonly registerHeaders: Record<string, string>
}

export interface FakeCloudOptions {
  readonly hostname?: string
  readonly port?: number
  /** The relay's features in `registered` and `opened` (default `["path-report"]`); `[]` acts as an old relay. */
  readonly features?: readonly string[]
  readonly irohRelays?: readonly string[]
  /** How often the relay pings its sockets (default 25 s, like the real one). */
  readonly pingInterval?: number
}

/** A device as POST /v1/sessions names it; the relay names it in `open` for that session's channels. */
export interface FakeDevice {
  readonly id?: string
  readonly name: string
  readonly platform?: string
}

export interface FakeCloud {
  readonly url: string
  readonly calls: string[]
  readonly hosts: Map<string, FakeHost>
  /** Changes what the next `registered` and `opened` list. */
  features: readonly string[]
  /**
   * The device the relay names in the next `open` (default a Pixel 9 with id `dev_phone`), unless the client's session
   * was opened with POST /v1/sessions, which names its own.
   */
  device: FakeDevice
  /** Path reports received, in order. */
  readonly pathReports: { channel: string; path: string }[]
  /** Close codes the relay sent to host sockets, in order. */
  readonly hostCloses: { code: number; reason: string }[]
  /** `data` messages forwarded per channel, each way. */
  readonly relayed: Map<string, { toHost: number; toClient: number }>
  /** Pongs the relay received from hosts. */
  readonly hostPongs: number
  /** Closes every socket with `code`, as the relay does when it restarts (1001). */
  restart(code?: number): void
  /** Signs in an account directly, as if a link had been approved; returns its credentials. */
  session(options?: { uid?: string; deviceId?: string }): { idToken: string; refreshToken: string; sessionId: string }
  /** Ends one session (signed out elsewhere) without closing sockets: it shows in the revocation list. */
  end(sessionId: string): void
  /** Certificates signed, in order. */
  readonly certificates: { session: string; role: string; key: string; certificate: string }[]
  /** Calls to GET /v1/remote/revocations. */
  readonly revocationCalls: number
  /** Makes POST /v1/remote/certificate fail (503 not_configured, 429, …) until cleared. */
  certificateError: { status: number; code: string } | undefined
  /** The lifetime of the next certificates, in seconds (default 7 days). */
  certificateLifetime: number
  approve(): void
  deny(): void
  revoke(): void
  readonly sessions: Map<string, FakeSession>
  stop(): void
}

export interface FakeSession {
  active: boolean
  heartbeats: number
  readonly device?: FakeDevice & { readonly id: string }
  /** The account it belongs to (default `uid-1`). */
  readonly uid?: string
  /** Its device id when no device was named (sessions made by `session()`). */
  readonly deviceId?: string
  issued?: number[]
}

export function startFakeCloud(options: FakeCloudOptions = {}): FakeCloud {
  const calls: string[] = []
  const pathReports: { channel: string; path: string }[] = []
  const hostCloses: { code: number; reason: string }[] = []
  const relayed = new Map<string, { toHost: number; toClient: number }>()
  const counter = (channel: string) => {
    const entry = relayed.get(channel) ?? { toHost: 0, toClient: 0 }
    relayed.set(channel, entry)
    return entry
  }
  let features = options.features ?? ["path-report"]
  let device: FakeDevice = { id: "dev_phone", name: "Pixel 9", platform: "android" }
  let hostPongs = 0
  const extras = () => ({
    ...(features.length ? { features } : {}),
    ...(options.irohRelays?.length ? { iroh_relays: options.irohRelays } : {}),
  })
  const closeHost = (ws: Socket, code: number, reason: string) => {
    hostCloses.push({ code, reason })
    ws.close(code, reason)
  }
  const sessions = new Map<string, FakeSession>()
  let state: "pending" | "approved" | "denied" | "consumed" = "pending"
  let polls = 0
  let tokenSerial = 0
  const certificates: FakeCloud["certificates"] = []
  let revocationCalls = 0
  let certificateError: FakeCloud["certificateError"]
  let certificateLifetime = 7 * 24 * 3600
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const error = (status: number, code: string, message = code) => json({ error: { code, message } }, status)
  const token = () => `id-token-${++tokenSerial}`
  const valid = new Set<string>()
  const hosts = new Map<string, FakeHost>()
  const channels = new Map<string, { host: string; client: Socket }>()
  const sockets = new Set<Socket>()
  let serial = 0

  const handle = (ws: Socket, message: any): void => {
    if (message.type === "ping") return void ws.send(JSON.stringify({ type: "pong" }))
    if (message.type === "pong") {
      if (ws.data.kind === "host") hostPongs++
      return
    }
    if (ws.data.kind === "host") {
      if (message.type === "register") {
        if (message.protocol !== "cavcode-remote/1" || !message.public_key || !message.name)
          return void ws.close(4400, "bad register")
        const id = `rh_${++serial}`
        ws.data.hostID = id
        const owner = sessions.get(ws.data.session)
        hosts.set(id, {
          id,
          name: message.name,
          public_key: message.public_key,
          project: message.project,
          app_version: message.app_version,
          device_id: owner?.device?.id ?? owner?.deviceId ?? null,
          device_name: owner?.device?.name ?? null,
          platform: owner?.device?.platform ?? null,
          connected_at: new Date().toISOString(),
          socket: ws,
          registerHeaders: {},
        })
        return void ws.send(JSON.stringify({ type: "registered", host_id: id, ...extras() }))
      }
      if (message.type === "path") {
        // Only a relay that lists path-report knows the message; it counts it and never forwards it.
        if (!features.includes("path-report")) return closeHost(ws, 4400, "unknown message")
        const wellFormed = typeof message.channel === "string" && /^ch_[0-9a-f]{32}$/.test(message.channel)
        if (!wellFormed || !["relay", "lan", "iroh"].includes(message.path))
          return closeHost(ws, 4400, "bad path report")
        // A report for a channel that is not open (the client may have just left) is ignored.
        if (channels.get(message.channel)?.host !== ws.data.hostID) return
        pathReports.push({ channel: message.channel, path: message.path })
        return
      }
      if (message.type !== "data" && message.type !== "close") return closeHost(ws, 4400, "unknown message")
      const channel = channels.get(message.channel)
      if (!channel || channel.host !== ws.data.hostID) return
      if (message.type === "data") {
        counter(message.channel).toClient++
        channel.client.send(JSON.stringify({ type: "data", channel: message.channel, payload: message.payload }))
      }
      if (message.type === "close") {
        channels.delete(message.channel)
        channel.client.close(4410, "host closed the channel")
      }
      return
    }
    if (message.type === "hello") {
      const host = hosts.get(ws.data.hostID!)
      if (!host) return void ws.close(4404, "host left")
      // Like the relay's: `ch_` and 32 lowercase hex digits (the serial keeps them distinct and readable in logs).
      const channel = `ch_${(++serial).toString(16).padStart(32, "0")}`
      ws.data.channel = channel
      channels.set(channel, { host: host.id, client: ws })
      host.socket.send(
        JSON.stringify({
          type: "open",
          channel,
          public_key: message.public_key,
          device: sessions.get(ws.data.session)?.device ?? device,
        }),
      )
      return void ws.send(JSON.stringify({ type: "opened", channel, ...extras() }))
    }
    if (message.type === "data" && ws.data.channel) {
      const channel = channels.get(ws.data.channel)
      counter(ws.data.channel).toHost++
      hosts
        .get(channel?.host ?? "")
        ?.socket.send(JSON.stringify({ type: "data", channel: ws.data.channel, payload: message.payload }))
    }
  }
  const closed = (ws: Socket) => {
    sockets.delete(ws)
    if (ws.data.kind === "host" && ws.data.hostID) {
      hosts.delete(ws.data.hostID)
      for (const [id, channel] of channels)
        if (channel.host === ws.data.hostID) {
          channels.delete(id)
          channel.client.close(4404, "host left")
        }
    }
    if (ws.data.kind === "client" && ws.data.channel) {
      const channel = channels.get(ws.data.channel)
      channels.delete(ws.data.channel)
      hosts.get(channel?.host ?? "")?.socket.send(JSON.stringify({ type: "close", channel: ws.data.channel }))
    }
  }

  const server = Bun.serve<Socket["data"]>({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    websocket: {
      open(ws) {
        sockets.add(ws)
      },
      message(ws, raw) {
        handle(ws, JSON.parse(String(raw)))
      },
      close(ws) {
        closed(ws)
      },
    },
    async fetch(request, server) {
      const url = new URL(request.url)
      calls.push(`${request.method} ${url.pathname}`)
      const body = request.method === "POST" ? await request.text() : ""
      // Firebase
      if (url.pathname === "/v1/accounts:signInWithCustomToken") {
        if (JSON.parse(body).token !== "custom-token-1") return error(400, "INVALID_CUSTOM_TOKEN")
        const id = token()
        valid.add(id)
        return json({ idToken: id, refreshToken: "refresh-1", expiresIn: "3600", localId: "uid-1" })
      }
      if (url.pathname === "/v1/accounts:lookup")
        return json({ users: [{ localId: "uid-1", email: "ana@example.com", displayName: "Ana" }] })
      if (url.pathname === "/v1/token") {
        const form = new URLSearchParams(body)
        if (form.get("refresh_token") !== "refresh-1") return error(400, "INVALID_REFRESH_TOKEN")
        const id = token()
        valid.add(id)
        return json({ id_token: id, refresh_token: "refresh-1", expires_in: "3600", user_id: "uid-1" })
      }
      // Account API
      if (url.pathname === "/v1/config")
        return json({ firebase: { api_key: "test-key", project_id: "test" }, web_url: "http://web.test" })
      if (url.pathname === "/v1/link/start") {
        const input = JSON.parse(body)
        if (input.product !== "cavcode" || input.client !== "cli") return error(400, "invalid_request")
        return json(
          {
            link_id: "lnk_1",
            poll_secret: "secret",
            user_code: "WDJB-MJHT",
            verification_url: "http://web.test/link",
            verification_url_complete: "http://web.test/link?code=WDJB-MJHT",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
            interval: 1,
          },
          201,
        )
      }
      if (url.pathname === "/v1/link/poll") {
        polls++
        if (state === "approved") {
          state = "consumed"
          sessions.set("ses_1", { active: true, heartbeats: 0, deviceId: "dev_1" })
          return json({
            status: "approved",
            custom_token: "custom-token-1",
            session: { id: "ses_1" },
            device: { id: "dev_1" },
          })
        }
        return json({ status: state === "consumed" ? "consumed" : state })
      }
      const auth = request.headers.get("authorization")?.replace(/^Bearer /, "")
      if (!auth || !valid.has(auth)) return error(401, "unauthenticated")
      // The apps open their own session right after signing in (cavchat-cloud docs/API.md, POST /v1/sessions).
      if (url.pathname === "/v1/sessions" && request.method === "POST") {
        let input: { client?: unknown; product?: unknown; device?: Record<string, unknown> }
        try {
          input = JSON.parse(body)
        } catch {
          return error(400, "invalid_request")
        }
        if (typeof input.client !== "string" || !input.device || typeof input.device !== "object")
          return error(400, "invalid_request")
        const sessionId = `ses_${++serial}`
        const deviceId = `dev_${serial}`
        const named = {
          id: deviceId,
          name: String(input.device.name ?? "Unknown device").slice(0, 60),
          platform: typeof input.device.platform === "string" ? input.device.platform : undefined,
        }
        sessions.set(sessionId, { active: true, heartbeats: 0, device: named })
        const now = new Date().toISOString()
        return json(
          {
            session: {
              id: sessionId,
              device_id: deviceId,
              device_name: named.name,
              platform: named.platform ?? null,
              client: input.client,
              product: input.product ?? "cavchat",
              app_version: input.device.app_version ?? null,
              created_at: now,
              last_seen_at: now,
              ended_at: null,
              end_reason: null,
              active: true,
              current: true,
            },
            device: { ...input.device, id: deviceId },
          },
          201,
        )
      }
      const session = sessions.get(request.headers.get("x-cavchat-session") ?? "")
      if (!session?.active) return error(401, "session_revoked")
      const sessionID = request.headers.get("x-cavchat-session")!
      if (url.pathname === "/v1/remote/host") {
        calls.push(
          `host headers ${request.headers.get("x-cavchat-client")} ${request.headers.get("x-cavchat-version")}`,
        )
        return server.upgrade(request, { data: { kind: "host", session: sessionID } })
          ? (undefined as unknown as Response)
          : error(426, "upgrade_required")
      }
      const connect = url.pathname.match(/^\/v1\/remote\/hosts\/([^/]+)\/connect$/)
      if (connect) {
        if (!hosts.has(connect[1]!)) return error(404, "not_found")
        return server.upgrade(request, { data: { kind: "client", hostID: connect[1], session: sessionID } })
          ? (undefined as unknown as Response)
          : error(426, "upgrade_required")
      }
      if (url.pathname === "/v1/remote/hosts")
        return json({
          hosts: [...hosts.values()].map((host) => ({
            id: host.id,
            name: host.name,
            project: host.project ?? null,
            device_id: host.device_id,
            device_name: host.device_name,
            platform: host.platform,
            app_version: host.app_version ?? null,
            connected_at: host.connected_at,
            public_key: host.public_key,
          })),
        })
      if (url.pathname === "/v1/remote/certificate" && request.method === "POST") {
        let input: Record<string, unknown>
        try {
          input = JSON.parse(body)
        } catch {
          return error(400, "invalid_request")
        }
        if (!verifyProof(sessionID, input)) return error(400, "invalid_request", "the proof does not verify")
        if (input.role !== "host" && input.role !== "client") return error(403, "forbidden")
        if (certificateError) return error(certificateError.status, certificateError.code)
        const now = Date.now()
        session.issued = (session.issued ?? []).filter((at) => now - at < 3_600_000)
        if (session.issued.length >= 10) return error(429, "rate_limited")
        session.issued.push(now)
        const uid = session.uid ?? "uid-1"
        const iat = Math.floor(now / 1000)
        const signed = signCertificate({
          uid,
          dev: session.device?.id ?? session.deviceId ?? `dev_${sessionID}`,
          sid: sessionID,
          role: input.role,
          key: String(input.public_key),
          iat,
          exp: iat + certificateLifetime,
        })
        certificates.push({
          session: sessionID,
          role: input.role,
          key: String(input.public_key),
          certificate: signed.certificate,
        })
        return json({
          certificate: signed.certificate,
          expires_at: new Date(signed.exp * 1000).toISOString(),
          discovery_key: discoveryKey(uid),
          authorities: [testAuthority],
        })
      }
      if (url.pathname === "/v1/remote/revocations") {
        revocationCalls++
        const uid = session.uid ?? "uid-1"
        const revoked = [...sessions]
          .filter(([, entry]) => !entry.active && (entry.uid ?? "uid-1") === uid)
          .map(([id]) => id)
        return json({ revoked })
      }
      if (url.pathname === "/v1/me") return json({ uid: "uid-1", email: "ana@example.com", name: "Ana" })
      if (url.pathname === "/v1/sessions/current/heartbeat") {
        session.heartbeats++
        return json({ session: { id: "ses_1" } })
      }
      if (url.pathname === "/v1/sessions/current" && request.method === "DELETE") {
        session.active = false
        return new Response(null, { status: 204 })
      }
      return error(404, "not_found")
    },
  })
  const pinger = setInterval(() => {
    for (const socket of sockets) socket.send(JSON.stringify({ type: "ping" }))
  }, options.pingInterval ?? 25_000)
  pinger.unref?.()
  return {
    url: `http://${server.hostname?.includes(":") ? `[${server.hostname}]` : server.hostname}:${server.port}`,
    calls,
    hosts,
    get features() {
      return features
    },
    set features(next) {
      features = next
    },
    get device() {
      return device
    },
    set device(next) {
      device = next
    },
    pathReports,
    hostCloses,
    relayed,
    get hostPongs() {
      return hostPongs
    },
    restart: (code = 1001) => {
      for (const socket of sockets) socket.close(code, "relay restarting")
    },
    session(options = {}) {
      const idToken = token()
      valid.add(idToken)
      const sessionId = `ses_${++serial}`
      sessions.set(sessionId, { active: true, heartbeats: 0, uid: options.uid, deviceId: options.deviceId })
      return { idToken, refreshToken: "refresh-1", sessionId }
    },
    end(sessionId) {
      const entry = sessions.get(sessionId)
      if (entry) entry.active = false
    },
    certificates,
    get revocationCalls() {
      return revocationCalls
    },
    get certificateError() {
      return certificateError
    },
    set certificateError(next) {
      certificateError = next
    },
    get certificateLifetime() {
      return certificateLifetime
    },
    set certificateLifetime(next) {
      certificateLifetime = next
    },
    sessions,
    approve: () => {
      state = "approved"
    },
    deny: () => {
      state = "denied"
    },
    revoke: () => {
      for (const session of sessions.values()) session.active = false
      for (const socket of sockets) socket.close(4401, "session ended")
    },
    stop: () => {
      clearInterval(pinger)
      server.stop(true)
    },
  }
}
