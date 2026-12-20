// CavCode's own settings file (~/.config/cavcode/cavcode.json), kept apart from the opencode config schema.
import { Paths } from "./paths"
import { readJson, writeJson } from "./util/json-file"

export interface Settings {
  /** The default model, a model id of the catalog. */
  readonly model?: string
  readonly remote?: {
    readonly enabled?: boolean
    /** The name the apps show for this computer; the host name when unset. */
    readonly name?: string
    /** Direct connections with the apps (cavchat-cloud docs/DIRECT.md §3, §4); on unless false. */
    readonly direct?: boolean
    /** Local sessions: the apps on this network find and use this computer without the relay (DIRECT.md §5). */
    readonly local?: boolean
  }
}

export const Settings: {
  read(): Settings
  update(change: (current: Settings) => Settings): Settings
  remoteEnabled(settings?: Settings): boolean
  directEnabled(settings?: Settings): boolean
  localEnabled(settings?: Settings): boolean
} = {
  read(): Settings {
    const value = readJson<Settings>(Paths.settings)
    return value && typeof value === "object" ? value : {}
  },
  update(change: (current: Settings) => Settings): Settings {
    const next = change(Settings.read())
    writeJson(Paths.settings, next, 0o600)
    return next
  },
  remoteEnabled(settings: Settings = Settings.read()): boolean {
    if (process.env.CAVCODE_REMOTE === "0") return false
    return settings.remote?.enabled === true
  },
  directEnabled(settings: Settings = Settings.read()): boolean {
    if (process.env.CAVCODE_REMOTE_DIRECT === "0") return false
    return settings.remote?.direct !== false
  },
  localEnabled(settings: Settings = Settings.read()): boolean {
    if (process.env.CAVCODE_REMOTE_LOCAL === "0") return false
    return settings.remote?.local !== false
  },
}
