// The editor connection of the interface (FORK.md §3.5). Hook: packages/tui/src/editor.ts.
import { locked } from "../lock/switch"

export const CavcodeEditor = {
  /** Upstream finds the editor through Claude Code's lock files in ~/.claude/ide. CavCode never reads Claude Code's files. */
  connection: <T>(upstream: (directory: string) => T | undefined) =>
    locked ? (_directory: string): T | undefined => undefined : upstream,
}
