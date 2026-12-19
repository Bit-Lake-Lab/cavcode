// The HTTP side of a report: one POST to the support desk's widget endpoint (`/api/widget/v1/tickets`), JSON, or
// multipart with a `ticket` part and up to five `images` when there are screenshots. The desk's problem+json answers
// become SupportErrors with a message a person can act on.
import { Brand } from "../brand"
import { type Receipt, type Report, SupportError } from "./types"

export interface Desk {
  readonly url: string
  /** The product's public key (`pk_…`); never a server secret. */
  readonly key: string
}

export const desk = (): Desk => ({ url: Brand.supportDesk.url, key: Brand.supportDesk.key })

export interface SendOptions {
  readonly desk?: Desk
  /** Default 30 s, 90 s with images. */
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  /** A new ID token, asked for once when the desk refuses the account's token. */
  readonly refresh?: () => Promise<string | undefined>
  /**
   * Told when the desk refused the refreshed token too, before the report is sent without it (anonymous, with the
   * account's name and email). The person must know their report is not tied to their account.
   */
  readonly onUnverified?: () => void | Promise<void>
}

export function endpoint(target: Desk) {
  return `${target.url.replace(/\/+$/, "")}/api/widget/v1/tickets`
}

/**
 * The request for a report: what `--dry-run` prints and what `send` posts. `token` replaces the account's ID token, and
 * `false` leaves it out.
 */
export function request(report: Report, target: Desk, options: { readonly token?: string | false } = {}) {
  const own = report.identity.kind === "account" ? report.identity.token : undefined
  const token = options.token === false ? undefined : (options.token ?? own)
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": report.body.context.userAgent,
    "x-support-key": target.key,
    ...(token ? { "x-firebase-token": token } : {}),
  }
  if (!report.images.length) {
    headers["content-type"] = "application/json"
    return { url: endpoint(target), headers, body: JSON.stringify(report.body) as string | FormData }
  }
  const form = new FormData()
  form.append("ticket", JSON.stringify(report.body))
  for (const image of report.images) form.append("images", new Blob([image.bytes], { type: image.type }), image.name)
  return { url: endpoint(target), headers, body: form as string | FormData }
}

interface Problem {
  readonly code?: string
  readonly message?: string
  readonly detail?: string
  readonly fields?: Readonly<Record<string, readonly string[]>>
}

function minutes(seconds: number | undefined) {
  if (!seconds) return "later"
  const value = Math.max(1, Math.ceil(seconds / 60))
  return `in ${value} minute${value === 1 ? "" : "s"}`
}

/** Maps a refused report to what the person should do about it. */
export function failure(status: number, problem: Problem, retryAfter?: number): SupportError {
  const code = problem.code ?? ""
  const said = problem.message ?? problem.detail
  const field = Object.keys(problem.fields ?? {})[0]
  if (status === 429)
    return new SupportError(
      "rate_limited",
      `Too many reports: Bit Lake Lab Support takes up to 20 an hour from each person. Try again ${minutes(retryAfter)}.`,
      { status, retryAfter },
    )
  if (code === "widget.key_invalid" || code === "support.disabled" || status === 404)
    return new SupportError(
      "unavailable",
      `Reporting is not available for this CavCode build. Write to us from ${Brand.support} instead.`,
      { status },
    )
  if (code === "widget.reporter_required")
    return new SupportError(
      "sign_in_required",
      "Bit Lake Lab Support takes reports from signed-in users only right now. Sign in with: cavcode login",
      { status },
    )
  if (status === 400 || status === 422)
    return new SupportError(
      "invalid",
      `Bit Lake Lab Support did not accept the report${said ? `: ${said}` : "."}${field ? ` (${field})` : ""}`,
      { status, field },
    )
  if (status === 401 || status === 403)
    return new SupportError(
      "refused",
      `Bit Lake Lab Support refused the report (HTTP ${status}${said ? `: ${said}` : ""}). Write to us from ${Brand.support} instead.`,
      { status },
    )
  return new SupportError(
    "server",
    `Bit Lake Lab Support could not take the report right now (HTTP ${status}). Try again later.`,
    { status },
  )
}

function receipt(answer: Record<string, unknown>, target: Desk): Receipt {
  const id = typeof answer.id === "string" ? answer.id : undefined
  const number = typeof answer.number === "number" ? answer.number : undefined
  const reference =
    typeof answer.reference === "string" && answer.reference ? answer.reference : number ? `#${number}` : (id ?? "")
  const key = typeof answer.ticketKey === "string" ? answer.ticketKey : undefined
  const link =
    typeof answer.link === "string" && answer.link
      ? answer.link
      : id && key
        ? `${target.url.replace(/\/+$/, "")}/t/${encodeURIComponent(id)}?k=${encodeURIComponent(key)}`
        : undefined
  return { id, number, reference, link }
}

async function post(report: Report, target: Desk, options: SendOptions, token?: string | false) {
  const built = request(report, target, { token })
  const timeout = AbortSignal.timeout(options.timeoutMs ?? (report.images.length ? 90_000 : 30_000))
  try {
    return await fetch(built.url, {
      method: "POST",
      headers: built.headers,
      body: built.body,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      redirect: "error",
    })
  } catch (error) {
    if (timeout.aborted)
      throw new SupportError("timeout", "Bit Lake Lab Support did not answer in time. Try again in a moment.")
    if (options.signal?.aborted) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new SupportError(
      "network",
      `Could not reach Bit Lake Lab Support (${new URL(target.url).host}): ${reason}. Check the connection and try again.`,
    )
  }
}

/** A 401 that is about the ID token (the desk names it `firebase.token_invalid`), not about the product key. */
const tokenRefused = (response: Response, problem: Problem | undefined) =>
  response.status === 401 && problem?.code !== "widget.key_invalid" && problem?.code !== "support.disabled"

/**
 * Sends a report and returns the desk's receipt. When the desk refuses the account's ID token, a refreshed one is
 * tried once; when that is refused too, `onUnverified` is told and the report goes without a token, the account's
 * name and email still naming the reporter.
 */
export async function send(report: Report, options: SendOptions = {}): Promise<Receipt> {
  const target = options.desk ?? desk()
  if (!target.key) throw new SupportError("unavailable", "Reporting is not available in this CavCode build.")
  const token = report.identity.kind === "account" ? report.identity.token : undefined
  let response = await post(report, target, options, token ?? false)
  let problem = response.ok ? undefined : await answer(response)
  if (token && tokenRefused(response, problem)) {
    const fresh = await options.refresh?.().catch(() => undefined)
    if (fresh && fresh !== token) {
      response = await post(report, target, options, fresh)
      problem = response.ok ? undefined : await answer(response)
    }
    if (tokenRefused(response, problem)) {
      await options.onUnverified?.()
      response = await post(report, target, options, false)
      problem = response.ok ? undefined : await answer(response)
      if (problem?.code === "widget.reporter_required")
        throw new SupportError(
          "sign_in_required",
          "Bit Lake Lab Support could not verify your CavCode sign-in. Sign in again (cavcode logout, then cavcode login) and send the report again.",
          { status: response.status },
        )
    }
  }
  if (!response.ok) {
    const retry = Number(response.headers.get("retry-after"))
    throw failure(response.status, problem ?? {}, Number.isFinite(retry) && retry > 0 ? retry : undefined)
  }
  return receipt((await answer(response)) as Record<string, unknown>, target)
}

async function answer(response: Response): Promise<Problem & Record<string, unknown>> {
  const text = await response.text().catch(() => "")
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" ? value : {}
  } catch {
    return {}
  }
}

export * as SupportClient from "./client"
