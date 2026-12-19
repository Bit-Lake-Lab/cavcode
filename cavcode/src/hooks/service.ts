// Runs in the background service once its server listens: the account heartbeat and, when turned on, the remote host.
// Hook: packages/cli/src/server-process.ts (FORK.md §2, H6).
import { Effect } from "effect"
import { locked } from "../lock/switch"
import { heartbeats } from "../service/heartbeat"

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

export const CavcodeService = {
  start: (_input: ServiceInput) =>
    locked
      ? Effect.asVoid(
          background("heartbeat", (signal) => heartbeats(signal, (message) => console.error(`cavcode: ${message}`))),
        )
      : Effect.void,
}
