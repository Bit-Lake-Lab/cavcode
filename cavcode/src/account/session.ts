// A valid ID token for the signed-in account, refreshed when it is about to expire, and the sign-out that follows an
// online revocation (FORK.md §7). Offline, nothing here blocks local work.
import { ApiError, type Credentials, request, SignedOutError } from "./api"
import * as Firebase from "./firebase"
import { type Account, AccountStore } from "./store"

const margin = 5 * 60_000
let refreshing: Promise<Account> | undefined

export async function fresh(force = false): Promise<Account> {
  const account = AccountStore.read()
  if (!account) throw new SignedOutError("Not signed in. Sign in with: cavcode login")
  if (!force && account.idTokenExpiresAt - Date.now() > margin) return account
  refreshing ??= (async () => {
    try {
      const tokens = await Firebase.refresh(account.apiKey, account.refreshToken)
      // Another process may have written a newer file meanwhile; keep its other fields.
      const latest = AccountStore.read() ?? account
      const next: Account = {
        ...latest,
        idToken: tokens.idToken,
        refreshToken: tokens.refreshToken,
        idTokenExpiresAt: tokens.expiresAt,
      }
      AccountStore.write(next)
      return next
    } catch (error) {
      if (Firebase.revoked(error)) {
        AccountStore.clear()
        throw new SignedOutError()
      }
      throw error
    }
  })().finally(() => {
    refreshing = undefined
  })
  return refreshing
}

export function credentials(account: Account): Credentials {
  return { idToken: account.idToken, sessionId: account.sessionId }
}

/** Calls the API as the signed-in account: refreshes once on an expired token, signs out on a revoked session. */
export async function authorized<T>(route: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let account = await fresh()
  for (let attempt = 0; ; attempt++) {
    try {
      return await request<T>(route, { ...options, credentials: credentials(account) })
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error
      if (error.code === "session_revoked" || error.code === "token_revoked") {
        AccountStore.clear()
        throw new SignedOutError(
          error.code === "session_revoked"
            ? "This CavCode session was signed out from your account. Sign in again with: cavcode login"
            : undefined,
        )
      }
      if (attempt > 0) throw error
      account = await fresh(true)
    }
  }
}

export interface Me {
  readonly uid: string
  readonly email?: string
  readonly name?: string
  readonly devices?: number
  readonly active_sessions?: number
}

export const me = () => authorized<Me>("/v1/me")

export const heartbeat = (version: string) =>
  authorized<unknown>("/v1/sessions/current/heartbeat", { method: "POST", body: { app_version: version } })

/** Ends this installation's session on the account, then forgets it locally, even when the API cannot be reached. */
export async function signOut() {
  const account = AccountStore.read()
  if (!account) return false
  try {
    await authorized("/v1/sessions/current", { method: "DELETE" })
  } catch {}
  AccountStore.clear()
  return true
}

export * as AccountSession from "./session"
