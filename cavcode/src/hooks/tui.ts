// TUI plugins added to upstream's built-in list. Hook: packages/tui/src/plugin/builtins.ts.
import { locked } from "../lock/switch"
import Account from "../tui/account"
import Look from "../tui/look/plugin"
import Issue from "../tui/issue"
import Models from "../tui/models"
import Remote from "../tui/remote"

export const CavcodeTui = {
  plugins: locked ? [Account, Models, Remote, Issue, Look] : [],
}
