// Frames on a direct connection (DIRECT.md §3.4):
//   frame = length (u32 BE) || AES-256-GCM(key, nonce = 0x00000000 || counter (u64 BE), aad = none, plaintext)
// Each direction of each connection counts its frames from 0; a frame that does not open with the next counter, a length
// out of range or a plaintext that is not a JSON object ends the connection.
import crypto from "crypto"
import { limits, type Message, parseMessage } from "./protocol"

const decoder = new TextDecoder("utf-8", { fatal: true })

export class FrameError extends Error {}

export function frameNonce(counter: bigint) {
  const nonce = Buffer.alloc(12)
  nonce.writeBigUInt64BE(counter, 4)
  return nonce
}

/** Seals one direction's frames, counting from `start`. */
export class FrameSealer {
  private counter: bigint

  constructor(
    private readonly key: Uint8Array,
    start = 0n,
  ) {
    this.counter = start
  }

  /** The next frame, length prefix included. */
  seal(plaintext: string): Uint8Array {
    const body = Buffer.from(plaintext, "utf8")
    if (body.length > limits.plaintext) throw new FrameError("frame over 1 MiB")
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, frameNonce(this.counter++))
    const sealed = Buffer.concat([cipher.update(body), cipher.final(), cipher.getAuthTag()])
    const frame = Buffer.alloc(4 + sealed.length)
    frame.writeUInt32BE(sealed.length, 0)
    sealed.copy(frame, 4)
    return new Uint8Array(frame.buffer, frame.byteOffset, frame.length)
  }
}

/** Opens one direction's frames strictly in order, counting from `start`. */
export class FrameOpener {
  private counter: bigint

  constructor(
    private readonly key: Uint8Array,
    start = 0n,
  ) {
    this.counter = start
  }

  /** Opens a frame's sealed body (without its length) to its UTF-8 text. Throws when it does not open. */
  openText(sealed: Uint8Array): string {
    if (sealed.length < limits.frameMin || sealed.length > limits.frameMax) throw new FrameError("bad frame length")
    const body = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.length)
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.key, frameNonce(this.counter))
    decipher.setAuthTag(body.subarray(body.length - 16))
    let plain: Buffer
    try {
      plain = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()])
    } catch {
      throw new FrameError("frame does not open")
    }
    this.counter++
    try {
      return decoder.decode(plain)
    } catch {
      throw new FrameError("frame is not UTF-8")
    }
  }

  /** Opens a frame to its tunnel message: a JSON object, or the connection ends. */
  open(sealed: Uint8Array): { readonly message: Message; readonly size: number } {
    const text = this.openText(sealed)
    const message = parseMessage(text)
    if (!message) throw new FrameError("frame is not a JSON object")
    return { message, size: text.length }
  }
}

/**
 * Cuts a byte stream into frame bodies. It refuses a length out of range before buffering the body, so it holds at most
 * one frame (up to `max` bytes) plus what arrived after it.
 */
export class FrameDecoder {
  private chunks: Buffer[] = []
  private size = 0

  constructor(private readonly max: number = limits.frameMax) {}

  /** Bytes received and not yet returned. */
  get pending() {
    return this.size
  }

  /** Adds bytes and returns the frame bodies they complete, in order. Throws on a length out of range. */
  push(chunk: Uint8Array): Uint8Array[] {
    this.append(chunk)
    const frames: Uint8Array[] = []
    while (this.size >= 4) {
      const length = this.head().readUInt32BE(0)
      if (length < limits.frameMin || length > this.max) throw new FrameError("bad frame length")
      if (this.size < 4 + length) break
      const frame = this.take(4 + length)
      frames.push(new Uint8Array(frame.buffer, frame.byteOffset + 4, length))
    }
    return frames
  }

  /** Adds bytes without cutting frames (the preamble comes first). */
  append(chunk: Uint8Array) {
    if (!chunk.length) return
    this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length))
    this.size += chunk.length
  }

  /** Removes and returns the first `count` bytes; the caller checks that they have arrived. */
  take(count: number): Buffer {
    const first = this.flatten()
    const taken = first.subarray(0, count)
    const rest = first.subarray(count)
    this.chunks = rest.length ? [rest] : []
    this.size -= taken.length
    return taken
  }

  /** The first `count` bytes without removing them; the caller checks that they have arrived. */
  peek(count: number): Buffer {
    const first = this.chunks[0]
    return (first && first.length >= count ? first : this.flatten()).subarray(0, count)
  }

  private head(): Buffer {
    return this.peek(4)
  }

  private flatten(): Buffer {
    if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)]
    return this.chunks[0] ?? Buffer.alloc(0)
  }
}
