// CavCode's own commands. hooks/cli.ts puts them into upstream's command tree.
import { Argument, Flag } from "effect/cli"
import { Spec } from "../../../packages/cli/src/framework/spec"
import { ReportTypes } from "../support/types"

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
    Spec.make("pull", {
      description: "Install a model, or go on with an install that stopped (it resumes where it stopped)",
      params: {
        id: Argument.String("id").pipe(
          Argument.withDescription(
            "Model id, as `cavcode models` lists it, or a link: a model on GitHub, Hugging Face or Ollama, or a .gguf file's address",
          ),
        ),
        file: Flag.String("file").pipe(
          Flag.withDescription("With a link that holds several models: the file to install"),
          Flag.optional,
        ),
      },
    }),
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
    Spec.make("license", {
      description: "Show a model's licence, as its publisher gives it",
      aliases: ["licence"],
      params: { id: modelID() },
    }),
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
    Spec.make("on", {
      description: "Turn remote access on",
      params: {
        direct: Flag.Boolean("direct").pipe(
          Flag.withDescription(
            "Let the apps on this network connect directly to this computer (on by default; --no-direct keeps them on the relay)",
          ),
          Flag.optional,
        ),
        local: Flag.Boolean("local").pipe(
          Flag.withDescription(
            "Let the apps on this network find this computer and use it without the relay (on by default; --no-local turns it off)",
          ),
          Flag.optional,
        ),
      },
    }),
    Spec.make("off", { description: "Turn remote access off and disconnect every device" }),
    Spec.make("status", { description: "Show remote access and the connected devices" }),
    Spec.make("firewall", {
      description:
        "On Windows, let the apps on this network through Windows Firewall to CavCode (asks for administrator rights)",
      params: {
        public: Flag.Boolean("public").pipe(
          Flag.withDescription(
            "Also on networks Windows calls Public, where other people on the network can then reach the ports too",
          ),
          Flag.withDefault(false),
        ),
        remove: Flag.Boolean("remove").pipe(
          Flag.withDescription("Remove CavCode's firewall rules"),
          Flag.withDefault(false),
        ),
      },
    }),
  ],
})

export const Issue = Spec.make("issue", {
  description: "Report a bug, a problem or an idea to Bit Lake Lab Support",
  params: {
    type: Flag.Literals("type", ReportTypes).pipe(
      Flag.withAlias("t"),
      Flag.withDescription("The kind of report (default: bug)"),
      Flag.optional,
    ),
    title: Flag.String("title").pipe(Flag.withDescription("A short summary, at most 160 characters"), Flag.optional),
    message: Flag.String("message").pipe(
      Flag.withAlias("m"),
      Flag.withDescription("What happened, what you expected, how to reproduce it"),
      Flag.optional,
    ),
    messageFile: Flag.String("message-file").pipe(
      Flag.withDescription("Read the description from a file, or from standard input with -"),
      Flag.optional,
    ),
    image: Flag.String("image").pipe(
      Flag.withDescription("Attach a PNG, JPEG or WebP image of at most 2 MB (repeat for up to 5)"),
      Flag.atLeast(0),
    ),
    log: Flag.Boolean("log").pipe(
      Flag.withDescription("Attach the last 200 lines of CavCode's log (home folder as ~, secrets redacted)"),
      Flag.withDefault(false),
    ),
    name: Flag.String("name").pipe(Flag.withDescription("Your name, when you are not signed in"), Flag.optional),
    email: Flag.String("email").pipe(
      Flag.withDescription("Your email address for the reply, when you are not signed in"),
      Flag.optional,
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print exactly what would be sent, and send nothing"),
      Flag.withDefault(false),
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withAlias("y"),
      Flag.withDescription("Send without asking for confirmation"),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print JSON; asks nothing, so it needs --title, --message and --yes (or --dry-run)"),
      Flag.withDefault(false),
    ),
  },
})

/** A root only used to collect the handlers of CavCode's commands. */
export const Ours = Spec.make("cavcode", { commands: [Login, Logout, Whoami, Models, Remote, Issue, Uninstall] })
