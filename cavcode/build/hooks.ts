// Build hooks. Hook: packages/cli/script/build.ts.
import type { BunPlugin } from "bun"

export const CavcodeBuild = {
  binary: "cavcode",
  plugins: (_target: { readonly os: string; readonly arch: string }): BunPlugin[] => [],
  define: {
    OPENCODE_CLI_NAME: "'cavcode'",
    CAVCODE_BUILD: "true",
    // A built binary is always locked: the upstream-test escape hatch compiles away.
    "process.env.CAVCODE_LOCK": "'on'",
  } as Record<string, string>,
}
