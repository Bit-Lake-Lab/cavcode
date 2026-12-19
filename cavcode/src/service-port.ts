// The background service listens on its own port, so CavCode and an installed opencode never collide (FORK.md §2.2).
import { Effect } from "effect"
import fs from "fs"
import path from "path"
import { Paths } from "./paths"
import { readJson, writeJson } from "./util/json-file"

declare const OPENCODE_CHANNEL: string

export const port = process.platform === "win32" ? 0x7caf : 0xcafe

export const prepareService = Effect.sync(() => {
  const channel = typeof OPENCODE_CHANNEL === "string" ? OPENCODE_CHANNEL : "local"
  if (channel !== "latest") return
  const file = path.join(Paths.config, "service.json")
  const current = readJson<Record<string, unknown>>(file) ?? {}
  if (current.port !== undefined) return
  try {
    fs.mkdirSync(Paths.config, { recursive: true })
    writeJson(file, { ...current, port }, 0o600)
  } catch {}
})
