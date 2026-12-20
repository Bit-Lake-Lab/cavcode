// Says in the system prompt's environment block where relative paths start (FORK.md §3.5). Upstream's block names the
// working directory but not that the file tools resolve relative paths against it, and small local models then write
// to the filesystem root ("/hello.py"), which CavCode refuses as a path outside the project. With this line Qwen3.5 4B
// writes hello.py in the project.
import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import type { PluginInternal } from "@opencode/core/plugin/internal"

export const pathsLine = "  File tools take paths relative to the working directory, such as hello.py or src/main.py."

/** The system text with the line added to its environment block; unchanged without a block or with the line. */
export function withPathsLine(text: string) {
  if (!text.includes("<env>") || !text.includes("</env>") || text.includes(pathsLine)) return text
  return text.replace("</env>", `${pathsLine}\n</env>`)
}

export const PathsPlugin = define({
  id: "cavcode.paths",
  effect: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.session.hook("context", (event) =>
        Effect.sync(() => {
          event.system.forEach((part, index) => {
            const text = withPathsLine(part.text)
            if (text !== part.text) event.system[index] = { ...part, text }
          })
        }),
      )
    }),
} satisfies PluginInternal.InternalPlugin)
