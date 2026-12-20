// Built-in server plugins: upstream's list goes through CavCode's allowlist and CavCode's own are added.
// Hook: packages/core/src/plugin/internal.ts, PluginInternal.list(). FORK.md §3.1.
import type { PluginInternal } from "@opencode/core/plugin/internal"
import { keep } from "../lock/plugins"
import { locked } from "../lock/switch"
import { LockPlugin } from "../plugins/lock"
import { LoopPlugin } from "../plugins/loop"
import { PathsPlugin } from "../plugins/paths"
import { ProviderPlugin } from "../plugins/provider"
import { SkillsPlugin } from "../plugins/skills"

type Builtin = PluginInternal.InternalPlugin

function filter(upstream: readonly Builtin[]) {
  const result = upstream.filter((plugin) => keep(plugin.id))
  if (process.env.CAVCODE_DEBUG_PLUGINS)
    process.stderr.write(
      `cavcode plugins: kept ${result.map((plugin) => plugin.id).join(",")}; dropped ${upstream
        .filter((plugin) => !keep(plugin.id))
        .map((plugin) => plugin.id)
        .join(",")}\n`,
    )
  return result
}

export const CavcodePlugins = {
  pre: (upstream: readonly Builtin[]): readonly Builtin[] =>
    locked ? [LockPlugin, ...filter(upstream), ProviderPlugin, SkillsPlugin, LoopPlugin, PathsPlugin] : upstream,
  post: (upstream: readonly Builtin[]): readonly Builtin[] => (locked ? filter(upstream) : upstream),
}
