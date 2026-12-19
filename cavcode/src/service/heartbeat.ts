// The background service tells the account API this installation is in use: at start, then every hour, and right
// after someone signs in. An online check that finds the session ended signs CavCode out (FORK.md §7).
import { SignedOutError } from "../account/api"
import { AccountSession } from "../account/session"
import { AccountStore } from "../account/store"
import { Brand } from "../brand"
import { Paths } from "../paths"
import { mtime } from "../util/json-file"
import { sleep } from "../util/sleep"

const hour = 60 * 60_000

export async function heartbeats(signal: AbortSignal, log: (message: string) => void) {
  let last = 0
  let stamp = -1
  while (!signal.aborted) {
    const current = mtime(Paths.account)
    const changed = current !== stamp
    stamp = current
    if (AccountStore.read() && (changed || Date.now() - last > hour)) {
      try {
        await AccountSession.heartbeat(Brand.version)
        last = Date.now()
      } catch (error) {
        if (error instanceof SignedOutError) log(`signed out: ${error.message}`)
        // Offline: try again in a few minutes.
        else last = Date.now() - hour + 5 * 60_000
      }
    }
    await sleep(10_000, signal)
  }
}
