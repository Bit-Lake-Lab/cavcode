// Who reports: the signed-in CavCode account, proven by a fresh Firebase ID token, or an anonymous person with a name
// and an email address. Someone who cannot sign in can still report.
import { SignedOutError } from "../account/api"
import { AccountSession } from "../account/session"
import { type Account, AccountStore } from "../account/store"
import { locale } from "./details"
import type { Identity } from "./types"

/** The account calls `account()` makes; the tests give their own. */
export interface AccountAccess {
  read(): Account | undefined
  fresh(): Promise<Account>
}

const store: AccountAccess = { read: () => AccountStore.read(), fresh: () => AccountSession.fresh() }

/** The stored account as it is, without refreshing its token: for `--dry-run`, which contacts nothing. */
export const stored: AccountAccess = {
  read: () => AccountStore.read(),
  fresh: async () => {
    const account = AccountStore.read()
    if (!account) throw new SignedOutError()
    return account
  },
}

/**
 * The language the reply comes in: the desk answers in Spanish or English, so `es` for Spanish speakers and `en` for
 * everyone else.
 */
export function language(tag = locale()): "es" | "en" {
  return tag.toLowerCase().startsWith("es") ? "es" : "en"
}

/** A new ID token for the signed-in account, when the desk refused the one it was sent; undefined when there is none. */
export async function refreshed(): Promise<string | undefined> {
  try {
    return (await AccountSession.fresh(true)).idToken
  } catch {
    return undefined
  }
}

/**
 * The signed-in account as the reporter, with a fresh ID token. Its name and email always go along: an ID token may
 * carry no email, and the desk needs one to reply. Undefined when no account is signed in, when the session turns out
 * to be ended, or when the account has no email address (the person is then asked for one, as when signed out).
 * Offline, the token is left out and the account's name and email still name the reporter.
 */
export async function account(access: AccountAccess = store): Promise<Identity | undefined> {
  let current = access.read()
  if (!current?.email) return undefined
  let token: string | undefined
  try {
    current = await access.fresh()
    token = current.idToken
  } catch (error) {
    if (error instanceof SignedOutError) return undefined
  }
  const email = current.email!
  const name = current.name?.trim() || email.split("@")[0]!
  return { kind: "account", ...(token ? { token } : {}), reporter: { name, email, locale: language() } }
}

export function anonymous(input: { readonly name: string; readonly email: string }): Identity {
  return { kind: "anonymous", reporter: { name: input.name, email: input.email, locale: language() } }
}

export * as SupportIdentity from "./identity"
