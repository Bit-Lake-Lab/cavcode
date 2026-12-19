import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { whoami } from "../account"
import { Whoami } from "../commands"
import { command } from "../output"

export default Runtime.handler(Whoami, command(whoami))
