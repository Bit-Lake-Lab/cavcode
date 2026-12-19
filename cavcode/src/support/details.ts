// The details sent with every report. They describe CavCode and the computer it runs on (versions, system, terminal,
// settings) and never the work: no prompts, chat, code, file paths or project names.
import fs from "fs"
import os from "os"
import path from "path"
import { Brand } from "../brand"
import { MeshConfig } from "../mesh/config"
import { Paths } from "../paths"
import { Settings } from "../settings"
import { readJson } from "../util/json-file"
import { type Details, Limits, type Source } from "./types"

/** What `collect` reads from the computer; the tests give their own. */
export interface Probe {
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly env: Readonly<Record<string, string | undefined>>
  osVersion(): string
  /** The model runtime in use: the running one's version, else the bundled one's. */
  runtime(): string
  remote(): boolean
}

export function osName(platform: NodeJS.Platform) {
  if (platform === "darwin") return "macos"
  if (platform === "win32") return "windows"
  return platform
}

function osVersion(platform: NodeJS.Platform) {
  try {
    if (platform === "darwin") {
      const plist = fs.readFileSync("/System/Library/CoreServices/SystemVersion.plist", "utf8")
      const version = /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]
      if (version) return `${version} (Darwin ${os.release()})`
    }
    if (platform === "linux") {
      const release = fs.readFileSync("/etc/os-release", "utf8")
      const pretty = /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(release)?.[1]
      if (pretty) return `${pretty} (kernel ${os.release()})`
    }
  } catch {}
  return os.release()
}

function alive(pid: number | undefined) {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function runtime() {
  const state = readJson<{ pid?: number; version?: string }>(Paths.runtimeState)
  if (state?.version && alive(state.pid)) return `cavs-mesh ${state.version}`
  return `cavs-mesh ${MeshConfig.version} (bundled, not running)`
}

export const systemProbe: Probe = {
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  osVersion: () => osVersion(process.platform),
  runtime,
  remote: () => Settings.remoteEnabled(),
}

function terminal(env: Probe["env"]) {
  const program = env.TERM_PROGRAM?.trim()
  if (program) return [program, env.TERM_PROGRAM_VERSION?.trim()].filter(Boolean).join(" ")
  if (env.WT_SESSION) return "Windows Terminal"
  return env.TERM?.trim() || "unknown"
}

function shell(platform: NodeJS.Platform, env: Probe["env"]) {
  const value = env.SHELL?.trim() || (platform === "win32" ? (env.PSModulePath ? "powershell" : env.ComSpec) : "")
  if (!value) return "unknown"
  return path.basename(value.replace(/\\/g, "/")).replace(/\.exe$/i, "") || "unknown"
}

/** The locale the person works in: LC_ALL, LC_MESSAGES or LANG (`es_ES.UTF-8` → `es-ES`), else the runtime's. */
export function locale(env: Probe["env"] = process.env) {
  for (const name of ["LC_ALL", "LC_MESSAGES", "LANG"]) {
    const value = env[name]?.trim()
    if (!value || value === "C" || value === "POSIX") continue
    const tag = value.split(".")[0]!.split("@")[0]!.replace(/_/g, "-")
    if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag)) return tag
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || "unknown"
  } catch {
    return "unknown"
  }
}

const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max - 1) + "…" : value)

export interface DetailsInput {
  readonly source: Source
  readonly signedIn: boolean
  /** The model in use, if any: the interface's current model, the CLI's default model. */
  readonly model?: string
}

/** The report's `context`: app version, user agent and metadata, each within the desk's limits. */
export function collect(input: DetailsInput, probe: Probe = systemProbe): Details {
  const os = osName(probe.platform)
  const metadata: Record<string, string> = {
    cavcode_version: Brand.version,
    os,
    os_version: probe.osVersion(),
    arch: probe.arch,
    runtime: probe.runtime(),
    model: input.model?.trim() || "none",
    terminal: terminal(probe.env),
    shell: shell(probe.platform, probe.env),
    locale: locale(probe.env),
    remote: probe.remote() ? "on" : "off",
    signed_in: input.signedIn ? "true" : "false",
    source: input.source,
  }
  for (const key of Object.keys(metadata)) metadata[key] = clip(metadata[key]!, Limits.metadataValue)
  return {
    appVersion: clip(Brand.version, Limits.appVersion),
    userAgent: clip(`CavCode/${Brand.version} (${os} ${probe.arch})`, Limits.userAgent),
    metadata,
  }
}
