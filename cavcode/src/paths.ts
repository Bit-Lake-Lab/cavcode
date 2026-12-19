// Where CavCode keeps its own files. Upstream's directories are already CavCode's (H1: packages/util/src/global.ts).
import path from "path"
import { Global } from "@opencode/util/global"

const env = (name: string) => process.env[name]?.trim() || undefined

export const Paths = {
  get data() {
    return Global.Path.data
  },
  get state() {
    return Global.Path.state
  },
  get config() {
    return env("OPENCODE_CONFIG_DIR") ?? Global.Path.config
  },
  /** The signed-in account: tokens and profile. Mode 0600. */
  get account() {
    return path.join(Global.Path.data, "account.json")
  },
  /** This installation's random id, sent to the account API as the device's installation_id. */
  get device() {
    return path.join(Global.Path.data, "device.json")
  },
  /** CavCode's own settings: default model and remote access. */
  get settings() {
    return path.join(this.config, "cavcode.json")
  },
  /** The model runtime's data directory: models and its state file. */
  get mesh() {
    return env("CAVCODE_MODELS_DIR") ?? path.join(Global.Path.data, "mesh")
  },
  get meshState() {
    return path.join(this.mesh, "serve.json")
  },
  get meshLog() {
    return path.join(Global.Path.log, "mesh.log")
  },
  /** The installed models as last seen, so the provider never has to wake the runtime to list them. */
  get models() {
    return path.join(Global.Path.data, "models.json")
  },
  /** What the remote host is doing: written by the background service, read by the CLI and the TUI. */
  get remote() {
    return path.join(Global.Path.state, "remote.json")
  },
}
