// Publishes CavCode's policy document (lock/policy.ts) and the default model chosen with `cavcode models use`.
import { define } from "@opencode/plugin/effect/plugin"
import { Duration, Effect, Schedule } from "effect"
import { Config } from "@opencode/core/config"
import type { PluginInternal } from "@opencode/core/plugin/internal"
import { document, integrationID } from "../lock/policy"
import { Paths } from "../paths"
import { Settings } from "../settings"
import { mtime } from "../util/json-file"

export const LockPlugin = define({
  id: "cavcode.lock",
  effect: Effect.fn(function* () {
    const config = yield* Config.Service
    const state = { stamp: -1, model: undefined as string | undefined }
    const publish = Effect.gen(function* () {
      const stamp = mtime(Paths.settings)
      if (stamp === state.stamp) return
      state.stamp = stamp
      const model = Settings.read().model
      if (model === state.model && state.model !== undefined) return
      state.model = model
      if (config.integration) yield* config.integration(integrationID, document(model))
    })
    yield* publish
    yield* publish.pipe(Effect.repeat(Schedule.spaced(Duration.seconds(2))), Effect.forkScoped)
  }),
} satisfies PluginInternal.InternalPlugin)
