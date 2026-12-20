// The p2p engine's sidecar process (cavchat-p2p docs/ENGINE_API.md, "Sidecar"): one JSON object per line each way on
// stdin and stdout. A line with `id` is the reply to the command with that id; any other line is an event. Closing
// stdin shuts the engine down and the process exits. Logs go to stderr only when CCP_LOG is set, and never carry
// keys, offers or content.
import fs from "fs"
import path from "path"

/** A command the engine refused (`ok: false`), or the process went away before it answered. */
export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** For `CERT_INVALID`: which check failed. */
    readonly reason?: string,
  ) {
    super(message)
    this.name = "EngineError"
  }
}

export type EngineEvent = Record<string, unknown> & { readonly type: string }

export interface SidecarOptions {
  readonly binary: string
  /** Where the engine's own logs go, line by line, when CCP_LOG asks for them. */
  readonly log?: (line: string) => void
  readonly env?: Record<string, string | undefined>
}

/** The longest line the sidecar reads; a reply or event is far shorter. */
const maxLine = 4 * 1024 * 1024

/** The sidecar next to the running CavCode binary, or the one `CAVCODE_P2P_BIN` names (development and tests). */
export function sidecarBinary(): string | undefined {
  const configured = process.env.CAVCODE_P2P_BIN?.trim()
  if (configured) return configured
  const bundled = path.join(path.dirname(process.execPath), `cavchat-p2p${process.platform === "win32" ? ".exe" : ""}`)
  return fs.existsSync(bundled) ? bundled : undefined
}

export class Sidecar {
  private readonly process: Bun.Subprocess<"pipe", "pipe", "pipe" | "ignore">
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  private readonly listeners = new Set<(event: EngineEvent) => void>()
  private serial = 0
  private gone = false
  readonly exited: Promise<number>

  constructor(options: SidecarOptions) {
    const logging = !!(options.env?.CCP_LOG ?? process.env.CCP_LOG)
    this.process = Bun.spawn([options.binary], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: logging ? "pipe" : "ignore",
      env: { ...process.env, ...options.env },
    })
    this.exited = this.process.exited.then((code) => {
      this.fail(new EngineError("SHUTDOWN", `the engine exited (${code})`))
      return code
    })
    void this.read(this.process.stdout, (line) => this.receive(line))
    if (logging && this.process.stderr instanceof ReadableStream)
      void this.read(this.process.stderr, (line) => options.log?.(`[p2p] ${line}`))
  }

  get alive() {
    return !this.gone
  }

  /** Sends a command and resolves with its reply's fields; rejects with an EngineError when it fails. */
  request<T = Record<string, unknown>>(method: string, params: object = {}, data?: Uint8Array): Promise<T> {
    if (this.gone) return Promise.reject(new EngineError("SHUTDOWN", "the engine is not running"))
    const id = ++this.serial
    const line = JSON.stringify({
      id,
      method,
      params,
      ...(data ? { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64") } : {}),
    })
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      try {
        this.process.stdin.write(line + "\n")
        this.process.stdin.flush()
      } catch {
        this.pending.delete(id)
        reject(new EngineError("SHUTDOWN", "the engine is not running"))
      }
    })
  }

  onEvent(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Closes stdin, which shuts the engine down; the process is killed if it has not exited after `grace`. */
  async close(grace = 6_000) {
    if (!this.gone) {
      try {
        this.process.stdin.end()
      } catch {}
    }
    const timer = setTimeout(() => this.process.kill(), grace)
    await this.exited
    clearTimeout(timer)
  }

  private receive(line: string) {
    let value: Record<string, unknown>
    try {
      value = JSON.parse(line)
    } catch {
      return
    }
    if (!value || typeof value !== "object") return
    if ("id" in value) {
      if (typeof value.id !== "number") return
      const waiter = this.pending.get(value.id)
      if (!waiter) return
      this.pending.delete(value.id)
      const { id: _id, ok, ...rest } = value
      if (ok === true) waiter.resolve(rest)
      else
        waiter.reject(
          new EngineError(
            String(rest.code ?? "INTERNAL"),
            String(rest.message ?? "the engine refused the command"),
            typeof rest.reason === "string" ? rest.reason : undefined,
          ),
        )
      return
    }
    if (typeof value.type !== "string") return
    for (const listener of this.listeners) listener(value as EngineEvent)
  }

  private async read(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true })
        let index: number
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          if (line.trim()) onLine(line)
        }
        // A line this long is not the engine's; drop it rather than grow without bound.
        if (buffer.length > maxLine) buffer = ""
      }
    } catch {}
  }

  private fail(error: EngineError) {
    if (this.gone) return
    this.gone = true
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
  }
}
