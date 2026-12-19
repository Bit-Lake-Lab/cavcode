import { Cause, Effect } from "effect"
import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { ServerConnection } from "../../../../packages/cli/src/services/server-connection"
import { Remote } from "../commands"
import { problem } from "../output"
import { printStatus, requireSignedIn, setEnabled, waitFor } from "../remote"

export default Runtime.handler(
  Remote.commands.on,
  Effect.fn("cavcode.remote.on")(function* () {
    try {
      requireSignedIn()
      if (process.env.CAVCODE_REMOTE === "0") throw new Error("CAVCODE_REMOTE=0 is set, which keeps remote access off")
    } catch (error) {
      return problem(error instanceof Error ? error.message : String(error))
    }
    setEnabled(true)
    // The background service hosts remote access; start it if it is not running.
    const started = yield* ServerConnection.resolve({ mismatch: "ignore" }).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          problem(
            `Remote access is on, but the background service did not start: ${Cause.pretty(cause).split("\n")[0]}`,
          )
          return false
        }),
      ),
    )
    if (!started) return
    yield* Effect.promise(() =>
      waitFor(
        (status) => status?.state === "connected" || status?.state === "signed_out" || status?.state === "error",
        20_000,
      ),
    )
    printStatus()
  }),
)
