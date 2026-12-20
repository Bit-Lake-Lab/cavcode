// The five release targets (FORK.md §9.2): the name in archives and the release API, upstream's build target, and the
// directory names a Mesh build may use for it.
export interface Target {
  readonly name: string
  readonly os: "darwin" | "linux" | "windows"
  readonly arch: "arm64" | "x64"
  /** OPENCODE_TARGET for packages/cli/script/build.ts; x64 uses Bun's baseline build so CPUs without AVX2 run it. */
  readonly build: string
  /** The output directory build.ts writes under its --outdir. */
  readonly output: string
  readonly exe: string
  readonly mesh: readonly string[]
}

export const targets: readonly Target[] = [
  {
    name: "darwin-arm64",
    os: "darwin",
    arch: "arm64",
    build: "darwin-arm64",
    output: "cli-darwin-arm64",
    exe: "",
    mesh: ["darwin-arm64", "aarch64-apple-darwin", "macos-arm64"],
  },
  {
    name: "darwin-x64",
    os: "darwin",
    arch: "x64",
    build: "darwin-x64",
    output: "cli-darwin-x64",
    exe: "",
    mesh: ["darwin-x64", "x86_64-apple-darwin", "macos-x64"],
  },
  {
    name: "linux-x64",
    os: "linux",
    arch: "x64",
    build: "linux-x64-baseline",
    output: "cli-linux-x64-baseline",
    exe: "",
    mesh: ["linux-x64", "x86_64-unknown-linux-gnu", "linux-x86_64"],
  },
  {
    name: "linux-arm64",
    os: "linux",
    arch: "arm64",
    build: "linux-arm64",
    output: "cli-linux-arm64",
    exe: "",
    mesh: ["linux-arm64", "aarch64-unknown-linux-gnu", "linux-aarch64"],
  },
  {
    name: "windows-x64",
    os: "windows",
    arch: "x64",
    build: "windows-x64-baseline",
    output: "cli-windows-x64-baseline",
    exe: ".exe",
    mesh: ["windows-x64", "x86_64-pc-windows-msvc", "windows-x86_64"],
  },
]

export function host() {
  const os = process.platform === "win32" ? "windows" : process.platform
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return targets.find((target) => target.os === os && target.arch === arch)
}

export const meshDist = process.env.CAVCODE_MESH_DIST ?? "/Volumes/Data/cavcode-dist/mesh"

/** Where cavchat-p2p builds are laid out, one folder per commit with a folder per target (same names as `name`). */
export const p2pDist = process.env.CAVCODE_P2P_DIST ?? "/Volumes/Data/cavcode-dist/p2p"
