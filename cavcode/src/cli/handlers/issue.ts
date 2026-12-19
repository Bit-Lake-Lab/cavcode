import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Issue } from "../commands"
import { issue } from "../issue"
import { command } from "../output"

export default Runtime.handler(Issue, command(issue))
