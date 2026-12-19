import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Models } from "../commands"
import { remove } from "../models"
import { command } from "../output"

export default Runtime.handler(Models.commands.rm, command(remove))
