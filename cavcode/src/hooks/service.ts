// Runs in the background service once its server listens: the account heartbeat and, when turned on, the remote host.
// Hook: packages/cli/src/server-process.ts (FORK.md §2, H6).
import { Effect } from "effect"
import { locked } from "../lock/switch"
import { heartbeats } from "../service/heartbeat"
import { supervise } from "../service/remote"

export interface ServiceInput {
  readonly password: string
  /** The server's bound address (effect's NetAddress); loopback requests reach it at its port. */
  readonly address: unknown
}

function background(name: string, run: (signal: AbortSignal) => Promise<void>) {
  return Effect.forkScoped(
    Effect.promise((signal) =>
      run(signal).catch((error) => {
        if (!signal.aborted) console.error(`cavcode ${name} stopped:`, error)
      }),
    ),
  )
}

const log = (message: string) => console.error(`cavcode: ${message}`)

function port(address: unknown) {
  const value = (address as { port?: unknown } | undefined)?.port
  return typeof value === "number" ? value : undefined
}

export const CavcodeService = {
  start: (input: ServiceInput) =>
    Effect.gen(function* () {
      if (!locked) return
      yield* background("heartbeat", (signal) => heartbeats(signal, log))
      const listening = port(input.address)
      if (listening === undefined) return log("remote access unavailable: the service has no TCP port")
      yield* background("remote", (signal) => supervise({ port: listening, password: input.password }, signal, log))
    }),
}
