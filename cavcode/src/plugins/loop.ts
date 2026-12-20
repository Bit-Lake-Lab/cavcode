// Stops a turn in which the model makes the same tool call over and over (FORK.md §3.5). Small local models can get
// stuck calling a tool with the same input after it fails, and nothing else ends such a turn: upstream's doom-loop
// permission is only a setting in this version. The guard counts the model's own calls per session, any tool
// (`execute` included; the calls a Code Mode program makes are not the model's), and when one repeats `limit` times in
// a row it refuses that call with a message saying why and interrupts the session, in the interface and in
// `cavcode run` alike.
import { define } from "@opencode/plugin/effect/plugin"
import { Tool } from "@opencode/schema/tool"
import { Effect } from "effect"
import type { PluginInternal } from "@opencode/core/plugin/internal"

export const Tuning = {
  /** Identical calls in a row that end the turn. */
  limit: 3,
  /** How long the next model request of a stopped turn waits for the interrupt before it goes on anyway. */
  holdMs: 5_000,
}

/** The same JSON for the same input, whatever the order of its keys. */
export function signature(tool: string, input: unknown) {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted)
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
      )
    return value
  }
  return `${tool}\u0000${JSON.stringify(sorted(input)) ?? ""}`
}

/** What the model and the person read when the guard ends a turn. */
export const stoppedMessage = (tool: string, count: number) =>
  `CavCode stopped this turn: the model called ${tool} with the same input ${count} times in a row, which is a loop. ` +
  "Ask again with more detail, or use a larger model."

/** Counts identical calls in a row per session; `call` says how many in a row this one makes. */
export function counter() {
  const last = new Map<string, { readonly key: string; readonly count: number }>()
  return {
    call(sessionID: string, tool: string, input: unknown) {
      const key = signature(tool, input)
      const seen = last.get(sessionID)
      const count = seen?.key === key ? seen.count + 1 : 1
      last.set(sessionID, { key, count })
      return count
    },
    reset(sessionID: string) {
      last.delete(sessionID)
    },
  }
}

export const LoopPlugin = define({
  id: "cavcode.loop",
  effect: (ctx) =>
    Effect.gen(function* () {
      const calls = counter()
      // Sessions whose turn is being stopped, until the interrupt has landed.
      const stopping = new Set<string>()
      yield* ctx.tool.hook("execute.before", (event) =>
        Effect.gen(function* () {
          if (event.codemode) return
          const count = calls.call(event.sessionID, event.tool, event.input)
          if (count < Tuning.limit) return
          calls.reset(event.sessionID)
          stopping.add(event.sessionID)
          // Once this call has failed, so the refusal is recorded before the turn ends.
          yield* Effect.forkDetach(
            ctx.session.interrupt({ sessionID: event.sessionID }).pipe(
              Effect.delay("50 millis"),
              Effect.ignore,
              Effect.ensuring(Effect.sync(() => stopping.delete(event.sessionID))),
            ),
          )
          return yield* Effect.fail(new Tool.Error({ message: stoppedMessage(event.tool, count) }))
        }),
      )
      // The refusal can reach the session before the interrupt does, and the session then asks the model again. That
      // request waits here, so the interrupt ends the turn before the model is asked; if none comes, it goes on.
      yield* ctx.session.hook("context", (event) =>
        stopping.has(event.sessionID) ? Effect.sleep(Tuning.holdMs) : Effect.void,
      )
    }),
} satisfies PluginInternal.InternalPlugin)
