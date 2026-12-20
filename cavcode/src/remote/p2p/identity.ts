// This computer's device identity for the p2p engine (DIRECT.md §5.1): the iroh secret key, in a file only the user
// can read, tied to the account session it was made in. The engine makes it on the first start and returns it once;
// it is handed back on every later start, never logged, and forgotten on sign-out (a new session makes a new one).
import { Paths } from "../../paths"
import { readJson, removeFile, writeJson } from "../../util/json-file"

interface Stored {
  readonly v: 1
  readonly session_id: string
  readonly secret_key: string
}

export const DeviceIdentity = {
  /** The stored key for this account session, if any. */
  read(sessionID: string): string | undefined {
    const stored = readJson<Stored>(Paths.remoteIdentity)
    if (stored?.v !== 1 || stored.session_id !== sessionID || typeof stored.secret_key !== "string") return undefined
    return stored.secret_key
  },
  write(sessionID: string, secretKey: string) {
    writeJson(Paths.remoteIdentity, { v: 1, session_id: sessionID, secret_key: secretKey } satisfies Stored, 0o600)
  },
  forget() {
    removeFile(Paths.remoteIdentity)
  },
}
