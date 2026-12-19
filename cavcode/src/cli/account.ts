// `cavcode login`, `logout`, `whoami` (FORK.md §7).
import { openUrl } from "@opencode/util/open"
import { SignedOutError } from "../account/api"
import { AccountLink } from "../account/link"
import { AccountSession } from "../account/session"
import { AccountStore } from "../account/store"
import { line, style } from "./output"

export function who(account = AccountStore.read()) {
  if (!account) return undefined
  return account.email ?? account.name ?? account.uid
}

export async function login(input: { readonly browser: boolean }) {
  const current = AccountStore.read()
  if (current) {
    line(`Already signed in as ${who(current)}. To use another account, run: cavcode logout`)
    return
  }
  const link = await AccountLink.start()
  line(`To sign in, open this page and confirm the code ${style.bold(link.user_code)}:`)
  line(`  ${style.cyan(link.verification_url_complete)}`)
  const display =
    process.platform === "darwin" ||
    process.platform === "win32" ||
    !!process.env.DISPLAY ||
    !!process.env.WAYLAND_DISPLAY
  if (input.browser && display) await openUrl(link.verification_url_complete).catch(() => undefined)
  line(style.dim("Waiting for the approval in the browser…"))
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once("SIGINT", cancel)
  try {
    const account = await AccountLink.wait(link, { signal: controller.signal })
    line(`${style.green("Signed in")} as ${who(account)}.`)
  } finally {
    process.off("SIGINT", cancel)
  }
}

export async function logout() {
  const account = AccountStore.read()
  if (!account) {
    line("Not signed in.")
    return
  }
  await AccountSession.signOut()
  line(`Signed out ${who(account)}.`)
}

export async function whoami() {
  const account = AccountStore.read()
  if (!account) throw new SignedOutError("Not signed in. Sign in with: cavcode login")
  try {
    const me = await AccountSession.me()
    line(me.email ?? me.name ?? me.uid)
    if (me.name && me.email) line(style.dim(me.name))
  } catch (error) {
    if (error instanceof SignedOutError) throw error
    line(`${who(account)} ${style.dim("(offline: the account could not be checked)")}`)
  }
}

/** `cavcode run` needs an account, as the interface does on its first start. */
export function requireAccount() {
  if (!AccountStore.read()) throw new SignedOutError("Sign in first with: cavcode login")
}
