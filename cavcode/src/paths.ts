// Where CavCode keeps its own files. Upstream's directories are already CavCode's (H1: packages/util/src/global.ts).
import os from "os"
import path from "path"
import { Global } from "@opencode/util/global"

const env = (name: string) => process.env[name]?.trim() || undefined

/** `$XDG_DATA_HOME/cavchat/runtime`, else `~/.local/share/cavchat/runtime`; on Windows always under the profile. */
function defaultRuntime() {
  const base =
    process.platform === "win32"
      ? path.join(os.homedir(), ".local", "share")
      : (env("XDG_DATA_HOME") ?? path.join(os.homedir(), ".local", "share"))
  return path.join(base, "cavchat", "runtime")
}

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
  /** This installation's id (account/device.ts), sent to the account API as the device's installation_id. */
  get device() {
    return path.join(Global.Path.data, "device.json")
  },
  /** CavCode's own settings: default model and remote access. */
  get settings() {
    return path.join(this.config, "cavcode.json")
  },
  /**
   * The model runtime's folder, shared with CavChat (cavchat-cloud docs/MODELS.md §1): the models, the runtime's state
   * file and lock, its log and the optional config.json. Only the runtime itself opens the store in it.
   */
  get runtime() {
    return env("CAVCHAT_RUNTIME_DIR") ?? env("CAVCODE_MODELS_DIR") ?? defaultRuntime()
  },
  /** True when no variable moves the runtime folder: only then does CavCode 0.1.0's folder move into it. */
  get runtimeIsDefault() {
    return !env("CAVCHAT_RUNTIME_DIR") && !env("CAVCODE_MODELS_DIR")
  },
  /** `{"pid","url","token","version","api"}`, written by the runtime when it is ready. */
  get runtimeState() {
    return path.join(this.runtime, "serve.json")
  },
  /** Optional `{"source": "<url or path>"}`: the model hub both apps start the runtime with. */
  get runtimeConfig() {
    return path.join(this.runtime, "config.json")
  },
  /** The runtime's output, appended by whichever app started it. */
  get runtimeLog() {
    return path.join(this.runtime, "serve.log")
  },
  /** Where CavCode 0.1.0 kept its models; moved to the shared folder on first run. */
  get legacyMesh() {
    return path.join(Global.Path.data, "mesh")
  },
  /** The installed models as last seen, so the provider never has to wake the runtime to list them. */
  get models() {
    return path.join(Global.Path.data, "models.json")
  },
  /** What the remote host is doing: written by the background service, read by the CLI and the TUI. */
  get remote() {
    return path.join(Global.Path.state, "remote.json")
  },
  /** This computer's p2p device key (cavchat-cloud docs/DIRECT.md §5.1). Mode 0600; gone on sign-out. */
  get remoteIdentity() {
    return path.join(Global.Path.state, "remote-identity.json")
  },
  /** Its device certificate, discovery key and the last revocation list (DIRECT.md §5.2). Mode 0600; gone on sign-out. */
  get remoteCertificate() {
    return path.join(Global.Path.state, "remote-certificate.json")
  },
  /** The last read of Windows Firewall's rules and the active networks, for the remote status (Windows only). */
  get firewall() {
    return path.join(Global.Path.state, "firewall.json")
  },
  /** CavCode's own log files (upstream's log directory). */
  get log() {
    return Global.Path.log
  },
  /** When this computer last sent a report to Bit Lake Lab Support, so the CLI and the TUI send one per 30 s. */
  get supportState() {
    return path.join(Global.Path.state, "support.json")
  },
}
