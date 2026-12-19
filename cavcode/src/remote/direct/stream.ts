// The byte stream a direct connection runs on: a TCP socket for `lan`, later a stream the p2p engine hands over for
// `iroh`. The handshake and the connection only see this interface.
import type net from "net"

export interface StreamHandlers {
  data(chunk: Uint8Array): void
  /** The bytes queued for writing went back under the socket's high-water mark. */
  drain(): void
  /** The stream closed, by either side, with the error that closed it if any. Called once. */
  closed(error?: Error): void
}

export interface ByteStream {
  readonly remoteAddress: string | undefined
  /** Bytes written and not yet handed to the network. */
  readonly buffered: number
  write(bytes: Uint8Array): void
  /** Flushes what is queued, then closes. */
  end(): void
  /** Closes at once. */
  destroy(): void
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
