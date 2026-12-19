import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { logout } from "../account"
import { Logout } from "../commands"
import { command } from "../output"

export default Runtime.handler(Logout, command(logout))
