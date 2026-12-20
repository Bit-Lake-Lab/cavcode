// One app on a local session (DIRECT.md §5.4): connected through the p2p engine on `cavcode/local/1` without the relay,
// after the engine checked both certificates (same account, not revoked, bound to the connection by the device key).
// Who the peer is comes only from its verified certificate (`peer`): the stream's endpoint id is a key the app makes
// for each epoch. Then `path.info` both ways and the same tunnel as on a relay channel: the same allowlist, limits and
// requests.
import type { Checks } from "../allowlist"
import type { Clock, Timer } from "../direct/clock"
import { closeCodes, kinds, type Message, type Timing, version } from "../direct/protocol"
import type { ByteStream } from "../direct/stream"
import type { PeerCertificate } from "../p2p/engine"
import type { RemoteDevice } from "../status"
import { type Local, Tunnel } from "../tunnel"
import { LocalLink } from "./link"

/** What this computer says about itself in `path.info`. */
export interface HostInfo {
  readonly name: string
  readonly app_version: string
  readonly device_id?: string
  readonly project?: string
}

export interface LocalContext {
  readonly local: Local
  readonly checks: Checks
  readonly clock: Clock
  readonly timing: Timing
  readonly log: (message: string) => void
  readonly info: () => HostInfo
  /** Something the status shows changed. */
  readonly changed: () => void
  readonly closed: (session: LocalSession) => void
}

let serial = 0

export class LocalSession {
  readonly id = `ls_${Date.now().toString(36)}${(++serial).toString(36)}`
  private readonly link: LocalLink
  private tunnel?: Tunnel
  private device_?: RemoteDevice
  private hello?: Timer
  private ended = false

  constructor(
    private readonly context: LocalContext,
    stream: ByteStream,
    /** The client's certificate, as the engine verified it. */
    readonly peer: PeerCertificate,
  ) {
    this.link = new LocalLink(stream, context.clock, context.timing)
  }

  /** Sends this computer's `path.info` and waits for the client's (5 s) before the tunnel opens. */
  start() {
    const info = this.context.info()
    this.link.start({
      message: (message) => this.receive(message),
      closed: (reason) => this.finish(`closed (${reason})`),
    })
    this.hello = this.context.clock.after(this.context.timing.handshake, () => {
      if (!this.tunnel) this.close(closeCodes.timeout)
    })
    void this.link.send([
      JSON.stringify({
        t: kinds.info,
        v: version,
        name: info.name,
        ...(info.project ? { project: info.project } : {}),
        app_version: info.app_version,
        ...(info.device_id ? { device_id: info.device_id } : {}),
      }),
    ])
  }

  /** The device as the status lists it, once it said who it is. */
  get device(): RemoteDevice | undefined {
    return this.device_
  }

  get open() {
    return !this.ended
  }

  /** Ends the session, telling the client why with a close code (shutdown, limit, …). */
  close(code: number = closeCodes.shutdown) {
    if (this.ended) return
    this.link.close(code)
    this.finish()
  }

  private receive(message: Message) {
    if (this.ended) return
    if (!this.tunnel) {
      // The client's first message says who it is; anything else first is not this protocol.
      if (message.t !== kinds.info || message.v !== version) return this.close(closeCodes.notAllowed)
      return this.identified(message)
    }
    // Kinds of the relay's control plane and the handshake mean nothing on this path.
    if (typeof message.t === "string" && message.t.startsWith("path.")) return
    this.tunnel.receiveMessage(message)
  }

  private identified(message: Message) {
    this.hello?.cancel()
    const name = typeof message.name === "string" && message.name.trim() ? message.name : "Unknown device"
    this.device_ = {
      channel: `local:${this.id}`,
      session: this.id,
      id: this.peer.dev,
      name: name.slice(0, 60),
      ...(typeof message.platform === "string" ? { platform: message.platform.slice(0, 30) } : {}),
      since: Date.now(),
      path: "local",
    }
    this.tunnel = new Tunnel(this.context.local, this.context.checks, (frames) => this.link.send(frames))
    this.context.log(`remote device connected on this network: ${this.device_.name}`)
    this.context.changed()
  }

  private finish(reason?: string) {
    if (this.ended) return
    this.ended = true
    this.hello?.cancel()
    this.tunnel?.close()
    if (this.device_) this.context.log(`remote device disconnected: ${this.device_.name}${reason ? ` ${reason}` : ""}`)
    this.context.closed(this)
  }
}
