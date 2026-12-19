import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Remote } from "../commands"
import { command, line } from "../output"
import { setEnabled, waitFor } from "../remote"

export default Runtime.handler(
  Remote.commands.off,
  command(async () => {
    setEnabled(false)
    await waitFor((status) => !status || status.state === "off", 10_000)
    line("Remote access is off. Connected devices were disconnected.")
  }),
)
