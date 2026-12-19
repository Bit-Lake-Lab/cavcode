// This installation as the account API knows it (API.md, device object).
import { randomBytes } from "crypto"
import os from "os"
import { Brand } from "../brand"
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"

export function platform(): "macos" | "windows" | "linux" {
  if (process.platform === "darwin") return "macos"
  if (process.platform === "win32") return "windows"
  return "linux"
}

export function installationID() {
  const stored = readJson<{ installation_id?: string }>(Paths.device)?.installation_id
  if (stored && /^[A-Za-z0-9_-]{8,64}$/.test(stored)) return stored
  const fresh = randomBytes(16).toString("base64url")
  writeJson(Paths.device, { installation_id: fresh })
  return fresh
}

export function hostName() {
  const name = os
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
