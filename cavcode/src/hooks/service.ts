// Runs once in the background service after its server listens. Hook: packages/cli/src/server-process.ts.
import { Effect } from "effect"

export const CavcodeService = {
  start: (_input: { readonly password: string; readonly address: unknown }) => Effect.void,
}
