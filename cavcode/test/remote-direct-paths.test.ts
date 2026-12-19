// The pieces that keep messages in order across paths (DIRECT.md §3.6–3.7): the inbox, the outbox, and a direct
// connection's frames, keepalive and losses, with a clock moved by hand.
import { expect, test } from "bun:test"
import { DirectConnection } from "../src/remote/direct/connection"
import { OrderedInbox } from "../src/remote/direct/inbox"
import { Outbox } from "../src/remote/direct/outbox"
import { PathClosed, type PathTransport } from "../src/remote/direct/paths"
import { limits, type Message, RELAY, timing } from "../src/remote/direct/protocol"
import { FakeClock, settle, verifiedPair } from "./lib/direct"

function inbox(known = new Set(["conn-a", "conn-b"])) {
  const delivered: string[] = []
  const moves: string[] = []
  const overflows: string[] = []
  const box = new OrderedInbox(
    {
      switchTarget: (message) =>
        message.t !== "path.switch"
          ? undefined
          : message.path === "relay"
            ? RELAY
            : known.has(String(message.conn))
              ? String(message.conn)
              : null,
      deliver: (message) => delivered.push(String(message.n)),
      moved: (path) => moves.push(path),
      overflow: (path) => overflows.push(path),
    },
    100,
  )
  return { box, delivered, moves, overflows }
}

const m = (n: number | string): Message => ({ t: "req", n })
const to = (conn: string): Message => ({ t: "path.switch", v: 1, path: conn === RELAY ? "relay" : "lan", conn })

test("messages that arrive on the direct path before the relay's switch wait for it, then come in order", () => {
  const { box, delivered, moves } = inbox()
  box.receive(RELAY, m(1), 10)
  box.receive("conn-a", m(3), 10)
  box.receive("conn-a", m(4), 10)
  box.receive(RELAY, m(2), 10)
  expect(delivered).toEqual(["1", "2"])
  box.receive(RELAY, to("conn-a"), 10)
  expect(delivered).toEqual(["1", "2", "3", "4"])
  expect(moves).toEqual(["conn-a"])
  expect(box.reading).toBe("conn-a")
  // Relay messages after a planned switch back wait for the direct path's own switch.
  box.receive(RELAY, m(6), 10)
  box.receive("conn-a", m(5), 10)
  box.receive("conn-a", to(RELAY), 10)
  expect(delivered).toEqual(["1", "2", "3", "4", "5", "6"])
  expect(box.reading).toBe(RELAY)
})

test("a switch among held messages is followed, and a switch to an unknown connection is ignored", () => {
  const { box, delivered } = inbox()
  box.receive("conn-a", m(2), 10)
  box.receive("conn-a", to(RELAY), 10)
  box.receive(RELAY, to("conn-x"), 10)
  box.receive(RELAY, m(1), 10)
  expect(box.reading).toBe(RELAY)
  box.receive(RELAY, to("conn-a"), 10)
  // conn-a's held messages: 2, then its switch back to the relay.
  expect(delivered).toEqual(["1", "2"])
  expect(box.reading).toBe(RELAY)
})

test("more than the limit waiting on a path overflows; a gone path is forgotten; reset keeps the relay's", () => {
  const { box, delivered, overflows } = inbox()
  box.receive("conn-a", m(1), 60)
  box.receive("conn-a", m(2), 60)
  expect(overflows).toEqual(["conn-a"])
  box.receive(RELAY, to("conn-b"), 1)
  box.receive(RELAY, m(9), 1)
  box.forget("conn-b")
  expect(box.reading).toBe(RELAY)
  expect(delivered).toEqual(["9"])
  box.receive(RELAY, to("conn-a"), 1)
  box.receive(RELAY, m(10), 1)
  box.receive("conn-a", m(11), 1)
  box.reset()
  expect(delivered).toEqual(["9", "11", "10"])
})

class FakePath implements PathTransport {
  readonly written: string[] = []
  alive = true
  gate?: Promise<void>

  constructor(
    readonly id: string,
    readonly kind: "relay" | "lan" = id === RELAY ? "relay" : "lan",
  ) {}

  async write(frames: readonly string[]) {
    await this.gate
    if (!this.alive) throw new PathClosed(this.id)
    this.written.push(...frames)
  }
}

test("a switch is the last message on the old path; a loss sends path.lost first and drops queued switches", async () => {
  const relay = new FakePath(RELAY)
  const lan = new FakePath("conn-a")
  const switched: string[] = []
  const outbox = new Outbox(relay, { switched: (path) => switched.push(path.id) })
  void outbox.send(["one"])
  void outbox.switchTo(lan, "switch-lan")
  expect(outbox.destination).toBe(lan)
  await outbox.send(["two", "three"])
  expect(relay.written).toEqual(["one", "switch-lan"])
  expect(lan.written).toEqual(["two", "three"])
  expect(switched).toEqual(["conn-a"])

  // A loss while a switch back waits in the queue.
  let open!: () => void
  lan.gate = new Promise((resolve) => (open = resolve))
  void outbox.send(["four"])
  void outbox.switchTo(relay, "switch-relay")
  lan.alive = false
  outbox.interrupt(relay, "lost")
  open()
  await outbox.send(["five"])
  expect(relay.written).toEqual(["one", "switch-lan", "lost", "five"])
  expect(lan.written).toEqual(["two", "three"])
  expect(outbox.path).toBe(relay)
  expect(switched).toEqual(["conn-a"])
})

test("a switch being written when a loss comes does not take effect", async () => {
  const relay = new FakePath(RELAY)
  const lan = new FakePath("conn-a")
  const outbox = new Outbox(relay, { switched: () => {} })
  let open!: () => void
  relay.gate = new Promise((resolve) => (open = resolve))
  const switching = outbox.switchTo(lan, "switch-lan")
  await settle()
  outbox.interrupt(relay, "lost")
  open()
  await switching
  await outbox.send(["after"])
  expect(outbox.path).toBe(relay)
  expect(relay.written).toEqual(["switch-lan", "lost", "after"])
})

function open() {
  const clock = new FakeClock()
  const { verified, app } = verifiedPair()
  const connection = new DirectConnection(verified, clock, timing)
  const messages: Message[] = []
  const lost: string[] = []
  connection.start({ message: (message) => messages.push(message), lost: (reason) => lost.push(reason) })
  return {
    clock,
    connection,
    app,
    messages,
    lost,
    stream: verified.stream as ReturnType<typeof verifiedPair>["app"]["stream"],
  }
}

test("a direct connection delivers frames, answers pings, and pings after 15 s without sending", async () => {
  const { clock, connection, app, messages } = open()
  app.send({ t: "req", id: 1 })
  app.send({ t: "path.ping", v: 1 })
  app.send({ t: "path.pong", v: 1 })
  await settle()
  expect(messages).toEqual([{ t: "req", id: 1 }])
  expect(app.received).toEqual([{ t: "path.pong", v: 1 }])
  await connection.write(['{"t":"res","id":1}'])
  clock.advance(14_999)
  await settle()
  expect(app.received).toHaveLength(2)
  app.send({ t: "req", id: 2 })
  await settle()
  clock.advance(1)
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.ping", v: 1 })
  connection.close()
})

test("45 s with nothing received is a loss; so is a frame that does not open, a close, and a slow peer", async () => {
  const silent = open()
  for (let i = 0; i < 3; i++) {
    silent.clock.advance(15_000)
    await settle()
  }
  expect(silent.lost).toEqual(["silent"])
  expect(silent.connection.alive).toBe(false)

  const garbled = open()
  garbled.app.stream.write(new Uint8Array([0, 0, 0, 20, ...new Uint8Array(20)]))
  await settle()
  expect(garbled.lost).toEqual(["protocol"])

  const closed = open()
  closed.app.stream.destroy()
  await settle()
  expect(closed.lost).toEqual(["closed"])

  const slow = open()
  slow.stream.backlog = limits.writeMax + 1
  await slow.connection.write(['{"t":"evt"}'])
  expect(slow.lost).toEqual(["slow"])
  await expect(slow.connection.write(['{"t":"evt"}'])).rejects.toThrow(PathClosed)
})

test("a write waits while the socket is backed up, and a planned close reports no loss", async () => {
  const { connection, stream, lost } = open()
  stream.backlog = limits.writeHighWater + 1
  let done = false
  const writing = connection.write(['{"t":"evt"}']).then(() => (done = true))
  await settle()
  expect(done).toBe(false)
  stream.drain()
  await writing
  connection.retire()
  await settle()
  expect(lost).toEqual([])
  expect(stream.ended).toBe(true)
})
