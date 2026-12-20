// The byte stream a direct connection runs on: a TCP socket for `lan`, a QUIC stream of the p2p engine for `iroh`
// (p2p/stream.ts). The handshake and the connection only see this interface.
import type net from "net"

export interface StreamHandlers {
  data(chunk: Uint8Array): void
  /** The bytes queued for writing went back under the socket's high-water mark. */
  drain(): void
  /** The stream closed, by either side, with the error that closed it if any. Called once. */
  closed(error?: Error): void
  /** The stream's route changed (an `iroh` stream: direct, through an iroh relay, or none). */
  route?(): void
}

export interface ByteStream {
  readonly remoteAddress: string | undefined
  /** Bytes written and not yet handed to the network. */
  readonly buffered: number
  write(bytes: Uint8Array): void
  /**
   * Whether traffic may move onto this stream now: always for a LAN socket; for an `iroh` stream, only while its
   * connection is on an IP path and not through an iroh relay (DIRECT.md §4.3 step 3).
   */
  readonly direct?: boolean
  /** On an `iroh` stream on a direct path: whether the peer's address is on this network or on the internet. */
  readonly network?: "private" | "public" | null
  /** Flushes what is queued, then closes. */
  end(): void
  /** Closes at once; an `iroh` stream tells the peer why with a close code (DIRECT.md §4.3). */
  destroy(code?: number): void
  /** Sets the handlers; a later call replaces them (the handshake hands the stream to the connection). */
  listen(handlers: StreamHandlers): void
}

export function socketStream(socket: net.Socket): ByteStream {
  let handlers: StreamHandlers | undefined
  let closed = false
  let failure: Error | undefined
  socket.setNoDelay(true)
  socket.on("data", (chunk: Buffer) => handlers?.data(chunk))
  socket.on("drain", () => handlers?.drain())
  socket.on("error", (error) => {
    failure = error
  })
  socket.on("close", () => {
    closed = true
    handlers?.closed(failure)
  })
  return {
    remoteAddress: socket.remoteAddress,
    get buffered() {
      return socket.writableLength
    },
    write(bytes) {
      if (!closed && !socket.destroyed) socket.write(bytes)
    },
    end() {
      if (!socket.destroyed) socket.end()
    },
    destroy() {
      socket.destroy()
    },
    listen(next) {
      handlers = next
      if (closed) next.closed(failure)
    },
  }
}
