// Build hooks. Hook: packages/cli/script/build.ts (H7). Our plugin runs before upstream's, so a file it answers for is
// never seen by theirs; a file it leaves alone (returns undefined) goes on to them unchanged.
import type { BunPlugin } from "bun"
import fs from "fs"
import path from "path"
import { compileModelsSnapshot, compiledModelsSnapshotModule } from "../../packages/core/script/models-snapshot"
import * as Parsers from "./parsers"
import { brandFile, explicitFile, flushLock, recorded, root } from "./rewrites"

const observedLock = path.join(root, "cavcode", ".cache", "brand.lock.observed")

let solid: Promise<(code: string, options: { filename: string; moduleName: string }) => Promise<string>> | undefined
function solidTransform() {
  // The Solid JSX compiler upstream's build uses; a rewritten .tsx must still go through it.
  solid ??= (async () => {
    const plugin = Bun.resolveSync("@opentui/solid/bun-plugin", path.join(root, "packages", "cli"))
    const transform = await import(path.join(path.dirname(plugin), "solid-transform.js"))
    return transform.transformSolidSource
  })()
  return solid
}

let emptyCatalog: Promise<string> | undefined

const plugin: BunPlugin = {
  name: "cavcode-build",
  setup(build) {
    // No models.dev catalog in the binary: CavCode lists only the models installed through its runtime.
    build.onLoad({ filter: /models-dev[/\\]bundled\.[jt]s$/ }, async () => {
      emptyCatalog ??= compileModelsSnapshot("{}").then(compiledModelsSnapshotModule)
      return { contents: await emptyCatalog, loader: "js" }
    })
    // No iroh (machine links through n0's relays); the server takes undefined as iroh being unavailable.
    build.onLoad({ filter: /machine[/\\]iroh-binding\.ts$/ }, () => ({
      contents: "export default async () => undefined",
      loader: "js",
    }))
    build.onLoad({ filter: Parsers.configFile }, async (args) => ({
      contents: await Parsers.module(fs.readFileSync(args.path, "utf8")),
      loader: "ts",
    }))
    build.onLoad({ filter: /packages[/\\](tui|cli|core|server)[/\\]src[/\\].+\.(ts|tsx|txt|md)$/ }, async (args) => {
      const source = fs.readFileSync(args.path, "utf8")
      const first = explicitFile(args.path, source)
      const second = brandFile(args.path, first?.text ?? source)
      if (!first && !second) return undefined
      const text = second?.text ?? first!.text
      recorded.set(args.path, [...(first?.changes ?? []), ...(second?.changes ?? [])])
      flushLock(observedLock)
      if (args.path.endsWith(".txt") || args.path.endsWith(".md")) return { contents: text, loader: "text" }
      if (args.path.endsWith(".tsx"))
        return {
          contents: await (await solidTransform())(text, { filename: args.path, moduleName: "@opentui/solid" }),
          loader: "js",
        }
      return { contents: text, loader: "ts" }
    })
  },
}

export const CavcodeBuild = {
  binary: "cavcode",
  plugins: (_target: { readonly os: string; readonly arch: string }): BunPlugin[] => [plugin],
  define: {
    OPENCODE_CLI_NAME: "'cavcode'",
    CAVCODE_BUILD: "true",
    // A built binary is always locked: the upstream-test escape hatch compiles away.
    "process.env.CAVCODE_LOCK": "'on'",
  } as Record<string, string>,
  /** The product token in the user agent of the binary's own requests. */
  agent: "cavcode",
  observedLock,
}
