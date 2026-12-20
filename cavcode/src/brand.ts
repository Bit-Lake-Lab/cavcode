// Names, addresses and the version CavCode reports. Every URL CavCode itself calls is here or in mesh.json.
import pkg from "../package.json"

declare const OPENCODE_VERSION: string
declare const CAVCODE_BUILD: boolean | undefined

const built = typeof CAVCODE_BUILD === "boolean" && CAVCODE_BUILD

const env = (name: string) => process.env[name]?.trim() || undefined

export const Brand = {
  name: "CavCode",
  /** A compiled release binary: it reads none of the development overrides (other servers, other binaries). */
  built,
  binary: process.platform === "win32" ? "cavcode.exe" : "cavcode",
  /** The CavCode version: the build's version, or the package version when run from source. */
  version: typeof OPENCODE_VERSION === "string" && OPENCODE_VERSION !== "local" ? OPENCODE_VERSION : pkg.version,
  opencode: pkg.upstream.tag.replace(/^v/, ""),
  get api() {
    return (env("CAVCODE_API_URL") ?? "https://cavchat-api.bitlakelab.com").replace(/\/+$/, "")
  },
  /** Firebase Authentication endpoints; tests point them at a fake, a built binary always uses Google's. */
  get identityToolkit() {
    return (!built && env("CAVCODE_IDENTITY_URL")) || "https://identitytoolkit.googleapis.com"
  },
  get secureToken() {
    return (!built && env("CAVCODE_SECURETOKEN_URL")) || "https://securetoken.googleapis.com"
  },
  web: "https://cavchat.bitlakelab.com",
  docs: "https://cavchat.bitlakelab.com/code/docs",
  support: "https://cavchat.bitlakelab.com/code/docs/support",
  /**
   * Bit Lake Lab Support, where `cavcode issue` and `/issue` send reports. `key` is the product's public key (`pk_…`):
   * it only names the product, so it is safe in the binary. An empty key turns reporting off. Tests point both at a
   * fake; a built binary always uses these.
   */
  supportDesk: {
    get url() {
      return ((!built && env("CAVCODE_SUPPORT_URL")) || "https://support.bitlakelab.com").replace(/\/+$/, "")
    },
    get key() {
      return !built && process.env.CAVCODE_SUPPORT_KEY !== undefined
        ? process.env.CAVCODE_SUPPORT_KEY.trim()
        : "pk_x3_9sxX1uY8BCF70AYe0S8kV"
    },
  },
  install: {
    sh: "curl -fsSL https://cavchat.bitlakelab.com/code/install | bash",
    ps1: "irm https://cavchat.bitlakelab.com/code/install.ps1 | iex",
  },
}
