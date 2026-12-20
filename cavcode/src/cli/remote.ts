// `cavcode remote on|off|status` (FORK.md §8).
import { AccountStore } from "../account/store"
import { pathLabel, RemoteStatusFile, type RemoteStatus } from "../remote/status"
import { Settings } from "../settings"
import { line, style, table } from "./output"

const signedOut = "on, but signed out: sign in with cavcode login"

function ago(since: number) {
  const seconds = Math.max(0, Math.round((Date.now() - since) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  return `${Math.round(seconds / 3600)}h`
}

/**
 * The state of remote access in words. Signed out comes first: without an account nothing connects, whatever an earlier
 * run of the background service left in the status file (or when it has not run yet).
 */
export function describe(status: RemoteStatus | undefined, enabled: boolean, signedIn = true) {
  if (!enabled) return "off"
  if (!signedIn) return signedOut
  if (!status) return "on, waiting for the background service"
  switch (status.state) {
    case "connected":
      return `on, connected${status.devices.length ? ` · ${status.devices.length} device${status.devices.length === 1 ? "" : "s"}` : ""}`
    case "connecting":
      return `on, connecting${status.error ? ` (${status.error})` : ""}`
    case "signed_out":
      return signedOut
    case "error":
      return `on, failing: ${status.error ?? "unknown error"}`
    case "off":
      return "on, starting"
  }
}

export async function waitFor(predicate: (status: RemoteStatus | undefined) => boolean, timeout: number) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const status = RemoteStatusFile.read()
    if (predicate(status)) return status
    await Bun.sleep(250)
  }
  return RemoteStatusFile.read()
}

/** Prints the status; `firewall` are the lines about Windows Firewall (`Firewall.statusHints`), shown after the settings. */
export function printStatus(options: { readonly firewall?: readonly string[] } = {}) {
  const settings = Settings.read()
  const enabled = Settings.remoteEnabled(settings)
  const signedIn = AccountStore.read() !== undefined
  // Signed out, what the status file says about devices and advertising is from a session that is over.
  const status = signedIn ? RemoteStatusFile.read() : undefined
  const said = describe(status, enabled, signedIn)
  line(`Remote access: ${enabled && signedIn ? style.green(said) : said}`)
  if (!enabled) {
    if (process.env.CAVCODE_REMOTE === "0") line(style.dim("CAVCODE_REMOTE=0 keeps it off."))
    else line(style.dim("Turn it on with: cavcode remote on"))
    return
  }
  if (status?.name) line(`This computer: ${status.name}`)
  if (status?.fingerprint)
    line(`Key fingerprint: ${style.bold(status.fingerprint)} ${style.dim("(the CavChat app shows the same)")}`)
  const direct = Settings.directEnabled(settings)
  line(`Direct connections: ${direct ? "on" : "off"}`)
  if (!direct && process.env.CAVCODE_REMOTE_DIRECT === "0") line(style.dim("CAVCODE_REMOTE_DIRECT=0 keeps them off."))
  const local = Settings.localEnabled(settings)
  line(`Local sessions: ${local ? (status?.advertised ? "on, found by the apps on this network" : "on") : "off"}`)
  if (!local && process.env.CAVCODE_REMOTE_LOCAL === "0") line(style.dim("CAVCODE_REMOTE_LOCAL=0 keeps them off."))
  const firewall = options.firewall ?? []
  for (const [index, said] of firewall.entries())
    line(index === firewall.length - 1 && firewall.length > 1 ? style.dim(said) : style.yellow(said))
  if (status?.devices.length) {
    line("")
    table([
      ["DEVICE", "PLATFORM", "CONNECTED", "PATH", "KEY"].map(style.bold),
      ...status.devices.map((device) => [
        device.name,
        device.platform ?? "",
        ago(device.since),
        pathLabel(device),
        device.fingerprint ?? "",
      ]),
    ])
  } else if (status?.state === "connected") line(style.dim("No device is connected."))
}

export function requireSignedIn() {
  if (!AccountStore.read()) throw new Error("Sign in first with: cavcode login")
}

export function setEnabled(enabled: boolean) {
  Settings.update((current) => ({ ...current, remote: { ...current.remote, enabled } }))
}

/** Direct connections on or off (`remote on --direct | --no-direct`); the running host follows within a second. */
export function setDirect(direct: boolean) {
  Settings.update((current) => ({ ...current, remote: { ...current.remote, direct } }))
}

/** Local sessions on or off (`remote on --local | --no-local`); the running host follows within a second. */
export function setLocal(local: boolean) {
  Settings.update((current) => ({ ...current, remote: { ...current.remote, local } }))
}
