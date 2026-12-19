// The app's side of a remote channel (cavcode/docs/remote-api.md): used by the tests against the fake relay and by the
// end-to-end check against the real one.
import { Cipher, deriveKeys, fromBase64url, generate, toBase64url } from "../../src/remote/crypto"

export interface ClientOptions {
  readonly api: string
  readonly hostID: string
  readonly hostPublicKey: string
  readonly idToken: string
  readonly sessionId: string
}

export interface RemoteClient {
  request(
    method: string,
    path: string,
    query?: Record<string, string | string[]>,
    body?: unknown,
  ): Promise<{ status: number; body: any }>
  subscribe(
    path: string,
    query: Record<string, string | string[]> | undefined,
    onEvent: (data: any) => void,
  ): Promise<{ id: number; ended: Promise<string> }>
  unsubscribe(id: number): void
  readonly closed: Promise<{ code: number; reason: string }>
  close(): void
}

export async function connect(options: ClientOptions): Promise<RemoteClient> {
  const pair = await generate()
  const keys = await deriveKeys(pair, fromBase64url(options.hostPublicKey), "client")
  const cipher = new Cipher(keys.send, keys.receive)
  const socket = new WebSocket(`${options.api.replace(/^http/, "ws")}/v1/remote/hosts/${options.hostID}/connect`, {
    headers: { authorization: `Bearer ${options.idToken}`, "x-cavchat-session": options.sessionId },
  } as unknown as string[])
  let next = 1
  const pending = new Map<number, (response: { status: number; body: any }) => void>()
  const streams = new Map<number, { onEvent: (data: any) => void; end: (reason: string) => void }>()
  let buffer = ""
  let inbound = Promise.resolve()
  let outbound = Promise.resolve()
  let resolveClosed: (value: { code: number; reason: string }) => void
  const closed = new Promise<{ code: number; reason: string }>((resolve) => (resolveClosed = resolve))
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () =>
      socket.send(JSON.stringify({ type: "hello", public_key: toBase64url(pair.publicKey) })),
    )
    socket.addEventListener("close", (event) => {
      resolveClosed({ code: event.code, reason: event.reason })
      reject(new Error(`closed ${event.code} ${event.reason}`))
    })
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data))
      if (message.type === "ping") return socket.send(JSON.stringify({ type: "pong" }))
      if (message.type === "opened") return resolve()
      if (message.type !== "data") return
      inbound = inbound.then(async () => {
        const text = await cipher.open(message.payload)
        let plain = JSON.parse(text)
        if (plain.t === "frag") {
          buffer += plain.data
          if (plain.more) return
          plain = JSON.parse(buffer)
          buffer = ""
        }
        if (plain.t === "res") {
          pending.get(plain.id)?.({ status: plain.status, body: plain.body })
          pending.delete(plain.id)
          const stream = streams.get(plain.id)
          if (stream) {
            streams.delete(plain.id)
            stream.end(`refused ${plain.status}`)
          }
        } else if (plain.t === "evt") streams.get(plain.id)?.onEvent(plain.data)
        else if (plain.t === "end") {
          streams.get(plain.id)?.end(plain.reason)
          streams.delete(plain.id)
        }
      })
    })
  })
  await opened
  const send = (message: unknown) => {
    outbound = outbound.then(async () =>
      socket.send(JSON.stringify({ type: "data", payload: await cipher.seal(JSON.stringify(message)) })),
    )
    return outbound
  }
  return {
    request(method, path, query, body) {
      const id = next++
      const response = new Promise<{ status: number; body: any }>((resolve) => pending.set(id, resolve))
      void send({ t: "req", id, method, path, query: query ?? {}, body: body ?? null })
      return response
    },
    async subscribe(path, query, onEvent) {
      const id = next++
      let end!: (reason: string) => void
      const ended = new Promise<string>((resolve) => (end = resolve))
      streams.set(id, { onEvent, end })
      await send({ t: "sub", id, path, ...(query ? { query } : {}) })
      return { id, ended }
    },
    unsubscribe(id) {
      void send({ t: "unsub", id })
    },
    closed,
    close: () => socket.close(1000),
  }
}
