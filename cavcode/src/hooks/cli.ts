// CLI entry point hooks: the command tree, the version and the services CavCode replaces.
// Hook: packages/cli/src/index.ts (FORK.md §2, H5).
import "./env"
import { Command } from "effect/cli"
import { Effect, Layer } from "effect"
import type { Runtime } from "../../../packages/cli/src/framework/runtime"
import type { Spec } from "../../../packages/cli/src/framework/spec"
import { Brand } from "../brand"
import { requireAccount } from "../cli/account"
import { Handlers as OurHandlers } from "../cli/handlers"
import { problem } from "../cli/output"
import { Ours } from "../cli/commands"
import { locked } from "../lock/switch"
import { prepareService } from "../service-port"
import { CavcodeUpdater } from "../updater"
import { Updater } from "../../../packages/cli/src/services/updater"

type Handlers = ReturnType<typeof Runtime.handlers>

/** Upstream commands CavCode keeps, in upstream order. Commands a new upstream release adds stay out until reviewed. */
export const keptCommands = [
  "upgrade",
  "acp",
  "api",
  "debug",
  "mcp",
  "stats",
  "mini",
  "run",
  "session",
  "service",
  "reload",
  "serve",
]
/** Upstream commands CavCode replaces with its own, at the same place. */
/** Upstream commands CavCode leaves out on purpose (reviewed); anything else new is reported by check-plugins. */
export const droppedCommands = ["login", "plugin", "machine", "pair", "web", "export", "import", "github", "pr"]

export const replacedCommands: Record<string, readonly string[]> = {
  uninstall: ["uninstall"],
  auth: ["login", "logout", "whoami"],
  models: ["models", "remote"],
}

function tree<Root extends Spec.Any>(root: Root) {
  const ours = Ours.commands as Record<string, Spec.Any>
  const commands: Record<string, Spec.Any> = {}
  for (const [name, node] of Object.entries(root.commands as Record<string, Spec.Any>)) {
    if (keptCommands.includes(name)) commands[name] = node
    for (const own of replacedCommands[name] ?? []) if (ours[own]) commands[own] = ours[own]
  }
  for (const [name, node] of Object.entries(ours)) commands[name] ??= node
  const spec = root.spec.pipe(
    Command.withDescription(`${Brand.name}: a coding agent that runs on your computer, built on opencode`),
  )
  return { ...root, spec, commands } as unknown as Root
}

/** Wraps a command so it first checks that an account is signed in. */
function signedIn(load: Handlers[number]["load"]): Handlers[number]["load"] {
  return async () => {
    const module = await load()
    return {
      default: (input: unknown) =>
        Effect.suspend(() => {
          try {
            requireAccount()
          } catch (error) {
            problem(error instanceof Error ? error.message : String(error))
            return Effect.void
          }
          return module.default(input)
        }),
    }
  }
}

export const CavcodeCli = {
  commands: <Root extends Spec.Any>(root: Root, handlers: Handlers): readonly [Root, Handlers] => {
    if (!locked) return [root, handlers]
    const next = tree(root)
    const run = (root.commands as Record<string, Spec.Any>).run?.spec
    return [
      next,
      [
        ...handlers.map((handler) => {
          if (handler.spec === root.spec) return { ...handler, spec: next.spec }
          if (handler.spec === run) return { ...handler, load: signedIn(handler.load) }
          return handler
        }),
        ...OurHandlers,
      ],
    ]
  },
  version: `${Brand.version} (opencode ${Brand.opencode})`,
  layer: Layer.effectDiscard(prepareService).pipe(Layer.provideMerge(locked ? CavcodeUpdater.layer : Updater.layer)),
}
