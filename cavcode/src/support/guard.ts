// One report per 30 s from this computer, across the CLI and the interface: a slip of the finger (or a script in a
// loop) never floods the support desk. The desk has its own limits; this one only saves the round trip.
import { Paths } from "../paths"
import { readJson, writeJson } from "../util/json-file"
import { Limits, SupportError } from "./types"

interface State {
  readonly last_report_at?: number
}

/** Throws `too_soon` while the last report is less than the interval old. */
export function check(now = Date.now(), file = Paths.supportState) {
  const last = readJson<State>(file)?.last_report_at
  if (typeof last !== "number" || last > now) return
  const wait = Math.ceil((last + Limits.interval - now) / 1000)
  if (wait > 0)
    throw new SupportError(
      "too_soon",
      `Wait ${wait} second${wait === 1 ? "" : "s"}: a report was just sent from this computer.`,
      { retryAfter: wait },
    )
}

export function record(now = Date.now(), file = Paths.supportState) {
  try {
    writeJson(file, { last_report_at: now } satisfies State, 0o600)
  } catch {}
}

export * as SupportGuard from "./guard"
