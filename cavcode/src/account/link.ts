// Signing in through the browser: the device link of the account API (API.md, "Signing in an app through the
// browser"). The browser approves this computer; CavCode receives a custom token and exchanges it with Firebase.
import { ApiError, config, request } from "./api"
import { device } from "./device"
import * as Firebase from "./firebase"
import { type Account, AccountStore } from "./store"

export interface Link {
  readonly link_id: string
  readonly poll_secret: string
  readonly user_code: string
  readonly verification_url: string
  readonly verification_url_complete: string
  readonly expires_at: string
  readonly interval: number
}

interface Approved {
  readonly status: "approved"
  readonly custom_token: string
  readonly session: { readonly id: string }
  readonly device?: { readonly id: string }
}

type Poll = { readonly status: "pending" | "denied" | "expired" | "consumed" } | Approved

export function start() {
  return request<Link>("/v1/link/start", { body: { client: "cli", product: "cavcode", device: device() } })
}

export class LinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "LinkError"
  }
}

/** Polls until the browser approves or denies the link, then stores the account. */
export async function wait(link: Link, options: { readonly signal?: AbortSignal } = {}): Promise<Account> {
  let interval = Math.max(1, link.interval || 3)
  const deadline = Date.parse(link.expires_at) || Date.now() + 10 * 60_000
  while (Date.now() < deadline + 5_000) {
    await sleep(interval * 1000, options.signal)
    let poll: Poll
    try {
      poll = await request<Poll>("/v1/link/poll", { body: { link_id: link.link_id, poll_secret: link.poll_secret } })
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        interval = Math.max(interval + 2, error.retryAfter ?? 0)
        continue
      }
      if (error instanceof ApiError && error.status === 404)
        throw new LinkError("The sign-in link is no longer valid. Try again.")
      // A network hiccup: keep polling until the link expires.
      if (!(error instanceof ApiError)) continue
      throw error
    }
    if (poll.status === "pending") continue
    if (poll.status === "denied") throw new LinkError("The sign-in was denied in the browser.")
    if (poll.status === "expired") throw new LinkError("The sign-in code expired. Try again.")
    if (poll.status === "consumed") throw new LinkError("The sign-in code was already used. Try again.")
    return complete(poll as Approved)
  }
  throw new LinkError("The sign-in code expired. Try again.")
}

async function complete(approved: Approved): Promise<Account> {
  const apiKey = (await config()).firebase.api_key
  const tokens = await Firebase.signInWithCustomToken(apiKey, approved.custom_token)
  const profile = await Firebase.lookup(apiKey, tokens.idToken).catch(() => undefined)
  const account: Account = {
    uid: tokens.uid ?? profile?.localId ?? "",
    email: profile?.email,
    name: profile?.displayName,
    idToken: tokens.idToken,
    idTokenExpiresAt: tokens.expiresAt,
    refreshToken: tokens.refreshToken,
    sessionId: approved.session.id,
    deviceId: approved.device?.id,
    apiKey,
    signedInAt: Date.now(),
  }
  AccountStore.write(account)
  return account
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new LinkError("Sign-in cancelled."))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        reject(new LinkError("Sign-in cancelled."))
      },
      { once: true },
    )
  })
}

export * as AccountLink from "./link"
