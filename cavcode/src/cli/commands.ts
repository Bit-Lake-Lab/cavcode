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
    Spec.make("rm", {
      description: "Delete a downloaded model (CavChat shares the models, so it is gone there too)",
      aliases: ["remove"],
      params: {
        id: modelID(),
        force: Flag.Boolean("force").pipe(
          Flag.withAlias("f"),
          Flag.withDescription("Skip the confirmation"),
          Flag.withDefault(false),
        ),
      },
    }),
    Spec.make("use", { description: "Make a downloaded model the default", params: { id: modelID() } }),
  ],
})

export const Uninstall = Spec.make("uninstall", {
  description: "Uninstall CavCode, keeping sessions and settings unless --purge is given; models always stay",
  params: {
    purge: Flag.Boolean("purge").pipe(
      Flag.withDescription("Also delete sessions, settings and the account (the models are shared with CavChat)"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withAlias("f"),
      Flag.withDescription("Skip the confirmation"),
      Flag.withDefault(false),
    ),
  },
})

export const Login = Spec.make("login", {
  description: "Sign in with your CavChat account",
  params: {
    browser: Flag.Boolean("browser").pipe(
      Flag.withDescription("Open the sign-in page in the browser (--no-browser to only print it)"),
      Flag.withDefault(true),
    ),
  },
})

export const Logout = Spec.make("logout", { description: "Sign out of your CavChat account on this computer" })

export const Whoami = Spec.make("whoami", { description: "Show the CavChat account CavCode is signed in with" })

export const Remote = Spec.make("remote", {
  description: "Let the CavChat apps of your account follow and drive sessions on this computer",
  commands: [
    Spec.make("on", { description: "Turn remote access on" }),
    Spec.make("off", { description: "Turn remote access off and disconnect every device" }),
    Spec.make("status", { description: "Show remote access and the connected devices" }),
  ],
})

/** A root only used to collect the handlers of CavCode's commands. */
export const Ours = Spec.make("cavcode", { commands: [Login, Logout, Whoami, Models, Remote, Uninstall] })
