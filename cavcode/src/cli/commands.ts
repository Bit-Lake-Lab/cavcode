// CavCode's own commands. hooks/cli.ts puts them into upstream's command tree.
import { Argument, Flag } from "effect/cli"
import { Spec } from "../../../packages/cli/src/framework/spec"

const modelID = () => Argument.String("id").pipe(Argument.withDescription("Model id, as `cavcode models` lists it"))
const listParams = () => ({
  json: Flag.Boolean("json").pipe(Flag.withDescription("Print JSON"), Flag.withDefault(false)),
  all: Flag.Boolean("all").pipe(
    Flag.withDescription("Also list models that need more memory than this computer has"),
    Flag.withDefault(false),
  ),
})

export const Models = Spec.make("models", {
  description: "List, download and choose the models that run on this computer",
  params: listParams(),
  commands: [
    Spec.make("list", { description: "List the models", params: listParams() }),
    Spec.make("pull", { description: "Download a model", params: { id: modelID() } }),
    Spec.make("rm", { description: "Delete a downloaded model", aliases: ["remove"], params: { id: modelID() } }),
    Spec.make("use", { description: "Make a downloaded model the default", params: { id: modelID() } }),
  ],
})

export const Uninstall = Spec.make("uninstall", {
  description: "Uninstall CavCode, keeping sessions, settings and models unless --purge is given",
  params: {
    purge: Flag.Boolean("purge").pipe(
      Flag.withDescription("Also delete sessions, settings, the account and the downloaded models"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Skip the confirmation"),
      Flag.withDefault(false),
    ),
  },
})

/** A root only used to collect the handlers of CavCode's commands. */
export const Ours = Spec.make("cavcode", { commands: [Models, Uninstall] })
