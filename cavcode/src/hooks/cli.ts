// CLI entry point hooks. Hook: packages/cli/src/index.ts.
import "./env"
import { Updater } from "../../../packages/cli/src/services/updater"
import { OPENCODE_VERSION } from "../../../packages/cli/src/version"
import pkg from "../../package.json"

type Pair<Root, Handlers> = readonly [Root, Handlers]

export const CavcodeCli = {
  commands: <Root, Handlers>(root: Root, handlers: Handlers): Pair<Root, Handlers> => [root, handlers],
  version: `${OPENCODE_VERSION} (opencode ${pkg.upstream.tag.replace(/^v/, "")})`,
  layer: Updater.layer,
}
