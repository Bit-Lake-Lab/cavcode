// Build hooks. Hook: packages/cli/script/build.ts.
import type { BunPlugin } from "bun"

export const CavcodeBuild = {
  binary: "cavcode",
  plugins: (_target: { readonly os: string; readonly arch: string }): BunPlugin[] => [],
  define: {
    OPENCODE_CLI_NAME: "'cavcode'",
  } as Record<string, string>,
}
