// Builds the ticket from what the person wrote, the details and the identity, checks it against the support desk's
// limits, and describes it: the same description backs the confirmation, `--dry-run` and the interface's dialog.
import {
  type Details,
  type Draft,
  type Identity,
  isReportType,
  Limits,
  type Report,
  type Reporter,
  ReportTypeLabels,
  ReportTypes,
  SupportError,
  type TicketBody,
} from "./types"

const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function logHeading(lines: number) {
  return `--- Log: last ${lines} line${lines === 1 ? "" : "s"} of CavCode's log (home folder as ~, secrets redacted) ---`
}

/**
 * The description: the message, then the log under its heading. The log gives way first: when both do not fit, its
 * oldest lines are dropped, and the whole log when not even one fits. `logLines` says how many lines made it.
 */
export function describe(message: string, log?: string) {
  const text = message.trim()
  const lines = log?.trim() ? log.split("\n") : []
  while (lines.length) {
    const section = `\n\n${logHeading(lines.length)}\n${lines.join("\n")}`
    if (text.length + section.length <= Limits.description) return { text: text + section, logLines: lines.length }
    lines.shift()
  }
  return { text, logLines: 0 }
}

export function checkTitle(title: string) {
  const value = title.replace(/\s+/g, " ").trim()
  if (!value) throw new SupportError("invalid", "Give the report a title.", { field: "title" })
  if (value.length > Limits.subject)
    throw new SupportError(
      "invalid",
      `The title is ${value.length} characters long; it can have at most ${Limits.subject}.`,
      { field: "title" },
    )
  return value
}

export function checkMessage(message: string) {
  const value = message.trim()
  if (!value) throw new SupportError("invalid", "Describe the issue.", { field: "message" })
  if (value.length > Limits.description)
    throw new SupportError(
      "invalid",
      `The description is ${value.length} characters long; it can have at most ${Limits.description}.`,
      { field: "message" },
    )
  return value
}

export function checkName(name: string) {
  const value = name.replace(/\s+/g, " ").trim()
  if (!value) throw new SupportError("invalid", "Give your name, so the reply can address you.", { field: "name" })
  if (value.length > Limits.name)
    throw new SupportError("invalid", `The name can have at most ${Limits.name} characters.`, { field: "name" })
  return value
}

export function checkEmail(address: string) {
  const value = address.trim()
  if (!value) throw new SupportError("invalid", "Give your email address: the reply goes there.", { field: "email" })
  if (value.length > Limits.email || !email.test(value))
    throw new SupportError("invalid", `${value} is not an email address.`, { field: "email" })
  return value
}

export function checkReporter(reporter: Reporter): Reporter {
  return {
    name: checkName(reporter.name),
    email: checkEmail(reporter.email),
    ...(reporter.locale ? { locale: reporter.locale } : {}),
  }
}

/** Checks everything and returns exactly what goes over the wire. */
export function build(draft: Draft, details: Details, identity: Identity): Report {
  if (!isReportType(draft.type))
    throw new SupportError("invalid", `The type must be one of ${ReportTypes.join(", ")}.`, { field: "type" })
  const images = draft.images ?? []
  if (images.length > Limits.images)
    throw new SupportError("invalid", `A report can carry at most ${Limits.images} images.`, { field: "images" })
  const reporter = checkReporter(identity.reporter)
  const metadata: Record<string, string> = {}
  for (const [key, value] of Object.entries(details.metadata).slice(0, Limits.metadataEntries))
    metadata[key.slice(0, Limits.metadataKey)] = value.slice(0, Limits.metadataValue)
  const message = checkMessage(draft.message)
  const description = describe(message, draft.log)
  const body: TicketBody = {
    subject: checkTitle(draft.title),
    description: description.text,
    category: draft.type,
    reporter: { name: reporter.name, email: reporter.email },
    locale: reporter.locale ?? "en",
    context: {
      appVersion: details.appVersion.slice(0, Limits.appVersion),
      userAgent: details.userAgent.slice(0, Limits.userAgent),
      metadata,
    },
  }
  return {
    body,
    images,
    identity: { ...identity, reporter },
    message,
    ...(description.logLines
      ? { log: { lines: description.logLines, chars: description.text.length - message.length } }
      : {}),
  }
}

/** Who the desk will see as the reporter, in words. */
export function reporterLine(identity: Identity) {
  const who = `${identity.reporter.name} <${identity.reporter.email}>`
  return identity.kind === "account" ? `${who}, your CavCode account` : `${who}, not signed in`
}

/**
 * The report in words: everything that is sent. The log, when there is one, is summed up in one line unless
 * `log: "full"`; `--dry-run` prints it whole.
 */
export function preview(report: Report, options: { readonly log?: "summary" | "full" } = {}): string[] {
  const { body } = report
  const lines = [
    `Type:        ${ReportTypeLabels[body.category].title}`,
    `Title:       ${body.subject}`,
    `Reporter:    ${reporterLine(report.identity)}`,
  ]
  if (report.images.length)
    lines.push(
      `Images:      ${report.images.map((image) => `${image.name} (${Math.ceil(image.bytes.length / 1024)} KB)`).join(", ")}`,
    )
  const text = options.log === "full" || !report.log ? body.description : report.message
  lines.push("Description:", ...text.split("\n").map((line) => `  ${line}`))
  if (report.log && options.log !== "full")
    lines.push(
      `Log:         the last ${report.log.lines} lines of CavCode's log, ${report.log.chars} characters, redacted (--dry-run prints them)`,
    )
  lines.push("Details:")
  const width = Math.max(...Object.keys(body.context.metadata).map((key) => key.length), "user agent".length)
  for (const [key, value] of Object.entries(body.context.metadata)) lines.push(`  ${key.padEnd(width)}  ${value}`)
  lines.push(`  ${"user agent".padEnd(width)}  ${body.context.userAgent}`)
  return lines
}
