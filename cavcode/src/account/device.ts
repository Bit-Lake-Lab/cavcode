// This installation as the account API knows it (API.md, device object).
import { createHash, randomBytes } from "crypto"
import fs from "fs"
import os from "os"
import { Brand } from "../brand"
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"

export function platform(): "macos" | "windows" | "linux" {
  if (process.platform === "darwin") return "macos"
  if (process.platform === "win32") return "windows"
  return "linux"
}

/** A command's output, or undefined when it is missing, fails or takes over two seconds. */
function output(cmd: string[]) {
  try {
    const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore", timeout: 2_000 })
    return result.exitCode === 0 ? result.stdout.toString() : undefined
  } catch {
    return undefined
  }
}

/** [raw] trimmed and in lower case when it looks like a machine id (16+ hex digits, not all the same), else undefined. */
export function normalizeMachineID(raw: string | undefined) {
  const id = raw?.trim().toLowerCase()
  if (!id) return undefined
  const hex = id.replaceAll("-", "")
  if (!/^[0-9a-f]{16,}$/.test(hex) || new Set(hex).size < 2) return undefined
  return id
}

/** The macOS IOPlatformUUID in `ioreg -rd1 -c IOPlatformExpertDevice` output. */
export function parseIOPlatformUUID(text: string | undefined) {
  return normalizeMachineID(text?.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1])
}

/** The MachineGuid in `reg query HKLM\SOFTWARE\Microsoft\Cryptography /v MachineGuid` output. */
export function parseMachineGuid(text: string | undefined) {
  return normalizeMachineID(text?.match(/MachineGuid\s+REG_SZ\s+(\S+)/i)?.[1])
}

/**
 * The computer's own id: the IOPlatformUUID on macOS, the MachineGuid on Windows, /etc/machine-id (or D-Bus's copy) on
 * Linux. Undefined when it cannot be read.
 */
export function machineID() {
  if (process.platform === "darwin")
    return parseIOPlatformUUID(output(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"]))
  if (process.platform === "win32")
    return parseMachineGuid(
      output(["reg", "query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"]),
    )
  for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const id = normalizeMachineID(fs.readFileSync(file, "utf8"))
      if (id) return id
    } catch {}
  }
  return undefined
}

function osUser() {
  try {
    return os.userInfo().username.trim()
  } catch {
    return (process.env.USER ?? process.env.USERNAME ?? "").trim()
  }
}

/**
 * The installation id this computer and user get (cavchat-cloud docs/API.md, device object): SHA-256 of the product,
 * the machine id and the OS user, in base64url (43 characters). CavChat uses the same with its own product, so the two
 * apps on one computer stay two devices. The machine id never leaves this function.
 */
export function deriveInstallationID(product: "cavchat" | "cavcode", machine: string, user: string) {
  return createHash("sha256").update(`cavchat-installation:v1:${product}:${machine}:${user}`).digest("base64url")
}

/** The id a new installation takes: derived from the computer, so a new data folder is the same device; random without a machine id. */
export function newInstallationID(readMachineID: () => string | undefined = machineID, user = osUser()) {
  const machine = readMachineID()
  return machine ? deriveInstallationID("cavcode", machine, user) : randomBytes(16).toString("base64url")
}

/** The stored installation id, kept as it is; made (and stored) the first time. */
export function installationID() {
  const stored = readJson<{ installation_id?: string }>(Paths.device)?.installation_id
  if (stored && /^[A-Za-z0-9_-]{8,64}$/.test(stored)) return stored
  const fresh = newInstallationID()
  writeJson(Paths.device, { installation_id: fresh })
  return fresh
}

/** The name the user gave the Mac (System Settings > General > Sharing), as the CavChat app shows it. */
function computerName() {
  if (process.platform !== "darwin") return undefined
  return output(["/usr/sbin/scutil", "--get", "ComputerName"])?.split("\n")[0]?.trim() || undefined
}

export function hostName() {
  const name =
    computerName() ??
    os
      .hostname()
      .replace(/\.(local|lan|home)$/i, "")
      .trim()
  return (name || "CavCode").slice(0, 60)
}

export function device() {
  return {
    installation_id: installationID(),
    platform: platform(),
    name: hostName(),
    model: `${os.arch()}`.slice(0, 60),
    os_version: `${os.type()} ${os.release()}`.slice(0, 60),
    app_version: Brand.version.slice(0, 30),
  }
}
