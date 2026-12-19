// The shapes of a report to Bit Lake Lab Support and the limits its widget API enforces (support repository:
// src/interface/schemas.ts and docs/INTEGRATION.md). Checking them here turns a refused ticket into a clear message
// before anything is sent.

export const Limits = {
  subject: 160,
  description: 8000,
  appVersion: 60,
  userAgent: 400,
  metadataEntries: 20,
  metadataKey: 40,
  metadataValue: 300,
  name: 120,
  email: 254,
  images: 5,
  imageBytes: 2 * 1024 * 1024,
  /** What `--log` and the interface's log toggle attach. */
  logLines: 200,
  logChars: 6000,
  /** One report per this many milliseconds from a computer, across the CLI and the interface. */
  interval: 30_000,
} as const

/** The ticket types CavCode offers, as the support desk names them. */
export const ReportTypes = ["bug", "problem", "feature", "question", "feedback"] as const
export type ReportType = (typeof ReportTypes)[number]

export const ReportTypeLabels: Readonly<Record<ReportType, { readonly title: string; readonly hint: string }>> = {
  bug: { title: "Bug", hint: "Something in CavCode does not work as it should" },
  problem: { title: "Problem", hint: "Something stops you from using CavCode" },
  feature: { title: "Feature request", hint: "Something CavCode could do" },
  question: { title: "Question", hint: "Something you want to know" },
  feedback: { title: "Feedback", hint: "Anything else you want to tell us" },
}

export function isReportType(value: unknown): value is ReportType {
  return typeof value === "string" && (ReportTypes as readonly string[]).includes(value)
}

export type ImageType = "image/png" | "image/jpeg" | "image/webp"

export interface ReportImage {
  /** A generic name (`image-1.png`): the file's own name or folder never leaves the computer. */
  readonly name: string
  readonly type: ImageType
  readonly bytes: Uint8Array<ArrayBuffer>
}

/** What the person wrote. */
export interface Draft {
  readonly type: ReportType
  readonly title: string
  readonly message: string
  /** The redacted log excerpt, when the person chose to include it. */
  readonly log?: string
  readonly images?: readonly ReportImage[]
}

export interface Reporter {
  readonly name: string
  readonly email: string
  /** The language of the reply, `es` or `en`; sent as the ticket's `locale`. */
  readonly locale?: "es" | "en"
}

/**
 * Who reports. Signed in, the support desk takes the person from the Firebase ID token, and `reporter` (from the
 * account) is only its fallback; signed out, the report is anonymous with the name and email given.
 */
export type Identity =
  | { readonly kind: "account"; readonly token?: string; readonly reporter: Reporter }
  | { readonly kind: "anonymous"; readonly reporter: Reporter }

export type Source = "cli" | "tui"

/** The details sent with every report: versions, system and settings, never prompts, code, paths or project names. */
export interface Details {
  readonly appVersion: string
  readonly userAgent: string
  readonly metadata: Readonly<Record<string, string>>
}

/** The `ticket` the widget endpoint receives. */
export interface TicketBody {
  readonly subject: string
  readonly description: string
  readonly category: ReportType
  readonly reporter: { readonly name: string; readonly email: string }
  readonly locale: "es" | "en"
  readonly context: {
    readonly appVersion: string
    readonly userAgent: string
    readonly metadata: Readonly<Record<string, string>>
  }
}

/** A report ready to send: `body` and `images` are exactly what goes over the wire. */
export interface Report {
  readonly body: TicketBody
  readonly images: readonly ReportImage[]
  readonly identity: Identity
  /** The person's message, the start of the description. */
  readonly message: string
  /** The log that made it into the description, if any. */
  readonly log?: { readonly lines: number; readonly chars: number }
}

/** The support desk's answer. */
export interface Receipt {
  readonly id?: string
  readonly number?: number
  /** The ticket's reference, `#12` when the desk gives none. */
  readonly reference: string
  /** The reporter's private page for the ticket. */
  readonly link?: string
}

export type SupportErrorCode =
  | "unavailable"
  | "invalid"
  | "too_soon"
  | "rate_limited"
  | "sign_in_required"
  | "refused"
  | "network"
  | "timeout"
  | "server"

export class SupportError extends Error {
  constructor(
    readonly code: SupportErrorCode,
    message: string,
    readonly options: { readonly field?: string; readonly retryAfter?: number; readonly status?: number } = {},
  ) {
    super(message)
    this.name = "SupportError"
  }
}
