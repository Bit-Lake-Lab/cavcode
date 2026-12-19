// A stand-in for the CavChat account API (device link, sessions) and Firebase Authentication, for tests.
export interface FakeCloud {
  readonly url: string
  readonly calls: string[]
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

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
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
    sessions,
    approve: () => {
      state = "approved"
    },
    deny: () => {
      state = "denied"
    },
    revoke: () => {
      for (const session of sessions.values()) session.active = false
    },
    stop: () => server.stop(true),
  }
}
