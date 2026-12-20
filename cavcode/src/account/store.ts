// The signed-in account, in <data>/account.json (mode 0600). The CLI, the TUI and the background service all read it.
import { Paths } from "../paths"
import { readJson, removeFile, writeJson } from "../util/json-file"

export interface Account {
  readonly uid: string
  readonly email?: string
  readonly name?: string
  readonly idToken: string
  /** Epoch milliseconds. */
  readonly idTokenExpiresAt: number
  readonly refreshToken: string
  /** The CavChat session of this installation (product cavcode, client cli). */
  readonly sessionId: string
  readonly deviceId?: string
  /** The Firebase web API key from GET /v1/config, kept for refreshing offline-started sessions. */
  readonly apiKey: string
  readonly signedInAt: number
  /** Set when an online check found the session ended; the account file is then removed. */
  readonly signedOut?: string
}

export function read(): Account | undefined {
  const value = readJson<Account>(Paths.account)
  if (!value?.refreshToken || !value.sessionId || !value.apiKey) return undefined
  return value
}

export function write(account: Account) {
  writeJson(Paths.account, account, 0o600)
}

/** Signs out on this computer: the account, and the device key and certificate made for its session go with it. */
export function clear() {
  removeFile(Paths.account)
  removeFile(Paths.remoteIdentity)
  removeFile(Paths.remoteCertificate)
}

export * as AccountStore from "./store"
