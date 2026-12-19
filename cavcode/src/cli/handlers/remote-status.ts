import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Remote } from "../commands"
import { command } from "../output"
import { printStatus } from "../remote"

export default Runtime.handler(
  Remote,
  command(async () => printStatus()),
)
