// What a shell command writes outside the project (FORK.md §3.5). Hook: packages/core/src/shell/permissions.ts.
import { locked } from "../lock/switch"
import { ShellWritten } from "../shell/written"

export const CavcodeShell = {
  /** The paths the command writes, for the shell tool to resolve like a `cd`; `undefined` when it cannot tell. */
  written: (command: string, program: string, home: string | undefined): string[] | undefined =>
    locked ? ShellWritten.written(command, program, home) : [],
  /** The request for a command whose targets cannot be told: only a rule allowing every directory settles it. */
  anywhere: { action: "external_directory", resources: ["*"], save: undefined as string[] | undefined },
}
