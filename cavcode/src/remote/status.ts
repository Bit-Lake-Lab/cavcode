// What the remote host is doing, in <state>/remote.json: written by the background service, read by
// `cavcode remote status` and the interface.
import { Paths } from "../paths"
import type { PathKind } from "./direct/protocol"
import { readJson, writeJson } from "../util/json-file"

export interface RemoteDevice {
  /**
   * The relay channel the device came on last; it changes when a session resumes on a new channel. A local session
   * has none: `local:` and its session id.
   */
  readonly channel: string
  /** The session's own id, stable across a resume. */
  readonly session?: string
  readonly id?: string
  readonly name: string
  readonly platform?: string
  /** Fingerprint of the client's key for this connection. */
  readonly fingerprint?: string
  readonly since: number
  /** Where this computer's messages to the device travel (cavchat-cloud docs/DIRECT.md §3.9). */
  readonly path?: PathKind
  /** On `iroh`: whether the device's address is on this network or on the internet. */
  readonly network?: "private" | "public"
  /** The relay socket dropped while the device was on a direct path; it has 10 minutes to resume. */
  readonly detached?: boolean
}

export interface RemoteStatus {
  readonly state: "off" | "connecting" | "connected" | "signed_out" | "error"
  readonly pid: number
  readonly name?: string
  readonly hostID?: string
  /** Fingerprint of this computer's key; the apps show the same one. */
  readonly fingerprint?: string
  readonly devices: readonly RemoteDevice[]
  /** Whether direct connections are on (they are unless turned off). */
  readonly direct?: boolean
  /** Whether local sessions are on (they are unless turned off), and whether this computer is advertised now. */
  readonly local?: boolean
  readonly advertised?: boolean
  readonly error?: string
  readonly updated: number
}

/** How the status names a device's path (cavchat-cloud docs/DIRECT.md §3.9). */
export function pathLabel(device: RemoteDevice) {
  const label =
    device.path === "lan" || (device.path === "iroh" && device.network === "private")
      ? "direct · this network"
      : device.path === "iroh"
        ? "direct · internet"
        : device.path === "local"
          ? "local · without the relay"
          : "relay"
  return device.detached ? `${label} · relay lost, waiting` : label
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
