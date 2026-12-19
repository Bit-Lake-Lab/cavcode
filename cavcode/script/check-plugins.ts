#!/usr/bin/env bun
// Upstream built-in plugin IDs and CLI commands that CavCode has not reviewed: a new plugin stays dropped and a new
// command stays hidden until someone adds it to the allowlists (FORK.md §3.1). Prints them; exits 1 when there are any,
// unless --report.
import { $ } from "bun"
import { root } from "./locks"
import { dropped, kept } from "../src/lock/plugins"
import { droppedCommands, keptCommands, replacedCommands } from "../src/hooks/cli"

const sources =
  await $`git -C ${root} grep -h -o -E "id: \"opencode\\.[a-z0-9.:_-]+\"" -- packages/core/src packages/cli/src packages/server/src`
    .nothrow()
    .text()
const ids = [...new Set([...sources.matchAll(/"(opencode\.[^"]+)"/g)].map((match) => match[1]!))].sort()
const reviewed = (id: string) =>
  kept.has(id) ||
  [...kept].some((entry) => entry.endsWith(".") && id.startsWith(entry)) ||
  dropped.some((pattern) => pattern.test(id))
const newPlugins = ids.filter((id) => !reviewed(id))

const { Commands } = await import("../../packages/cli/src/commands/commands")
const names = Object.keys(Commands.commands as Record<string, unknown>)
const known = new Set([...keptCommands, ...Object.keys(replacedCommands), ...droppedCommands])
const newCommands = names.filter((name) => !known.has(name))

for (const id of newPlugins)
  console.log(`check-plugins: new upstream plugin ${id} (dropped until reviewed in cavcode/src/lock/plugins.ts)`)
for (const name of newCommands)
  console.log(`check-plugins: upstream command "${name}" is not exposed (review in cavcode/src/hooks/cli.ts)`)
if (!newPlugins.length && !newCommands.length)
  console.log(`check-plugins: ${ids.length} upstream plugin IDs and ${names.length} commands, all reviewed`)
if ((newPlugins.length || newCommands.length) && !process.argv.includes("--report")) process.exit(1)
