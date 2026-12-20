import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Models } from "../commands"
import { license } from "../models"
import { command } from "../output"

export default Runtime.handler(Models.commands.license, command(license))
