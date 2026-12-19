// Names, addresses and the version CavCode reports. Every URL CavCode itself calls is here or in mesh.json.
import pkg from "../package.json"

declare const OPENCODE_VERSION: string

const env = (name: string) => process.env[name]?.trim() || undefined

export const Brand = {
  name: "CavCode",
  binary: process.platform === "win32" ? "cavcode.exe" : "cavcode",
  /** The CavCode version: the build's version, or the package version when run from source. */
  version: typeof OPENCODE_VERSION === "string" && OPENCODE_VERSION !== "local" ? OPENCODE_VERSION : pkg.version,
  opencode: pkg.upstream.tag.replace(/^v/, ""),
  get api() {
    return (env("CAVCODE_API_URL") ?? "https://cavchat-api.bitlakelab.com").replace(/\/+$/, "")
  },
  web: "https://cavchat.bitlakelab.com",
  docs: "https://cavchat.bitlakelab.com/code/docs",
  support: "https://cavchat.bitlakelab.com/code/docs/support",
  install: {
    sh: "curl -fsSL https://cavchat.bitlakelab.com/code/install | bash",
    ps1: "irm https://cavchat.bitlakelab.com/code/install.ps1 | iex",
  },
}
