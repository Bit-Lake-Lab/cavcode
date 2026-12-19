// TUI plugins added to upstream's built-in list. Hook: packages/tui/src/plugin/builtins.ts.
import { locked } from "../lock/switch"

const plugins: readonly never[] = []

export const CavcodeTui = {
  plugins: locked ? plugins : [],
}
