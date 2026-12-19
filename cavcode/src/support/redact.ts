// What `--log` attaches: the end of CavCode's own log, with the home folder shown as `~` and anything that looks like
// a credential, an email address or a long random identifier replaced. The person sees the result before it is sent.
import fs from "fs"
import os from "os"
import path from "path"
import { Paths } from "../paths"
import { Limits } from "./types"

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Every spelling of the home folder a log may hold: as is, with forward slashes, and JSON-escaped. */
function homes(extra: readonly (string | undefined)[]) {
  const found = new Set<string>()
  for (const home of [...extra, os.homedir(), process.env.HOME, process.env.USERPROFILE]) {
    const value = home?.trim().replace(/[\\/]+$/, "")
    if (!value || value.length < 2) continue
    found.add(value)
    found.add(value.replace(/\\/g, "/"))
    found.add(value.replace(/\\/g, "\\\\"))
  }
  return [...found].sort((a, b) => b.length - a.length)
}

const quiet = /^(?:-?\d+(?:\.\d+)?|true|false|null|undefined|none|\[redacted[^\]]*\])$/i

/** Ordered: the specific shapes first, so a JWT is named as one before the generic rules see it. */
const rules: readonly [RegExp, string | ((match: string, ...groups: string[]) => string)][] = [
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, "[redacted-jwt]"],
  [/\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1$2[redacted]"],
  [
    /([A-Za-z0-9_.-]*(?:token|secret|passw(?:or)?d|pwd|authorization|api[_-]?key|cookie|credential|private[_-]?key)[A-Za-z0-9_.-]*)(["']?\s*[:=]\s*["']?)([^\s"'&,;}\]]+)/gi,
    (match, key: string, separator: string, value: string) =>
      quiet.test(value) ? match : `${key}${separator}[redacted]`,
  ],
  [/\b(?:sk|pk|psk|rk)_(?:live_|test_)?[A-Za-z0-9_-]{12,}/g, "[redacted-key]"],
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,})/g,
    "[redacted-key]",
  ],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted-key]"],
  [/\bAIza[0-9A-Za-z_-]{35}/g, "[redacted-key]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]"],
  [/\b[0-9a-fA-F]{32,}\b/g, "[redacted-hex]"],
  [/(?<![A-Za-z0-9_+-])(?=[A-Za-z0-9_+-]*\d)(?=[A-Za-z0-9_+-]*[A-Za-z])[A-Za-z0-9_+-]{32,}={0,2}/g, "[redacted]"],
]

/** Replaces the home folder with `~` and redacts token-like strings. */
export function redact(text: string, options: { readonly home?: string } = {}) {
  let result = text
  const flags = process.platform === "win32" ? "gi" : "g"
  for (const home of homes([options.home]))
    result = result.replace(new RegExp(`${escape(home)}(?![A-Za-z0-9_-])`, flags), "~")
  for (const [pattern, replacement] of rules) result = result.replace(pattern, replacement as never)
  return result
}

/** The newest `.log` file in CavCode's log folder. */
export function newestLog(directory = Paths.log): string | undefined {
  try {
    return fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".log"))
      .map((name) => path.join(directory, name))
      .map((file) => ({ file, time: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.time - a.time)[0]?.file
  } catch {
    return undefined
  }
}

/** The last `bytes` of a file, without its first, partial line when the file is longer. */
function tail(file: string, bytes = 1024 * 1024) {
  const handle = fs.openSync(file, "r")
  try {
    const size = fs.fstatSync(handle).size
    const start = Math.max(0, size - bytes)
    const buffer = Buffer.alloc(size - start)
    fs.readSync(handle, buffer, 0, buffer.length, start)
    const text = buffer.toString("utf8")
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text
  } finally {
    fs.closeSync(handle)
  }
}

export interface LogExcerpt {
  readonly text: string
  readonly lines: number
}

/**
 * The last `lines` lines of CavCode's newest log, redacted, cut from the oldest end to at most `maxChars` characters.
 * Undefined when there is no log yet.
 */
export function logExcerpt(
  options: {
    readonly file?: string
    readonly lines?: number
    readonly maxChars?: number
    readonly home?: string
  } = {},
): LogExcerpt | undefined {
  const file = options.file ?? newestLog()
  if (!file) return undefined
  let raw: string
  try {
    raw = tail(file)
  } catch {
    return undefined
  }
  const max = options.maxChars ?? Limits.logChars
  const kept = raw
    .split(/\r?\n/)
    .filter((entry) => entry.trim())
    .slice(-(options.lines ?? Limits.logLines))
    .map((entry) => redact(entry, { home: options.home }))
  let total = kept.reduce((sum, entry) => sum + entry.length + 1, -1)
  while (kept.length > 1 && total > max) total -= kept.shift()!.length + 1
  if (!kept.length) return undefined
  if (total > max) kept[0] = "…" + kept[0]!.slice(-(max - 1))
  return { text: kept.join("\n"), lines: kept.length }
}
