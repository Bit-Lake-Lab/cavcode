// A throwaway CavChat user for live checks: made with a Firebase custom token signed by the project's service account,
// deleted with DELETE /v1/me (which removes the Firebase user and everything the account API keeps for it).
// Env: SA_B64 (service account JSON, base64), FIREBASE_API_KEY (web API key), CAVCODE_API_URL (optional).
import crypto from "crypto"

export const API = (process.env.CAVCODE_API_URL ?? "https://cavchat-api.bitlakelab.com").replace(/\/+$/, "")

export function throwaway(uid = `e2e-cavcode-${Date.now()}`) {
  const apiKey = process.env.FIREBASE_API_KEY
  const sa = JSON.parse(Buffer.from(process.env.SA_B64 ?? "", "base64").toString() || "{}")
  if (!apiKey || !sa.private_key) throw new Error("Set SA_B64 and FIREBASE_API_KEY")

  function customToken() {
    const b64u = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${b64u({ alg: "RS256", typ: "JWT" })}.${b64u({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
      iat: now,
      exp: now + 3600,
      uid,
    })}`
    return `${unsigned}.${crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url")}`
  }

  /** A fresh Firebase ID token for the user (creating the user the first time). */
  async function signIn(): Promise<string> {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: customToken(), returnSecureToken: true }),
      },
    )
    const json = (await response.json()) as { idToken?: string; error?: { message?: string } }
    if (!json.idToken) throw new Error(`signInWithCustomToken failed: ${json.error?.message}`)
    return json.idToken
  }

  /** Signs in as a browser would and approves a device-link code. */
  async function approve(code: string) {
    const web = await signIn()
    const session = await api("POST", "/v1/sessions", {
      id: web,
      client: "web",
      body: {
        client: "web",
        device: { installation_id: `web-${uid}`.slice(0, 64), platform: "web", name: "E2E browser" },
      },
    })
    return api("POST", `/v1/link/${code}/approve`, { id: web, session: session.json?.session?.id, client: "web" })
  }

  async function remove() {
    return api("DELETE", "/v1/me", { id: await signIn() })
  }

  return { uid, signIn, approve, remove, customToken }
}

export async function api(
  method: string,
  route: string,
  options: { id?: string; session?: string; body?: unknown; client?: string } = {},
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-cavchat-client": options.client ?? "android",
    "x-cavchat-version": "e2e",
  }
  if (options.id) headers.authorization = `Bearer ${options.id}`
  if (options.session) headers["x-cavchat-session"] = options.session
  const response = await fetch(API + route, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await response.text()
  let json: any = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: response.status, json }
}
