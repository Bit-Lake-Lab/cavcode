import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Uninstall } from "../commands"
import { command } from "../output"
import { uninstall } from "../uninstall"

export default Runtime.handler(Uninstall, command(uninstall))
