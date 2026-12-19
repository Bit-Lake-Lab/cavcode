// CavCode's updater, in place of upstream's (FORK.md §9.3). Releases come from the account API
// (`/v1/products/cavcode/releases/latest`); an install from the install script (in ~/.cavcode/bin) upgrades by running
// the same script for the new version. On its own it only ever notifies: installing is the user's choice (/update,
// `cavcode upgrade`).
import { Effect, Layer } from "effect"
import fs from "fs"
import os from "os"
import path from "path"
import { Updater } from "../../packages/cli/src/services/updater"
import { action, parseReleaseVersion } from "../../packages/cli/src/services/updater-action"
import { Brand } from "./brand"
import { Mesh } from "./mesh/ensure"

export interface Release {
  readonly version: string
  readonly released_at?: string
  readonly opencode_version?: string
  readonly mesh_version?: string
  readonly assets: readonly { os: string; arch: string; file_name: string; size: number; sha256: string; url: string }[]
}

const windows = process.platform === "win32"

/** The directory the install script puts CavCode in. */
export function installDir() {
  return process.env.CAVCODE_INSTALL_DIR?.trim() || path.join(os.homedir(), ".cavcode", "bin")
}

function real(file: string) {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.resolve(file)
  }
}

/** True when this copy came from the install script, the one way CavCode upgrades itself. */
export function managed(execPath = process.execPath) {
  return path.dirname(real(execPath)) === real(installDir())
}

export async function latest(signal?: AbortSignal): Promise<Release> {
  const response = await fetch(`${Brand.api}/v1/products/cavcode/releases/latest`, {
    headers: { accept: "application/json", "x-cavchat-client": "cli", "x-cavchat-version": Brand.version },
    signal: signal ?? AbortSignal.timeout(15_000),
  })
  if (response.status === 404) throw new Error("No CavCode release has been published yet")
  if (!response.ok) throw new Error(`The release server answered ${response.status}`)
  const release = (await response.json()) as Release
  if (!parseReleaseVersion(release.version ?? "")) throw new Error("The release server sent an invalid version")
  return release
}

/**
 * Runs the install script for `version` without touching PATH. The installers swap the binaries by rename, so a running
 * runtime keeps its file. It is stopped first only when idle: CavChat may be using it, and a busy one stops by itself
 * once idle, after which the next request starts the new binary.
 */
export async function install(version: string) {
  await Mesh.stopIfIdle().catch(() => undefined)
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-upgrade-"))
  try {
    const name = windows ? "install.ps1" : "install.sh"
    const script = path.join(directory, name)
    const response = await fetch(`${Brand.api}/v1/products/cavcode/${name}`, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new Error(`Could not download the installer (${response.status})`)
    fs.writeFileSync(script, await response.text())
    const command = windows
      ? [
          "powershell.exe",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
          "-Version",
          version,
          "-NoModifyPath",
        ]
      : ["bash", script, "--version", version, "--no-modify-path"]
    const child = Bun.spawn(command, {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, CAVCODE_INSTALL_DIR: installDir() },
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0)
      throw new Updater.UpgradeError({
        title: "The CavCode installer failed",
        detail: (stderr.trim() || stdout.trim() || `exit code ${code}`).split("\n").slice(-5).join("\n"),
        command: command.join(" "),
        retry: `Run it again with: ${windows ? Brand.install.ps1 : Brand.install.sh}`,
      })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

function unmanaged() {
  return new Updater.UpgradeError({
    title: "This copy of CavCode was not installed with the install script",
    detail: `CavCode upgrades itself only from ${installDir()}. This copy is ${process.execPath}.`,
    retry: `Install the latest release with: ${windows ? Brand.install.ps1 : Brand.install.sh}`,
  })
}

const disabled = () => ["1", "true"].includes(process.env.CAVCODE_DISABLE_UPDATE_CHECK?.toLowerCase() ?? "")
const asError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)))
const attempt = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: asError })

async function upgradeTo(version: string) {
  if (!managed()) throw unmanaged()
  await install(version.replace(/^v/, ""))
}

export const service: Updater.Interface = {
  run: () =>
    Effect.promise(async () => {
      if (disabled() || !managed()) return undefined
      const release = await latest().catch(() => undefined)
      if (!release || action(Brand.version, release.version, "notify") === "none") return undefined
      return { type: "available" as const, version: release.version }
    }),
  check: () =>
    attempt(async () => {
      if (!managed()) return { type: "unavailable" as const, message: `${unmanaged().detail} ${unmanaged().retry}` }
      const release = await latest()
      if (action(Brand.version, release.version, "auto") === "none") return undefined
      return { type: "available" as const, version: release.version }
    }),
  apply: (version) => attempt(() => upgradeTo(version)),
  method: () => Effect.sync(() => (managed() ? ("curl" as const) : undefined)),
  managed: () => Effect.sync(() => (managed() ? undefined : unmanaged())),
  latest: () => attempt(async () => (await latest()).version),
  upgrade: (_method, version) => attempt(() => upgradeTo(version)),
  // `cavcode uninstall` is CavCode's own command; upstream's removal paths do not apply.
  removal: () => undefined,
}

export const layer = Layer.succeed(Updater.Service, Updater.Service.of(service))

export * as CavcodeUpdater from "./updater"
