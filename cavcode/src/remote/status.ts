// What the remote host is doing, in <state>/remote.json: written by the background service, read by
// `cavcode remote status` and the interface.
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"

export interface RemoteDevice {
  readonly channel: string
  readonly id?: string
  readonly name: string
  readonly platform?: string
  /** Fingerprint of the client's key for this connection. */
  readonly fingerprint?: string
  readonly since: number
}

export interface RemoteStatus {
  readonly state: "off" | "connecting" | "connected" | "signed_out" | "error"
  readonly pid: number
  readonly name?: string
  readonly hostID?: string
  /** Fingerprint of this computer's key; the apps show the same one. */
  readonly fingerprint?: string
  readonly devices: readonly RemoteDevice[]
  readonly error?: string
  readonly updated: number
}

export function read(): RemoteStatus | undefined {
  const status = readJson<RemoteStatus>(Paths.remote)
  if (!status?.state) return undefined
  // A status left behind by a service that is no longer running says nothing.
  try {
    process.kill(status.pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined
  }
  return status
}

export function write(status: Omit<RemoteStatus, "pid" | "updated">) {
  writeJson(Paths.remote, { ...status, pid: process.pid, updated: Date.now() }, 0o600)
}

export * as RemoteStatusFile from "./status"
