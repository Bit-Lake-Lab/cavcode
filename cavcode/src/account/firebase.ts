// Firebase Authentication REST calls: the custom token from the device link becomes an ID token and a refresh token.
import { Brand } from "../brand"

export class FirebaseError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(`Firebase: ${code}`)
    this.name = "FirebaseError"
  }
}

async function post<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, method: "POST", signal: AbortSignal.timeout(30_000) })
  const text = await response.text()
  if (!response.ok) {
    let code = `http_${response.status}`
    try {
      code = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? code
    } catch {}
    throw new FirebaseError(code, response.status)
  }
  return JSON.parse(text) as T
}

export interface Tokens {
  readonly idToken: string
  readonly refreshToken: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
  readonly uid?: string
}

export async function signInWithCustomToken(apiKey: string, token: string): Promise<Tokens> {
  const body = await post<{ idToken: string; refreshToken: string; expiresIn: string; localId?: string }>(
    `${Brand.identityToolkit}/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(apiKey)}`,
    { headers: { "content-type": "application/json" }, body: JSON.stringify({ token, returnSecureToken: true }) },
  )
  return {
    idToken: body.idToken,
    refreshToken: body.refreshToken,
    expiresAt: Date.now() + Number(body.expiresIn) * 1000,
    uid: body.localId,
  }
}

export async function refresh(apiKey: string, refreshToken: string): Promise<Tokens> {
  const body = await post<{ id_token: string; refresh_token: string; expires_in: string; user_id?: string }>(
    `${Brand.secureToken}/v1/token?key=${encodeURIComponent(apiKey)}`,
    {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }).toString(),
    },
  )
  return {
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + Number(body.expires_in) * 1000,
    uid: body.user_id,
  }
}

export async function lookup(apiKey: string, idToken: string) {
  const body = await post<{ users?: { localId?: string; email?: string; displayName?: string }[] }>(
    `${Brand.identityToolkit}/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    { headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken }) },
  )
  return body.users?.[0]
}

/** Refresh failures that mean the account must sign in again, as opposed to a network problem. */
export function revoked(error: unknown) {
  return (
    error instanceof FirebaseError &&
    /TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN|MISSING_REFRESH_TOKEN|PROJECT_NUMBER_MISMATCH/.test(
      error.code,
    )
  )
}
