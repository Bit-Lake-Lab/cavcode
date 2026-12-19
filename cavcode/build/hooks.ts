// Build hooks. Hook: packages/cli/script/build.ts.
import type { BunPlugin } from "bun"

export const CavcodeBuild = {
  binary: "cavcode",
  plugins: (_target: { readonly os: string; readonly arch: string }): BunPlugin[] => [],
  define: {
    OPENCODE_CLI_NAME: "'cavcode'",
    CAVCODE_BUILD: "true",
  } as Record<string, string>,
}
