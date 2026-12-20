// One remote client's channel, inside the encryption: requests, event streams and fragments (remote-api.md §3).
import { providerID as CAVS_PROVIDER } from "../lock/policy"
import { type Checks, decide, streamAllowed } from "./allowlist"

export interface LocalResponse {
  readonly status: number
  readonly body: unknown
}

/** The host's own server, reached over loopback with its password. */
export interface Local {
  request(
    method: string,
    path: string,
    query: URLSearchParams,
    body: unknown,
    signal: AbortSignal,
  ): Promise<LocalResponse>
  stream(path: string, query: URLSearchParams, signal: AbortSignal): AsyncIterable<unknown>
}

export const limits = {
  inflight: 16,
  streams: 4,
  message: 16 * 1024 * 1024,
  fragment: 512 * 1024,
  timeout: 60_000,
  listLimit: 100,
}

export type Message = Record<string, unknown> & { t?: unknown }

const failure = (status: number, tag: string, message: string) => ({ status, body: { _tag: tag, message } })

function query(input: unknown): URLSearchParams | undefined {
  const params = new URLSearchParams()
  if (input === undefined || input === null) return params
  if (typeof input !== "object" || Array.isArray(input)) return undefined
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string") params.append(key, value)
    else if (Array.isArray(value) && value.every((item) => typeof item === "string"))
      for (const item of value) params.append(key, item)
    else return undefined
  }
  const limit = Number(params.get("limit"))
  if (params.has("limit") && (!Number.isFinite(limit) || limit > limits.listLimit))
    params.set("limit", String(limits.listLimit))
  return params
}

function plain(params: URLSearchParams) {
  const result: Record<string, string | string[]> = {}
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key)
    result[key] = values.length === 1 ? values[0]! : values
  }
  return result
}

const validID = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
const validPath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.startsWith("/") &&
  !value.includes("?") &&
  !value.includes("#") &&
  !value.includes("..")

/** Bytes a character takes once its slice is a JSON string inside a `frag` message. */
function escapedLength(char: string) {
  const code = char.codePointAt(0)!
  if (char === '"' || char === "\\") return 2
  if (code < 0x20) return "\b\f\n\r\t".includes(char) ? 2 : 6
  return Buffer.byteLength(char)
}

/**
 * Splits a message into slices whose escaped JSON is at most `size` bytes, never inside a code point, so that every
 * `frag` stays far below the relay's payload limit once encrypted.
 */
export function fragments(text: string, size = limits.fragment) {
  if (Buffer.byteLength(text) <= size) return [text]
  const slices: string[] = []
  let start = 0
  let bytes = 0
  let index = 0
  for (const char of text) {
    const length = escapedLength(char)
    if (bytes + length > size) {
      slices.push(text.slice(start, index))
      start = index
      bytes = 0
    }
    bytes += length
    index += char.length
  }
  if (start < text.length) slices.push(text.slice(start))
  return slices
}

const tooLarge = { _tag: "PayloadTooLargeError", message: "The message is over 16 MiB" }

/**
 * CavCode has one provider, so a model reference may leave `providerID` out (a client whose serializer drops fields
 * equal to their defaults does); the service requires it, so it is filled in here.
 */
function withProvider(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  const model = (body as { model?: unknown }).model
  if (!model || typeof model !== "object" || Array.isArray(model) || "providerID" in model) return body
  return { ...body, model: { ...model, providerID: CAVS_PROVIDER } }
}

export class Tunnel {
  private readonly requests = new Map<number, AbortController>()
  private readonly streams = new Map<number, AbortController>()
  private buffer: string | undefined
  private bufferBytes = 0
  private oversized = false
  private closed = false

  constructor(
    private readonly local: Local,
    private readonly checks: Checks,
    /** Sends the frames in order, as one unit: nothing else goes out between them. */
    private readonly sendFrames: (frames: readonly string[]) => Promise<void>,
  ) {}

  /** Sends one message, in fragments when it is large, handing them over together so they stay contiguous. */
  async send(message: Record<string, unknown>) {
    if (this.closed) return
    const text = JSON.stringify(message)
    const slices = fragments(text)
    if (slices.length === 1) return this.sendFrames([text])
    return this.sendFrames(
      slices.map((data, index) => JSON.stringify({ t: "frag", more: index < slices.length - 1, data })),
    )
  }

  receive(text: string) {
    if (this.closed) return
    let message: unknown
    try {
      message = JSON.parse(text)
    } catch {
      return
    }
    if (message && typeof message === "object" && !Array.isArray(message)) this.receiveMessage(message as Message)
  }

  /** Handles one tunnel message already parsed (a session parses each one to find its own `path.*` kinds). */
  receiveMessage(input: Message) {
    if (this.closed) return
    let message = input
    if (message.t === "frag") {
      if (typeof message.data !== "string") return
      const last = message.more !== true
      if (this.oversized) {
        // The rest of a message already refused; the last fragment ends it.
        if (last) this.oversized = false
        return
      }
      this.buffer = (this.buffer ?? "") + message.data
      this.bufferBytes += Buffer.byteLength(message.data)
      if (this.bufferBytes > limits.message) {
        // Clients put "t" and "id" first, so the id is in the first fragment.
        const id = Number(/"id"\s*:\s*(\d+)/.exec(this.buffer.slice(0, 256))?.[1])
        this.buffer = undefined
        this.bufferBytes = 0
        this.oversized = !last
        if (validID(id)) void this.send({ t: "res", id, status: 413, body: tooLarge })
        return
      }
      if (!last) return
      const whole = this.buffer
      this.buffer = undefined
      this.bufferBytes = 0
      try {
        message = JSON.parse(whole)
      } catch {
        return
      }
    }
    if (message.t === "req") void this.request(message)
    else if (message.t === "sub") void this.subscribe(message)
    else if (message.t === "unsub" && validID(message.id)) {
      const stream = this.streams.get(message.id)
      if (!stream) return
      this.streams.delete(message.id)
      stream.abort()
      void this.send({ t: "end", id: message.id, reason: "unsub" })
    }
  }

  private async request(message: Message) {
    const id = message.id
    if (!validID(id)) return
    const respond = (response: LocalResponse) =>
      this.send({ t: "res", id, status: response.status, body: response.body })
    const method = typeof message.method === "string" ? message.method.toUpperCase() : ""
    const params = query(message.query)
    if (!method || !validPath(message.path) || !params)
      return respond(failure(400, "InvalidRequestError", "The tunnel message is malformed"))
    if (this.requests.has(id) || this.streams.has(id))
      return respond(failure(400, "InvalidRequestError", `id ${id} is already in use`))
    if (this.requests.size >= limits.inflight)
      return respond(failure(429, "TooManyRequestsError", "Too many requests in flight"))
    const body = withProvider(message.body === undefined ? null : message.body)
    const decision = await decide({ method, path: message.path, query: plain(params), body }, this.checks)
    if (!decision.allowed)
      return respond(
        failure(decision.status, decision.status === 413 ? "PayloadTooLargeError" : "ForbiddenError", decision.message),
      )
    const controller = new AbortController()
    this.requests.set(id, controller)
    const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), limits.timeout)
    try {
      await respond(await this.local.request(method, message.path, params, body, controller.signal))
    } catch (error) {
      if (this.closed) return
      const timeout = controller.signal.aborted
      await respond(
        timeout
          ? failure(504, "TimeoutError", "The host did not answer within 60 seconds")
          : failure(502, "HostError", error instanceof Error ? error.message : "The host could not reach its service"),
      )
    } finally {
      clearTimeout(timer)
      this.requests.delete(id)
    }
  }

  private async subscribe(message: Message) {
    const id = message.id
    if (!validID(id)) return
    const respond = (response: LocalResponse) =>
      this.send({ t: "res", id, status: response.status, body: response.body })
    const params = query(message.query)
    if (!validPath(message.path) || !params)
      return respond(failure(400, "InvalidRequestError", "The tunnel message is malformed"))
    if (!streamAllowed(message.path))
      return respond(failure(403, "ForbiddenError", `${message.path} is not available remotely`))
    if (this.requests.has(id) || this.streams.has(id))
      return respond(failure(400, "InvalidRequestError", `id ${id} is already in use`))
    if (this.streams.size >= limits.streams)
      return respond(failure(429, "TooManyRequestsError", "Too many open streams"))
    const controller = new AbortController()
    this.streams.set(id, controller)
    let reason = "closed"
    let refused = false
    try {
      for await (const data of this.local.stream(message.path, params, controller.signal)) {
        if (controller.signal.aborted) break
        await this.send({ t: "evt", id, data })
      }
    } catch (error) {
      if (!controller.signal.aborted) reason = "error"
      if (error instanceof StreamRefused) {
        refused = true
        await respond({ status: error.status, body: error.body })
      }
    } finally {
      const own = this.streams.get(id) === controller
      if (own) this.streams.delete(id)
      if (own && !refused && !controller.signal.aborted && !this.closed) await this.send({ t: "end", id, reason })
    }
  }

  /**
   * After a direct path was lost (DIRECT.md §3.7): closes the open streams without `end` (the client subscribes again)
   * and drops a message half reassembled. Requests in flight keep running and answer on the new path.
   */
  reset() {
    for (const controller of this.streams.values()) controller.abort()
    this.streams.clear()
    this.buffer = undefined
    this.bufferBytes = 0
    this.oversized = false
  }

  close() {
    this.closed = true
    for (const controller of [...this.requests.values(), ...this.streams.values()]) controller.abort()
    this.requests.clear()
    this.streams.clear()
  }
}

/** The service refused to open a stream; it becomes the `res` of the `sub`. */
export class StreamRefused extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`stream refused: ${status}`)
  }
}
