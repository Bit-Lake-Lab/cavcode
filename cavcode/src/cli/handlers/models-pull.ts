import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Models } from "../commands"
import { pull } from "../models"
import { command } from "../output"

export default Runtime.handler(Models.commands.pull, command(pull))
