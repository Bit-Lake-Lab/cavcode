// Which cavchat-p2p CavCode runs and whether it may (FORK.md §9): a release runs only the engine shipped next to it,
// with the hash p2p.json pins for this platform; `CAVCODE_P2P_BIN` points tests and development at another build. The
// engine's version decides what it may do: local sessions need 0.2.0 (DIRECT.md §5 as reviewed: per-epoch local
// endpoints, `bind`), since 0.1.0 advertises the device key and cannot talk to 0.2.0 apps.
import { createHash } from "crypto"
import fs from "fs"
import path from "path"
import pin from "../../../p2p.json"
import { Brand } from "../../brand"

/** The oldest engine CavCode runs local sessions with, and the oldest a release may ship. */
export const minimumEngine = "0.2.0"

const executable = `cavchat-p2p${process.platform === "win32" ? ".exe" : ""}`

/** The engine next to the running CavCode; in development and tests also the one `CAVCODE_P2P_BIN` names. */
export function sidecarBinary(): string | undefined {
  const configured = Brand.built ? undefined : process.env.CAVCODE_P2P_BIN?.trim()
  if (configured) return configured
  const bundled = path.join(path.dirname(process.execPath), executable)
  return fs.existsSync(bundled) ? bundled : undefined
}

/**
 * The environment the engine runs with: what a process needs to find its temporary and home folders and to log, and
 * nothing that changes how it loads (no DYLD_* or LD_* variables) or carries this process's secrets.
 */
export function engineEnvironment(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const names = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE", "CCP_LOG"]
  if (process.platform === "win32")
    names.push("SystemRoot", "SYSTEMROOT", "windir", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PATHEXT")
  const env: Record<string, string> = {}
  for (const name of names) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  for (const [name, value] of Object.entries(process.env))
    if (name.startsWith("LC_") && value !== undefined) env[name] = value
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name]
    else env[name] = value
  }
  return env
}

/** Compares two versions by their numeric `major.minor.patch` (anything after is ignored). */
export function compareVersions(a: string, b: string) {
  const parts = (version: string) => (version.match(/^\s*v?(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1, 4).map(Number)
  const [left, right] = [parts(a), parts(b)]
  if (left.length < 3 || right.length < 3) return Number.NaN
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index]! - right[index]!
  return 0
}

/** Whether an engine of this version may run local sessions. */
export function supportsLocal(version: string | undefined) {
  return version !== undefined && compareVersions(version, minimumEngine) >= 0
}

const versions = new Map<string, string | undefined>()

/** The version `cavchat-p2p --version` prints (cached per file and modification time), or undefined. */
export function engineVersion(binary: string): string | undefined {
  let key: string
  try {
    const stat = fs.statSync(binary)
    key = `${binary}\n${stat.size}\n${stat.mtimeMs}`
  } catch {
    return undefined
  }
  if (versions.has(key)) return versions.get(key)
  let version: string | undefined
  try {
    const result = Bun.spawnSync([binary, "--version"], {
      stdout: "pipe",
      stderr: "ignore",
      env: engineEnvironment({ CCP_LOG: undefined }),
      timeout: 5_000,
    })
    if (result.exitCode === 0) version = result.stdout.toString().match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/)?.[0]
  } catch {}
  versions.set(key, version)
  return version
}

/** This platform's name in p2p.json (the release targets: darwin-arm64, linux-x64, windows-x64, …). */
export function platformTarget() {
  const os = process.platform === "win32" ? "windows" : process.platform
  return `${os}-${process.arch}`
}

const verified = new Map<string, boolean>()

/** Whether a file is the engine p2p.json pins for this platform: same size and SHA-256 (cached per modification). */
export function matchesPin(binary: string, target = platformTarget()): boolean {
  const expected = (pin.targets as Record<string, { sha256: string; size: number } | undefined>)[target]
  if (!expected) return false
  let key: string
  try {
    const stat = fs.statSync(binary)
    if (stat.size !== expected.size) return false
    key = `${binary}\n${stat.size}\n${stat.mtimeMs}`
  } catch {
    return false
  }
  const known = verified.get(key)
  if (known !== undefined) return known
  let matches = false
  try {
    matches = createHash("sha256").update(fs.readFileSync(binary)).digest("hex") === expected.sha256
  } catch {}
  verified.set(key, matches)
  return matches
}

/** Why a release may not ship the engine p2p.json pins (too old, or no version), or undefined when it may. */
export function releasableEngine(version: string | undefined): string | undefined {
  if (!version || Number.isNaN(compareVersions(version, minimumEngine)))
    return `p2p.json pins no usable cavchat-p2p version (${version ?? "none"})`
  if (compareVersions(version, minimumEngine) < 0)
    return `p2p.json pins cavchat-p2p ${version}; a release needs ${minimumEngine} or later (cavcode/script/bump-p2p.ts <commit>)`
  return undefined
}
