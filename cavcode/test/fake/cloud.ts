// A stand-in for the CavChat account API (device link, sessions, remote relay) and Firebase Authentication, for tests.
import type { ServerWebSocket } from "bun"

type Socket = ServerWebSocket<{ kind: "host" | "client"; hostID?: string; channel?: string; session: string }>

export interface FakeHost {
  readonly id: string
  readonly name: string
  readonly public_key: string
  readonly project?: string
  readonly app_version?: string
  readonly socket: Socket
  readonly registerHeaders: Record<string, string>
}

export interface FakeCloud {
  readonly url: string
  readonly calls: string[]
  readonly hosts: Map<string, FakeHost>
  /** Signs in an account directly, as if a link had been approved; returns its credentials. */
  session(): { idToken: string; refreshToken: string; sessionId: string }
  approve(): void
  deny(): void
  revoke(): void
  readonly sessions: Map<string, { active: boolean; heartbeats: number }>
  stop(): void
}

export function startFakeCloud(): FakeCloud {
  const calls: string[] = []
  const sessions = new Map<string, { active: boolean; heartbeats: number }>()
  let state: "pending" | "approved" | "denied" | "consumed" = "pending"
  let polls = 0
  let tokenSerial = 0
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
    if (message.type === "pong") return
    if (ws.data.kind === "host") {
      if (message.type === "register") {
        if (message.protocol !== "cavcode-remote/1" || !message.public_key || !message.name)
          return void ws.close(4400, "bad register")
        const id = `rh_${++serial}`
        ws.data.hostID = id
        hosts.set(id, {
          id,
          name: message.name,
          public_key: message.public_key,
          project: message.project,
          app_version: message.app_version,
          socket: ws,
          registerHeaders: {},
        })
        return void ws.send(JSON.stringify({ type: "registered", host_id: id }))
      }
      const channel = channels.get(message.channel)
      if (!channel || channel.host !== ws.data.hostID) return
      if (message.type === "data")
        channel.client.send(JSON.stringify({ type: "data", channel: message.channel, payload: message.payload }))
      if (message.type === "close") {
        channels.delete(message.channel)
        channel.client.close(4410, "host closed the channel")
      }
      return
    }
    if (message.type === "hello") {
      const host = hosts.get(ws.data.hostID!)
      if (!host) return void ws.close(4404, "host left")
      const channel = `ch_${++serial}`
      ws.data.channel = channel
      channels.set(channel, { host: host.id, client: ws })
      host.socket.send(
        JSON.stringify({
          type: "open",
          channel,
          public_key: message.public_key,
          device: { id: "dev_phone", name: "Pixel 9", platform: "android" },
        }),
      )
      return void ws.send(JSON.stringify({ type: "opened", channel }))
    }
    if (message.type === "data" && ws.data.channel) {
      const channel = channels.get(ws.data.channel)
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
    hostname: "127.0.0.1",
    port: 0,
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
          sessions.set("ses_1", { active: true, heartbeats: 0 })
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
            app_version: host.app_version ?? null,
            public_key: host.public_key,
          })),
        })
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
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    hosts,
    session() {
      const idToken = token()
      valid.add(idToken)
      const sessionId = `ses_${++serial}`
      sessions.set(sessionId, { active: true, heartbeats: 0 })
      return { idToken, refreshToken: "refresh-1", sessionId }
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
    stop: () => server.stop(true),
  }
}
