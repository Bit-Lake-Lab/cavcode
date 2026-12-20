import os from "os"
import path from "path"
import { Cause, Effect, Option } from "effect"
import { Service } from "@opencode/client/effect/service"
import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { ServerConnection } from "../../../../packages/cli/src/services/server-connection"
import { Firewall } from "../../remote/firewall"
import { Remote } from "../commands"
import { problem } from "../output"
import { printStatus, requireSignedIn, setDirect, setEnabled, setLocal, waitFor } from "../remote"

export default Runtime.handler(
  Remote.commands.on,
  Effect.fn("cavcode.remote.on")(function* (input: {
    readonly direct: Option.Option<boolean>
    readonly local: Option.Option<boolean>
  }) {
    try {
      requireSignedIn()
      if (process.env.CAVCODE_REMOTE === "0") throw new Error("CAVCODE_REMOTE=0 is set, which keeps remote access off")
    } catch (error) {
      return problem(error instanceof Error ? error.message : String(error))
    }
    setEnabled(true)
    if (Option.isSome(input.direct)) setDirect(input.direct.value)
    if (Option.isSome(input.local)) setLocal(input.local.value)
    // The background service hosts remote access; start it if it is not running.
    const started = yield* ServerConnection.resolve({ mismatch: "ignore" }).pipe(
      Effect.map((resolved) => resolved.endpoint),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          problem(
            `Remote access is on, but the background service did not start: ${Cause.pretty(cause).split("\n")[0]}`,
          )
          return undefined
        }),
      ),
    )
    if (!started) return
    yield* Effect.promise(() => listProject(started))
    yield* Effect.promise(() =>
      waitFor(
        (status) => status?.state === "connected" || status?.state === "signed_out" || status?.state === "error",
        20_000,
      ),
    )
    printStatus({ firewall: yield* Effect.promise(() => Firewall.statusHints()) })
  }),
)

/**
 * The apps open sessions in the projects the service knows. Run from a project's folder, `remote on` makes the service
 * know that one too (a request bound to the folder records it), so it is offered without opening CavCode there first.
 */
async function listProject(endpoint: Parameters<typeof Service.headers>[0]) {
  const directory = process.cwd()
  if (directory === os.homedir() || directory === path.parse(directory).root) return
  const url = new URL("/api/location", endpoint.url)
  url.searchParams.set("location[directory]", directory)
  await fetch(url, { headers: Service.headers(endpoint), signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
}
