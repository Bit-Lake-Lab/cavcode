// Reporting an issue to Bit Lake Lab Support (https://support.bitlakelab.com), the one entry point `cavcode issue` and
// the interface's `/issue` share. The steps are separate so both can show the person what will be sent first:
//
//   details()  → what describes CavCode and this computer (Details)
//   identity   → the signed-in account, or an anonymous name and email (SupportIdentity)
//   build()    → the checked ticket (Report), and preview() of it in words
//   submit()   → the 30 s guard, the POST, the receipt (ticket number and private link)
import { Brand } from "../brand"
import { SupportClient, type SendOptions } from "./client"
import { collect, type DetailsInput } from "./details"
import { SupportGuard } from "./guard"
import { readImages } from "./images"
import { logExcerpt } from "./redact"
import { build, preview, reporterLine } from "./report"
import { SupportIdentity } from "./identity"
import { type Receipt, type Report, SupportError } from "./types"

export { SupportError, Limits, ReportTypes, ReportTypeLabels, isReportType } from "./types"
export type { Details, Draft, Identity, Receipt, Report, ReportImage, ReportType, Source } from "./types"
export { SupportIdentity }
export { checkEmail, checkMessage, checkName, checkReporter, checkTitle, logHeading } from "./report"

/** Whether this build knows where to report: an empty public key turns reporting off. */
export function available() {
  return Brand.supportDesk.key.length > 0
}

export const unavailableMessage = `Reporting an issue is not available in this CavCode build. Write to us from ${Brand.support} instead.`

export function details(input: DetailsInput) {
  return collect(input)
}

export { build, preview, reporterLine, readImages, logExcerpt }

/** What `--dry-run` prints: the endpoint, the headers (the ID token itself left out) and the exact body. */
export function dryRun(report: Report, options: Pick<SendOptions, "desk"> = {}) {
  const request = SupportClient.request(report, options.desk ?? SupportClient.desk())
  const headers = { ...request.headers }
  if (headers["x-firebase-token"]) headers["x-firebase-token"] = "<Firebase ID token of your CavCode account>"
  return {
    method: "POST",
    url: request.url,
    headers,
    ticket: report.body,
    images: report.images.map((image) => ({ name: image.name, type: image.type, bytes: image.bytes.length })),
  }
}

/**
 * Sends a report: at most one per 30 s from this computer. A refused ID token is refreshed once from the account
 * unless `refresh` says otherwise; pass `onUnverified` to tell the person before the report goes without it.
 */
export async function submit(report: Report, options: SendOptions = {}): Promise<Receipt> {
  if (!available() && !options.desk?.key) throw new SupportError("unavailable", unavailableMessage)
  SupportGuard.check()
  const receipt = await SupportClient.send(report, {
    ...options,
    refresh: options.refresh ?? (report.identity.kind === "account" ? SupportIdentity.refreshed : undefined),
  })
  SupportGuard.record()
  return receipt
}

/** What the person is told when the desk does not accept their sign-in and the report goes without it. */
export const unverifiedMessage =
  "Bit Lake Lab Support could not verify your CavCode sign-in, so the report is sent with your account's name and email but not tied to your account."

export * as Support from "./index"
