// `cavcode issue`: reports a bug, a problem or an idea to Bit Lake Lab Support. It asks for what is missing when it
// runs in a terminal, shows everything that will be sent and asks before sending; `--yes`, `--dry-run` and `--json`
// make it scriptable. Signed out it still works: the report is anonymous, with the name and email given.
import { confirm, isCancel, select, text } from "@clack/prompts"
import { Option } from "effect"
import fs from "fs"
import { Settings } from "../settings"
import {
  checkEmail,
  checkMessage,
  checkName,
  checkTitle,
  type Identity,
  isReportType,
  type ReportType,
  ReportTypeLabels,
  ReportTypes,
  Support,
  SupportError,
  SupportIdentity,
} from "../support"
import { line, style } from "./output"

export interface IssueInput {
  readonly type: Option.Option<ReportType>
  readonly title: Option.Option<string>
  readonly message: Option.Option<string>
  readonly messageFile: Option.Option<string>
  readonly image: readonly string[]
  readonly log: boolean
  readonly name: Option.Option<string>
  readonly email: Option.Option<string>
  readonly dryRun: boolean
  readonly yes: boolean
  readonly json: boolean
}

class Cancelled extends Error {}

/** A prompt's answer, or Cancelled when the person pressed Esc or Ctrl-C. */
function answer<T>(value: T | symbol): T {
  if (isCancel(value)) throw new Cancelled()
  return value as T
}

/** clack's `validate` from one of the support module's checks. */
const validating = (check: (value: string) => unknown) => (value: string | undefined) => {
  try {
    check(value ?? "")
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

async function readMessage(input: IssueInput) {
  const given = Option.getOrUndefined(input.message)
  const file = Option.getOrUndefined(input.messageFile)
  if (given !== undefined && file !== undefined) throw new Error("Use --message or --message-file, not both.")
  if (file === undefined) return given
  if (file === "-") return await Bun.stdin.text()
  try {
    return fs.readFileSync(file, "utf8")
  } catch (error) {
    throw new Error(`Cannot read ${file}: ${(error as Error).message}`)
  }
}

async function who(input: IssueInput, interactive: boolean): Promise<Identity> {
  const name = Option.getOrUndefined(input.name)
  const email = Option.getOrUndefined(input.email)
  const account = await SupportIdentity.account(input.dryRun ? SupportIdentity.stored : undefined)
  if (account) {
    if ((name || email) && !input.json)
      line(style.dim(`Reporting as your account ${account.reporter.email}; --name and --email are not used.`))
    return account
  }
  if (!interactive && (!name || !email))
    throw new SupportError(
      "invalid",
      "Not signed in: give --name and --email so the reply can reach you, or sign in with: cavcode login",
      { field: name ? "email" : "name" },
    )
  if (name !== undefined) checkName(name)
  if (email !== undefined) checkEmail(email)
  if (!name || !email) line(style.dim("You are not signed in: the reply goes to the email address you give."))
  const reporter = {
    name: name ?? answer(await text({ message: "Your name", validate: validating(checkName) })),
    email:
      email ??
      answer(await text({ message: "Your email address (the reply goes there)", validate: validating(checkEmail) })),
  }
  return SupportIdentity.anonymous(reporter)
}

export async function issue(input: IssueInput) {
  try {
    await run(input)
  } catch (error) {
    if (error instanceof Cancelled) return line("Cancelled. Nothing was sent.")
    if (!input.json) throw error
    const code = error instanceof SupportError ? error.code : "error"
    line(JSON.stringify({ error: { code, message: error instanceof Error ? error.message : String(error) } }, null, 2))
    process.exitCode = 1
  }
}

async function run(input: IssueInput) {
  if (!Support.available()) throw new SupportError("unavailable", Support.unavailableMessage)
  const interactive = !input.json && !!process.stdin.isTTY && !!process.stdout.isTTY

  // What the person reports. Flags are checked first, so a bad one fails before any question.
  let title = Option.getOrUndefined(input.title)
  let message = await readMessage(input)
  if (title !== undefined) checkTitle(title)
  if (message !== undefined) checkMessage(message)
  const images = Support.readImages(input.image)
  if (!interactive && (title === undefined || message === undefined))
    throw new SupportError(
      "invalid",
      input.json
        ? "--json asks nothing: give --title and --message (or --message-file)."
        : "Give --title and --message (or --message-file) when there is no interactive terminal.",
      { field: title === undefined ? "title" : "message" },
    )
  let type = Option.getOrUndefined(input.type)
  if (type === undefined && interactive && (title === undefined || message === undefined))
    type = answer(
      await select<ReportType>({
        message: "What do you want to report?",
        options: ReportTypes.map((value) => ({
          value,
          label: ReportTypeLabels[value].title,
          hint: ReportTypeLabels[value].hint,
        })),
        initialValue: "bug",
      }),
    )
  if (!isReportType(type)) type = "bug"
  title ??= answer(
    await text({
      message: "Title (a short summary)",
      placeholder: "The model list is empty after an upgrade",
      validate: validating(checkTitle),
    }),
  )
  message ??= answer(
    await text({
      message: "Describe it: what happened, what you expected, how to reproduce it",
      validate: validating(checkMessage),
    }),
  )

  // Who reports, and what goes with it.
  const identity = await who(input, interactive)
  let log: string | undefined
  if (input.log) {
    log = Support.logExcerpt()?.text
    if (!log && !input.json) line(style.yellow("No CavCode log was found; the report goes without one."))
  }
  const details = Support.details({
    source: "cli",
    signedIn: identity.kind === "account",
    model: Settings.read().model,
  })
  const report = Support.build({ type, title, message, log, images }, details, identity)

  if (input.dryRun) {
    const request = Support.dryRun(report)
    if (input.json) return line(JSON.stringify({ dry_run: true, ...request }, null, 2))
    line(style.bold("Dry run: nothing is sent. This is the request cavcode issue would make:"))
    line(`${request.method} ${request.url}`)
    for (const [name, value] of Object.entries(request.headers)) line(`${name}: ${value}`)
    line()
    line(JSON.stringify(request.ticket, null, 2))
    for (const image of request.images)
      line(`+ image part "images": ${image.name} (${image.type}, ${image.bytes} bytes)`)
    return
  }

  if (!input.yes) {
    if (!interactive)
      throw new SupportError(
        "invalid",
        input.json
          ? "--json asks nothing: add --yes to send the report, or --dry-run to only print it."
          : "Use --yes to send without an interactive terminal, or --dry-run to see what would be sent.",
      )
    line(style.bold("This is what will be sent to Bit Lake Lab Support:"))
    for (const entry of Support.preview(report)) line(`  ${entry}`)
    const accepted = answer(await confirm({ message: "Send this report?", initialValue: true }))
    if (!accepted) throw new Cancelled()
  }

  const receipt = await Support.submit(report, {
    onUnverified: () => void process.stderr.write(`${style.yellow("Note:")} ${Support.unverifiedMessage}\n`),
  })
  if (input.json)
    return line(
      JSON.stringify(
        {
          reference: receipt.reference,
          number: receipt.number ?? null,
          link: receipt.link ?? null,
          id: receipt.id ?? null,
        },
        null,
        2,
      ),
    )
  line(`${style.green("Sent.")} Bit Lake Lab Support opened ticket ${style.bold(receipt.reference)}.`)
  if (receipt.link) line(`Follow it here (a private link, keep it to yourself): ${style.cyan(receipt.link)}`)
  line(style.dim(`Replies go to ${identity.reporter.email}.`))
}
