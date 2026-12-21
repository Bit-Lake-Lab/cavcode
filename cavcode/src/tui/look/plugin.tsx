// CavCode's look as a TUI plugin (FORK.md §5.1): it registers /context (also /tokens and /cost) and keeps its plugin
// context for the parts of the look that upstream's hooks render (host.ts).
import { Plugin } from "@opencode/plugin/tui"
import { showContext } from "./context"
import { setHost } from "./host"

export default Plugin.define({
  id: "cavcode.look",
  setup(context) {
    setHost(context)
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "cavcode.context",
              title: "Context and tokens",
              description: "How full the context is, the session's tokens, cache and speed",
              group: "CavCode",
              slash: { name: "context", aliases: ["tokens", "cost"] },
              palette: true,
              run: () => showContext(context),
            },
          ],
        }))
        return null
      },
    })
  },
})
