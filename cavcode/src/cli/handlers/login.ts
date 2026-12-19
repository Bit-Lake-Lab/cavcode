import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { login } from "../account"
import { Login } from "../commands"
import { command } from "../output"

export default Runtime.handler(Login, command(login))
