// /issue (and /issue <title>): reports a bug, a problem or an idea to Bit Lake Lab Support from the interface. One
// dialog holds the whole report: its type, title and description, the toggle that adds recent log lines, and every
// detail that goes with it. Sending shows the ticket number and its private link in a toast; a refusal shows inline.
import { Plugin } from "@opencode/plugin/tui"
import {
  checkEmail,
  checkMessage,
  checkName,
  checkTitle,
  type Identity,
  Limits,
  type ReportType,
  ReportTypeLabels,
  ReportTypes,
  Support,
  SupportError,
  SupportIdentity,
} from "../support"
import { account } from "./state"

interface Form {
  type: ReportType
  title: string
  message: string
  log: boolean
  name: string
  email: string
  /** Why the last step failed, shown at the top of the dialog; `field` is the row to fix, if one is to blame. */
  error?: { readonly message: string; readonly field?: string }
}

/** The report being written; kept until it is sent, so Esc and a second /issue lose nothing. */
let form: Form | undefined
let sending = false

const blank = (): Form => ({ type: "bug", title: "", message: "", log: false, name: "", email: "" })

const short = (text: string, max = 48) => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? line.slice(0, max - 1) + "…" : line
}

function model(context: Plugin.Context) {
  const current = context.ui.model.current()
  if (!current) return undefined
  return current.providerID === "cavs" ? current.modelID : `${current.providerID}/${current.modelID}`
}

const fields = new Set(["title", "message", "name", "email"])

/** Keeps an error for the dialog, with the row it points at when it is about one field. */
function fail(state: Form, error: unknown) {
  const field = error instanceof SupportError ? error.options.field : undefined
  state.error = {
    message: error instanceof Error ? error.message : String(error),
    ...(field && fields.has(field) ? { field } : {}),
  }
}

/** Runs a check; its message becomes the form's inline error. */
function valid(state: Form, check: () => unknown) {
  try {
    check()
    return true
  } catch (error) {
    fail(state, error)
    return false
  }
}

/** Field names padded to one width, so their values line up. */
const label = (text: string, width = 26) => text.padEnd(width)

function options(context: Plugin.Context, state: Form) {
  const profile = account()
  const details = Support.details({ source: "tui", signedIn: !!profile?.email, model: model(context) })
  const report = "Report"
  const width = Math.max(...Object.keys(details.metadata).map((key) => key.length)) + 2
  return [
    ...(state.error ? [{ title: `⚠ ${state.error.message}`, value: "error", category: "Not sent" }] : []),
    { title: label("Type"), value: "type", description: ReportTypeLabels[state.type].title, category: report },
    {
      title: label("Title"),
      value: "title",
      description: state.title ? short(state.title) : "required",
      category: report,
    },
    {
      title: label("Description"),
      value: "message",
      description: state.message ? short(state.message) : "required",
      category: report,
    },
    {
      title: label("Include recent log lines"),
      value: "log",
      description: state.log ? `on: the last ${Limits.logLines} lines, home folder as ~, secrets redacted` : "off",
      category: report,
    },
    ...(profile?.email
      ? [{ title: label("From"), value: "from", description: `${profile.email} (your account)`, category: report }]
      : [
          {
            title: label("Your name"),
            value: "name",
            description: state.name || "required: not signed in",
            category: report,
          },
          {
            title: label("Your email"),
            value: "email",
            description: state.email || "required: the reply goes there",
            category: report,
          },
        ]),
    { title: "Send report", value: "send", description: "to Bit Lake Lab Support", category: "Send" },
    ...Object.entries(details.metadata).map(([key, value]) => ({
      title: key.padEnd(width),
      value: `detail:${key}`,
      description: value,
      category: "Details sent with the report",
    })),
  ]
}

async function edit(context: Plugin.Context, state: Form, field: string) {
  const prompt = (title: string, value: string, placeholder: string, description?: string) =>
    context.ui.dialog.prompt({ title, value, placeholder, description })
  if (field === "type") {
    const type = await context.ui.dialog.select<ReportType>({
      title: "What do you want to report?",
      current: state.type,
      options: ReportTypes.map((value) => ({
        title: ReportTypeLabels[value].title,
        value,
        description: ReportTypeLabels[value].hint,
      })),
    })
    if (type) state.type = type
  }
  if (field === "title") {
    const title = await prompt("Title", state.title, "A short summary", `At most ${Limits.subject} characters`)
    if (title !== undefined && valid(state, () => checkTitle(title))) state.title = title.trim()
  }
  if (field === "message") {
    const text = await prompt(
      "Description",
      state.message,
      "What happened, what you expected, how to reproduce it",
      "No prompts, code or file paths are added: only what you write here and the details listed below.",
    )
    if (text !== undefined && valid(state, () => checkMessage(text))) state.message = text.trim()
  }
  if (field === "log") state.log = !state.log
  if (field === "name") {
    const name = await prompt("Your name", state.name, "So the reply can address you")
    if (name !== undefined && valid(state, () => checkName(name))) state.name = name.trim()
  }
  if (field === "email") {
    const email = await prompt("Your email", state.email, "you@example.com", "The reply to your report goes there.")
    if (email !== undefined && valid(state, () => checkEmail(email))) state.email = email.trim()
  }
}

function Sending(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text fg={theme.text.base}>Report an issue</text>
      <text fg={theme.text.muted}>Sending your report to Bit Lake Lab Support…</text>
    </box>
  )
}

/** Sends the report. True when it was sent; on a refusal the form keeps the reason to show it. */
async function send(context: Plugin.Context, state: Form) {
  if (sending) return false
  if (!valid(state, () => (checkTitle(state.title), checkMessage(state.message)))) return false
  let identity: Identity | undefined = await SupportIdentity.account()
  if (!identity) {
    if (!valid(state, () => (checkName(state.name), checkEmail(state.email)))) return false
    identity = SupportIdentity.anonymous({ name: state.name, email: state.email })
  }
  const log = state.log ? Support.logExcerpt()?.text : undefined
  const details = Support.details({ source: "tui", signedIn: identity.kind === "account", model: model(context) })
  let report
  try {
    report = Support.build({ type: state.type, title: state.title, message: state.message, log }, details, identity)
  } catch (error) {
    fail(state, error)
    return false
  }
  sending = true
  // Esc closes the "Sending" dialog without stopping the report; its result then comes as a toast only.
  let closed = false
  let settled = false
  context.ui.dialog.show(
    () => <Sending context={context} />,
    () => {
      if (!settled) closed = true
    },
  )
  const settle = () => {
    settled = true
    sending = false
    if (!closed) context.ui.dialog.clear()
  }
  try {
    // Told on the toast that reports the ticket, so it is not replaced before it is read.
    let unverified = false
    const receipt = await Support.submit(report, {
      onUnverified: () => {
        unverified = true
      },
    })
    settle()
    form = undefined
    const follow = receipt.link
      ? `Follow it (private link): ${receipt.link}`
      : `Bit Lake Lab Support will reply to ${identity.reporter.email}.`
    context.ui.toast.show({
      variant: unverified ? "warning" : "success",
      title: `Report sent · ticket ${receipt.reference}`,
      message: unverified ? `${follow}\n${Support.unverifiedMessage}` : follow,
      duration: unverified ? 30_000 : 20_000,
    })
    return true
  } catch (error) {
    settle()
    fail(state, error)
    if (closed) context.ui.toast.show({ variant: "error", title: "Report not sent", message: state.error!.message })
    return closed
  }
}

export async function report(context: Plugin.Context, title?: string) {
  if (!Support.available()) {
    await context.ui.dialog.alert({ title: "Report an issue", message: Support.unavailableMessage })
    return
  }
  const state = (form ??= blank())
  if (title?.trim()) state.title = title.trim().slice(0, Limits.subject)
  let focus = state.title ? (state.message ? "send" : "message") : "title"
  for (;;) {
    const chosen = context.ui.dialog.select<string>({
      title: "Report an issue to Bit Lake Lab Support",
      placeholder: "Search",
      options: options(context, state),
      current: focus,
    })
    // Room for the values and an error message on one line each.
    context.ui.dialog.set({ size: "large" })
    const choice = await chosen
    if (choice === undefined) return
    focus = choice
    if (choice === "send") {
      if (await send(context, state)) return
      // A field to fix gets the cursor; any other refusal shows at the top, where the list starts.
      focus = state.error?.field ?? "error"
      continue
    }
    if (choice === "error" || choice === "from" || choice.startsWith("detail:")) continue
    state.error = undefined
    await edit(context, state, choice)
    if (state.error) focus = "error"
    else if (choice === "title" && !state.message) focus = "message"
  }
}

export default Plugin.define({
  id: "cavcode.issue",
  setup(context) {
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "cavcode.issue",
              title: "Report an issue",
              description: "Send a bug, a problem or an idea to Bit Lake Lab Support",
              group: "CavCode",
              slash: { name: "issue", aliases: ["report"], arguments: true },
              palette: true,
              run: (input) => void report(context, input),
            },
          ],
        }))
        return null
      },
    })
  },
})
