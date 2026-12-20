// One connected app (DIRECT.md §3): its tunnel, its device, and the paths its traffic takes. The relay channel is the
// session's control plane and fallback; a direct connection carries the data while it lives. Because the session is
// not the channel, it can outlive its relay socket on a direct path (detached) and take a new channel on resume.
import { type Clock, type Timer } from "./direct/clock"
import { DirectConnection, type Verified } from "./direct/connection"
import { OrderedInbox } from "./direct/inbox"
import { Outbox } from "./direct/outbox"
import type { PathTransport } from "./direct/paths"
import {
  authMessage,
  helloEndpoint,
  helloPaths,
  isPathMessage,
  kinds,
  lostMessage,
  type Message,
  parseMessage,
  type PathKind,
  RELAY,
  refusalMessage,
  resumedMessage,
  switchMessage,
  switchTarget,
  type Timing,
} from "./direct/protocol"
import type { DirectOwner, DirectService } from "./direct/service"
import type { Checks } from "./allowlist"
import { type RelayChannel, RelayPath } from "./relay-channel"
import type { RemoteDevice } from "./status"
import { type Local, Tunnel } from "./tunnel"

export interface SessionContext {
  readonly local: Local
  readonly checks: Checks
  readonly direct: DirectService
  readonly clock: Clock
  readonly timing: Timing
  readonly log: (message: string) => void
  /** Something the status shows changed. */
  readonly changed: () => void
  /** The host-to-client path of `channel` changed: report it to the relay when it takes reports (§2.2). */
  readonly report: (channel: string) => void
  /** A fresh channel's first message asked to resume; true when a detached session took the channel (§3.8). */
  readonly resume: (fresh: RemoteSession, offer: string, proof: string) => boolean
  readonly closed: (session: RemoteSession) => void
}

/** The device a session serves, as the status lists it, without the fields the session computes. */
export type SessionDevice = Omit<RemoteDevice, "session" | "path" | "detached">

/** What a session does on the events whose handling depends on its lifecycle (State pattern). */
interface Lifecycle {
  readonly name: "attached" | "detached" | "closed"
  /** Whether it may make offers: only with a relay channel to switch on. */
  readonly offers: boolean
  relayClosed(code: number): void
  /** Every direct connection is gone after a loss. */
  directGone(lost?: Message): void
  attach(relay: RelayChannel, device: SessionDevice): boolean
}

let serial = 0

export class RemoteSession implements DirectOwner {
  readonly id = `rs_${Date.now().toString(36)}${(++serial).toString(36)}`
  private relay?: RelayChannel
  private info: SessionDevice
  private readonly tunnel: Tunnel
  private readonly relayPath = new RelayPath(() => this.relay)
  private readonly outbox: Outbox
  private readonly inbox: OrderedInbox
  private readonly connections = new Map<string, DirectConnection>()
  /** The newest connection the host moved to; the client is expected to follow until it moves elsewhere. */
  private latest?: DirectConnection
  private lifecycle: Lifecycle
  /** No relay message read yet: the first one may be `path.resume`. */
  private fresh = true
  /** Connections this session had and dropped: a late `path.switch` naming one is not answered (§3.6). */
  private readonly gone = new Set<string>()
  /** Waits for the client's side of a planned switch back the host started (§3.6). */
  private switchBack?: Timer
  /** `iroh` connections off a direct path, each with the time it has left to get back on one (§4.3 step 3). */
  private readonly offDirect = new Map<string, Timer>()

  constructor(
    private readonly context: SessionContext,
    relay: RelayChannel,
    device: SessionDevice,
  ) {
    this.info = device
    this.lifecycle = new Attached(this)
    this.bind(relay)
    this.tunnel = new Tunnel(context.local, context.checks, (frames) => this.outbox.send(frames))
    this.outbox = new Outbox(this.relayPath, { switched: (to) => this.switched(to) })
    this.inbox = new OrderedInbox({
      switchTarget: (message) => this.switchTarget(message),
      deliver: (message) => this.handle(message),
      moved: (path) => this.moved(path),
      overflow: (path) => this.overflow(path),
    })
  }

  get state() {
    return this.lifecycle.name
  }

  /** The relay channel's id, while the session has one. */
  get channel() {
    return this.relay?.id
  }

  /** The path the host writes on: the device's path in the status (§3.9). */
  get path(): PathKind {
    return this.outbox.path.kind
  }

  get device(): RemoteDevice {
    const network = this.connections.get(this.outbox.path.id)?.network
    return {
      ...this.info,
      session: this.id,
      path: this.path,
      ...(network ? { network } : {}),
      ...(this.lifecycle.name === "detached" ? { detached: true } : {}),
    }
  }

  /** The relay channel's next opened frame. */
  fromRelay(text: string) {
    const message = parseMessage(text)
    if (!message) return
    if (this.fresh) {
      this.fresh = false
      if (message.t === kinds.resume) return this.askResume(message)
    }
    // `path.resume` only opens a channel; `path.lost` is written by a peer whose direct path died, so it cannot wait
    // for its turn behind that path.
    if (message.t === kinds.resume) return void this.outbox.send([JSON.stringify(resumedMessage(false))])
    if (message.t === kinds.lost) return this.peerLost(message)
    this.inbox.receive(RELAY, message, text.length)
  }

  /** A verified direct connection for one of this session's offers (§3.5 step 3, §3.6). */
  adopt(verified: Verified) {
    if (!this.lifecycle.offers) return verified.stream.destroy()
    const connection = new DirectConnection(verified, this.context.clock, this.context.timing)
    this.connections.set(connection.id, connection)
    connection.start({
      message: (message, size) => this.fromDirect(connection, message, size),
      lost: (reason) => this.connectionLost(connection, reason),
      route: () => this.routeChanged(connection),
    })
    void connection.write([JSON.stringify(authMessage("host"))]).catch(() => {})
    this.latest = connection
    // Only direct (§4.3 step 3): an `iroh` connection still on an iroh relay carries nothing until it is direct.
    if (connection.direct)
      void this.outbox.switchTo(connection, JSON.stringify(switchMessage(connection.kind, connection.id)))
    else this.awaitDirect(connection)
  }

  /** The host's relay socket closed with `code` (§3.8). */
  relayClosed(code: number) {
    this.lifecycle.relayClosed(code)
  }

  /** Whether a live direct connection of this session used `offer`, so `path.resume` may name it. */
  resumableBy(offer: string) {
    return [...this.connections.values()].find((connection) => connection.offer === offer && connection.alive)
  }

  /** Takes a new relay channel on resume; false when the session cannot (it is not detached). */
  attach(relay: RelayChannel, device: SessionDevice) {
    return this.lifecycle.attach(relay, device)
  }

  /** Hands this fresh session's relay channel over to a resumed one and ends without a trace. */
  surrender(): RelayChannel | undefined {
    const relay = this.relay
    this.relay = undefined
    this.close()
    return relay
  }

  /**
   * Direct connections were turned off: back to the relay with a planned switch, or end if there is no relay. A client
   * that has not switched its own direction back within 10 s has lost the connection (§3.6).
   */
  directDisabled() {
    if (this.lifecycle.name === "detached") return this.close()
    this.planSwitchBack()
  }

  close() {
    if (this.lifecycle.name === "closed") return
    this.lifecycle = new Closed()
    this.switchBack?.cancel()
    this.clearOffDirect()
    this.tunnel.close()
    this.outbox.close()
    for (const connection of this.connections.values()) connection.close()
    this.connections.clear()
    this.latest = undefined
    this.context.direct.offers.revoke(this)
    if (this.relay) this.context.direct.channelClosed(this.relay.id, true)
    this.relay?.close()
    this.relay = undefined
    this.context.closed(this)
  }

  // --- Lifecycle helpers, used by the states.

  /** @internal */ become(lifecycle: Lifecycle) {
    this.lifecycle = lifecycle
    this.context.changed()
  }

  /** @internal The relay socket closed: the channel is gone, and so are its offers and allowlist entries (§4.2). */
  dropRelay() {
    this.context.direct.offers.revoke(this)
    if (this.relay) this.context.direct.channelClosed(this.relay.id)
    this.relay?.close()
    this.relay = undefined
  }

  /** @internal */ onDirect() {
    return this.outbox.path.kind !== "relay" && this.outbox.path.alive
  }

  /**
   * @internal Detached, the connection is the only way in: a client switch that was on its way on the old relay is
   * gone with it, so the host reads the connection from now on.
   */
  readDirect() {
    if (this.inbox.reading === RELAY && this.outbox.path.kind !== "relay") this.inbox.moveTo(this.outbox.path.id)
  }

  /** @internal */ resetToRelay(lost?: Message) {
    this.outbox.interrupt(this.relayPath, lost ? JSON.stringify(lost) : undefined)
    this.tunnel.reset()
    this.inbox.reset()
    this.context.log(`remote device ${this.info.name}: back on the relay`)
    this.pathChanged()
  }

  /** @internal */ resumeOn(relay: RelayChannel, device: SessionDevice) {
    this.bind(relay)
    this.fresh = false
    this.info = { ...device }
    void relay.send(JSON.stringify(resumedMessage(true))).catch(() => {})
    // Both directions stay on the direct connection.
    this.readDirect()
    this.context.log(`remote device ${this.info.name} resumed its direct connection`)
    this.pathChanged()
  }

  /** @internal */ timer(ms: number, run: () => void): Timer {
    return this.context.clock.after(ms, run)
  }

  /** @internal */ get grace() {
    return this.context.timing.grace
  }

  // --- Paths.

  private bind(relay: RelayChannel) {
    this.relay = relay
    relay.sink = (text) => this.fromRelay(text)
  }

  private askResume(message: Message) {
    const { offer, proof } = message
    if (typeof offer === "string" && typeof proof === "string" && this.context.resume(this, offer, proof)) return
    void this.outbox.send([JSON.stringify(resumedMessage(false))])
  }

  private fromDirect(connection: DirectConnection, message: Message, size: number) {
    // Kinds that only travel on the relay mean nothing here.
    if (message.t === kinds.lost || message.t === kinds.resume) return
    this.inbox.receive(connection.id, message, size)
  }

  private switchTarget(message: Message): string | null | undefined {
    if (message.t !== kinds.switch) return undefined
    const target = switchTarget(message)
    if (!target) return null
    if (target.path === RELAY) return RELAY
    const conn = target.conn ?? ""
    const connection = this.connections.get(conn)
    if (connection) return connection.alive && connection.kind === target.path ? connection.id : null
    // A connection the host never had: the client writes where nothing reads, so both go back to the relay. One it
    // already dropped needs nothing: the client has, or will have, the host's path.lost for it.
    if (!this.gone.has(conn)) queueMicrotask(() => this.notConnected(conn))
    return null
  }

  /** The client switched to a connection the host does not have (§3.6): `path.lost`, then both on the relay. */
  private notConnected(conn: string) {
    if (this.lifecycle.name === "closed" || this.gone.has(conn)) return
    this.remember(conn)
    this.context.log(`remote device ${this.info.name}: switched to a connection this computer does not have`)
    this.dropDirect()
    this.lifecycle.directGone(lostMessage(conn, "not connected"))
  }

  private remember(conn: string) {
    this.gone.add(conn)
    if (this.gone.size > 16) this.gone.delete(this.gone.values().next().value!)
  }

  private handle(message: Message) {
    if (message.t === kinds.hello) return void this.hello(message)
    // Other `path.*` kinds go the other way, belong to a later phase, or are unknown: ignored, like any unknown kind.
    if (isPathMessage(message)) return
    this.tunnel.receiveMessage(message)
  }

  private async hello(message: Message) {
    const paths = helloPaths(message)
    if (!paths) return
    const reply = this.lifecycle.offers
      ? await this.context.direct.offer(this, { paths, endpoint: helloEndpoint(message) })
      : refusalMessage(this.context.direct.isEnabled ? "unavailable" : "disabled")
    if (this.lifecycle.name !== "closed") await this.outbox.send([JSON.stringify(reply)])
  }

  /** The client's direction moved; following it back to the relay lets the connection close. */
  private moved(path: string) {
    if (path === RELAY) {
      this.switchBack?.cancel()
      this.switchBack = undefined
    }
    if (path === RELAY && this.outbox.destination.kind !== "relay") {
      this.latest = undefined
      void this.outbox.switchTo(this.relayPath, JSON.stringify(switchMessage("relay")))
    }
    this.retireUnused()
  }

  /** The host's direction moved: tell the relay, update the status, close what neither direction uses. */
  private switched(to: PathTransport) {
    this.context.log(
      `remote device ${this.info.name}: ${to.kind === "relay" ? "back on the relay" : `direct connection (${to.kind})`}`,
    )
    this.pathChanged()
    this.retireUnused()
  }

  private pathChanged() {
    if (this.relay) this.context.report(this.relay.id)
    this.context.changed()
  }

  private inUse(connection: DirectConnection) {
    return (
      connection === this.latest ||
      this.outbox.path === connection ||
      this.outbox.destination === connection ||
      this.inbox.reading === connection.id
    )
  }

  /** Planned close of every connection neither direction uses any more (§3.6: when both directions are back). */
  private retireUnused() {
    for (const connection of [...this.connections.values()])
      if (!this.inUse(connection)) {
        this.connections.delete(connection.id)
        this.remember(connection.id)
        connection.retire()
        this.inbox.forget(connection.id)
      }
  }

  private connectionLost(connection: DirectConnection, reason: string) {
    if (this.connections.get(connection.id) !== connection) return
    if (this.plannedEnd(connection)) return this.ended(connection)
    const used = this.inUse(connection)
    this.connections.delete(connection.id)
    this.remember(connection.id)
    this.inbox.forget(connection.id)
    if (!used) return
    this.context.log(`remote device ${this.info.name}: direct connection lost (${reason})`)
    this.dropDirect()
    this.lifecycle.directGone(lostMessage(connection.id, reason))
  }

  /**
   * Whether a connection that closed was already being left with a planned switch (§3.6): the host had handed its
   * `path.switch` away to it, or the client's switch away was read and the host's direction is leaving it too. A peer
   * closes as soon as it reads the other side's switch, which can land before the host's write of it has returned.
   */
  private plannedEnd(connection: DirectConnection) {
    if (this.outbox.handedSwitch(connection)) return true
    const hostLeaving = this.outbox.path !== connection || this.outbox.destination !== connection
    return hostLeaving && this.inbox.reading !== connection.id
  }

  /** The end of a planned switch: both directions go on where they were switching to, with nothing lost or reset. */
  private ended(connection: DirectConnection) {
    this.offDirect.get(connection.id)?.cancel()
    this.offDirect.delete(connection.id)
    this.connections.delete(connection.id)
    this.remember(connection.id)
    if (this.latest === connection) this.latest = undefined
    // A client that closed right after reading the host's switch writes on the relay from now on.
    this.inbox.forget(connection.id)
    this.outbox.leave(connection)
    this.context.log(`remote device ${this.info.name}: direct connection closed after a switch`)
    this.retireUnused()
  }

  private peerLost(message: Message) {
    const connection = typeof message.conn === "string" ? this.connections.get(message.conn) : undefined
    if (!connection) return
    const used = this.inUse(connection)
    connection.close()
    this.connections.delete(connection.id)
    this.remember(connection.id)
    this.inbox.forget(connection.id)
    if (!used) return
    this.context.log(`remote device ${this.info.name}: its direct connection was lost`)
    this.dropDirect()
    this.lifecycle.directGone()
  }

  private overflow(path: string) {
    const connection = this.connections.get(path === RELAY ? this.inbox.reading : path)
    connection?.fail("overflow")
  }

  /** After a loss every direct connection closes: the client asks for a new offer when it wants one. */
  private dropDirect() {
    for (const connection of this.connections.values()) {
      this.remember(connection.id)
      connection.close()
    }
    this.connections.clear()
    this.latest = undefined
    this.switchBack?.cancel()
    this.switchBack = undefined
    this.clearOffDirect()
  }

  /**
   * Back to the relay with a planned switch (§3.6): direct connections turned off, or an `iroh` connection stuck on an
   * iroh relay. A client that has not switched its own direction back within 10 s has lost the connection.
   */
  private planSwitchBack() {
    if (this.outbox.destination.kind !== "relay") {
      this.latest = undefined
      void this.outbox.switchTo(this.relayPath, JSON.stringify(switchMessage("relay")))
    }
    if (this.inbox.reading === RELAY || this.switchBack) return
    this.switchBack = this.context.clock.after(this.context.timing.switchBack, () => {
      this.switchBack = undefined
      if (this.inbox.reading !== RELAY) this.connections.get(this.inbox.reading)?.fail("timeout")
    })
  }

  // --- The only-direct rule of `iroh` (§4.3 step 3).

  /** A connection off a direct path has `directWait` to get on one; the timer runs once per stretch off it. */
  private awaitDirect(connection: DirectConnection) {
    if (this.offDirect.has(connection.id)) return
    this.offDirect.set(
      connection.id,
      this.context.clock.after(this.context.timing.directWait, () => {
        this.offDirect.delete(connection.id)
        if (this.connections.get(connection.id) === connection && !connection.direct) this.notDirect(connection)
      }),
    )
  }

  private routeChanged(connection: DirectConnection) {
    if (this.connections.get(connection.id) !== connection || !connection.alive) return
    if (!connection.direct) {
      this.awaitDirect(connection)
      return this.context.changed()
    }
    this.offDirect.get(connection.id)?.cancel()
    this.offDirect.delete(connection.id)
    // Direct now: the connection the host chose last takes its direction, if it is not there yet.
    if (connection === this.latest && this.lifecycle.name === "attached" && this.outbox.destination !== connection)
      void this.outbox.switchTo(connection, JSON.stringify(switchMessage(connection.kind, connection.id)))
    this.context.changed()
  }

  /**
   * An `iroh` connection was off a direct path for `directWait`: one that carries nothing closes; one in use goes back
   * to the relay with a planned switch and closes once both directions are back (a detached session has no relay to
   * go back to, so it ends).
   */
  private notDirect(connection: DirectConnection) {
    this.context.log(`remote device ${this.info.name}: the internet connection is not direct, back on the relay`)
    const carrying = this.outbox.path === connection || this.outbox.destination === connection
    if (!carrying && this.inbox.reading !== connection.id) {
      if (this.latest === connection) this.latest = undefined
      return this.retireUnused()
    }
    if (this.lifecycle.name === "detached") return this.close()
    this.planSwitchBack()
  }

  private clearOffDirect() {
    for (const timer of this.offDirect.values()) timer.cancel()
    this.offDirect.clear()
  }
}

/** With a relay channel: the normal state. */
class Attached implements Lifecycle {
  readonly name = "attached"
  readonly offers = true

  constructor(private readonly session: RemoteSession) {}

  relayClosed(code: number) {
    const direct = code !== 4401 && this.session.onDirect()
    this.session.dropRelay()
    if (!direct) return this.session.close()
    this.session.become(new Detached(this.session))
    this.session.readDirect()
  }

  directGone(lost?: Message) {
    this.session.resetToRelay(lost)
  }

  attach() {
    return false
  }
}

/** The relay socket closed while the host wrote on a direct path: the session waits for `path.resume` (§3.8). */
class Detached implements Lifecycle {
  readonly name = "detached"
  readonly offers = false
  private readonly timer: Timer

  constructor(private readonly session: RemoteSession) {
    this.timer = session.timer(session.grace, () => {
      if (session.state === "detached") session.close()
    })
  }

  relayClosed() {}

  directGone() {
    this.timer.cancel()
    this.session.close()
  }

  attach(relay: RelayChannel, device: SessionDevice) {
    this.timer.cancel()
    this.session.become(new Attached(this.session))
    this.session.resumeOn(relay, device)
    return true
  }
}

class Closed implements Lifecycle {
  readonly name = "closed"
  readonly offers = false
  relayClosed() {}
  directGone() {}
  attach() {
    return false
  }
}
