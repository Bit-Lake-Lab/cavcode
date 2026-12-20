// A remote session on its own (DIRECT.md §3.5–3.8), with an in-memory relay channel, an in-memory direct connection
// and a clock moved by hand: switching, ordering, loss and reset, grace, resume, refusals, and old clients.
import { expect, test } from "bun:test"
import type { Cipher } from "../src/remote/crypto"
import type { ServerFactory } from "../src/remote/direct/listener"
import { timing, type Message } from "../src/remote/direct/protocol"
import { DirectService } from "../src/remote/direct/service"
import { RelayChannel } from "../src/remote/relay-channel"
import { RemoteSession, type SessionContext } from "../src/remote/session"
import type { Local } from "../src/remote/tunnel"
import { FakeClock, settle, verifiedPair } from "./lib/direct"

/** A cipher that seals nothing: the relay's own crypto has its tests; here only the order matters. */
const plain = { seal: async (text: string) => text, open: async (payload: string) => payload } as unknown as Cipher

function relayChannel(id: string) {
  const out: Message[] = []
  const channel = new RelayChannel(
    id,
    plain,
    (message) => out.push(JSON.parse(String(message.payload))),
    () => {},
  )
  return { channel, out, send: (message: Message) => channel.receive(JSON.stringify(message)) }
}

function setup(options: { resume?: SessionContext["resume"] } = {}) {
  const clock = new FakeClock()
  const servers: ServerFactory = { listen: async () => ({ port: 50731, close: () => {} }) }
  const direct = new DirectService({
    clock,
    servers,
    addresses: async () => [{ host: "192.168.0.62", bind: "192.168.0.62" }],
  })
  const requests: string[] = []
  const aborted: string[] = []
  const local: Local = {
    async request(method, path) {
      requests.push(`${method} ${path}`)
      return { status: 200, body: { path } }
    },
    async *stream(path, _query, signal) {
      yield { type: "server.connected" }
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
      aborted.push(path)
    },
  }
  const reports: string[] = []
  const closed: RemoteSession[] = []
  const context: SessionContext = {
    local,
    checks: { projects: async () => [] },
    direct,
    clock,
    timing,
    log: () => {},
    changed: () => {},
    report: (channel) => reports.push(channel),
    resume: options.resume ?? (() => false),
    closed: (session) => closed.push(session),
  }
  const relay = relayChannel("ch_1")
  const device = { channel: "ch_1", id: "dev_phone", name: "Pixel 9", platform: "android", since: 0 }
  const session = new RemoteSession(context, relay.channel, device)
  return { clock, direct, session, relay, requests, aborted, reports, closed, context, device }
}

/** A session whose host-to-client direction is on a fresh LAN connection; the client's direction is still on the relay. */
async function switched(env: ReturnType<typeof setup>) {
  const pair = verifiedPair()
  env.session.adopt(pair.verified)
  await settle()
  return pair
}

const req = (id: number, path = "/api/session"): Message => ({ t: "req", id, method: "GET", path })

test("a client that never says path.hello is served on the relay as before", async () => {
  const env = setup()
  env.relay.send(req(1))
  await settle()
  expect(env.relay.out).toEqual([{ t: "res", id: 1, status: 200, body: { path: "/api/session" } }])
  expect(env.session.path).toBe("relay")
  expect(env.reports).toEqual([])
  expect(env.direct.listening).toBeUndefined()
})

test("path.hello gets an offer on the path the client reads", async () => {
  const env = setup()
  env.relay.send({ t: "path.hello", v: 1, paths: ["lan"] })
  await settle()
  expect(env.relay.out[0]).toMatchObject({ t: "path.offer", v: 1, lan: [{ host: "192.168.0.62", port: 50731 }] })
  // A hello of another version is not one this host understands.
  env.relay.send({ t: "path.hello", v: 2, paths: ["lan"] })
  await settle()
  expect(env.relay.out).toHaveLength(1)
})

test("the host answers path.auth on the connection, then writes path.switch as its last relay message", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  expect(app.received[0]).toEqual({ t: "path.auth", v: 1, role: "host" })
  expect(env.relay.out.at(-1)).toEqual({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  expect(env.session.path).toBe("lan")
  expect(env.reports).toEqual(["ch_1"])
  // The client's direction is still on the relay: its requests there are answered on the direct connection.
  env.relay.send(req(1))
  await settle()
  expect(app.received.at(-1)).toMatchObject({ t: "res", id: 1 })
  const relayCount = env.relay.out.length
  // What the client writes on the connection before its switch waits for it.
  const served = env.requests.length
  app.send(req(2))
  await settle()
  expect(env.requests).toHaveLength(served)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  expect(env.requests).toHaveLength(served + 1)
  expect(app.received.at(-1)).toMatchObject({ t: "res", id: 2 })
  expect(env.relay.out).toHaveLength(relayCount)
})

test("a lost connection writes path.lost first on the relay, ends streams without end, and keeps answering", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  app.send({ t: "sub", id: 3, path: "/api/event" })
  await settle()
  expect(app.received.at(-1)).toMatchObject({ t: "evt", id: 3 })
  const before = env.relay.out.length
  app.stream.destroy()
  await settle()
  expect(env.relay.out[before]).toEqual({ t: "path.lost", v: 1, conn: verified.conn, reason: "closed" })
  expect(env.aborted).toEqual(["/api/event"])
  expect([...env.relay.out, ...app.received].some((message) => message.t === "end")).toBe(false)
  expect(env.session.path).toBe("relay")
  env.relay.send(req(4))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 4 })
})

test("the client's path.lost on the relay is read at once, even while the host reads the connection", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  env.relay.send({ t: "path.lost", v: 1, conn: verified.conn, reason: "network" })
  await settle()
  expect(env.session.path).toBe("relay")
  expect((verified.stream as typeof app.stream).destroyed).toBe(true)
  // The host does not answer a peer's path.lost with its own.
  expect(env.relay.out.filter((message) => message.t === "path.lost")).toEqual([])
  env.relay.send(req(5))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 5 })
})

test("more than 16 MiB waiting on the connection before the client's switch drops it as lost", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  const chunk = "x".repeat(1_000_000)
  for (let i = 0; i < 17; i++) app.send({ t: "frag", more: true, data: chunk })
  await settle()
  expect(env.relay.out.at(-1)).toEqual({ t: "path.lost", v: 1, conn: verified.conn, reason: "overflow" })
})

test("relay closed on a direct path: detached for the grace period, then closed", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.session.relayClosed(1001)
  expect(env.session.state).toBe("detached")
  expect(env.session.device).toMatchObject({ detached: true, path: "lan" })
  // Still served on the connection, which is now the only way in, even though the client's switch never came;
  // offers are refused without a relay to switch on.
  app.send({ t: "path.hello", v: 1, paths: ["lan"] })
  app.send(req(6))
  await settle()
  expect(app.received).toContainEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect(app.received.at(-1)).toMatchObject({ t: "res", id: 6 })
  // The app keeps the connection alive; the grace period still ends it.
  for (let elapsed = 0; elapsed < timing.grace - 10_000; elapsed += 10_000) {
    app.send({ t: "path.ping", v: 1 })
    await settle()
    env.clock.advance(10_000)
  }
  expect(env.session.state).toBe("detached")
  app.send({ t: "path.ping", v: 1 })
  await settle()
  env.clock.advance(10_000)
  expect(env.session.state).toBe("closed")
  expect(env.closed).toEqual([env.session])
  expect((verified.stream as typeof app.stream).destroyed).toBe(true)
})

test("4401, or a relay that closes while the host writes on the relay, ends the session", async () => {
  const revoked = setup()
  await switched(revoked)
  revoked.session.relayClosed(4401)
  expect(revoked.session.state).toBe("closed")
  const onRelay = setup()
  onRelay.session.relayClosed(1001)
  expect(onRelay.session.state).toBe("closed")
})

test("a detached session that loses its connection closes", async () => {
  const env = setup()
  const { app } = await switched(env)
  env.session.relayClosed(1001)
  app.stream.destroy()
  await settle()
  expect(env.session.state).toBe("closed")
})

test("resume: a new channel takes over, path.resumed goes on it, and both directions stay direct", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.session.relayClosed(1006)
  expect(env.session.resumableBy(verified.offer)).toBeDefined()
  expect(env.session.resumableBy("other")).toBeUndefined()
  const next = relayChannel("ch_2")
  expect(env.session.attach(next.channel, { ...env.device, channel: "ch_2", fingerprint: "aaaa bbbb cccc dddd" })).toBe(
    true,
  )
  await settle()
  expect(next.out).toEqual([{ t: "path.resumed", v: 1, ok: true }])
  expect(env.session.state).toBe("attached")
  expect(env.session.device).toMatchObject({ channel: "ch_2", path: "lan", fingerprint: "aaaa bbbb cccc dddd" })
  expect(env.session.device.detached).toBeUndefined()
  expect(env.reports.at(-1)).toBe("ch_2")
  // The client never switched on the old relay; resumed, the host reads the connection.
  app.send(req(7))
  await settle()
  expect(app.received.at(-1)).toMatchObject({ t: "res", id: 7 })
  expect(next.out).toHaveLength(1)
  // An attached session cannot be attached again.
  expect(env.session.attach(relayChannel("ch_3").channel, env.device)).toBe(false)
})

test("path.resume answers ok:false unless the host takes it, and only as a channel's first message", async () => {
  const asked: string[] = []
  const env = setup({ resume: (_fresh, offer, proof) => (asked.push(`${offer} ${proof}`), false) })
  env.relay.send({ t: "path.resume", v: 1, offer: "o", proof: "p" })
  await settle()
  expect(asked).toEqual(["o p"])
  expect(env.relay.out).toEqual([{ t: "path.resumed", v: 1, ok: false }])
  env.relay.send({ t: "path.resume", v: 1, offer: "o", proof: "p" })
  await settle()
  expect(asked).toHaveLength(1)
  expect(env.relay.out).toEqual([
    { t: "path.resumed", v: 1, ok: false },
    { t: "path.resumed", v: 1, ok: false },
  ])
})

test("direct turned off: a planned switch back on the connection, which closes once the client follows", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  env.session.directDisabled()
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  expect(env.session.path).toBe("relay")
  expect(app.stream.ended).toBe(false)
  app.send({ t: "path.switch", v: 1, path: "relay" })
  await settle()
  // Both directions are back: the host ends the connection, a planned close without path.lost.
  expect((verified.stream as typeof app.stream).ended).toBe(true)
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
  env.relay.send(req(8))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 8 })
})

test("the client moving back to the relay is followed, and the connection closes", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  app.send({ t: "path.switch", v: 1, path: "relay" })
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  expect(env.session.path).toBe("relay")
  expect((verified.stream as typeof app.stream).ended).toBe(true)
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
})

test("closing the session closes its connection and revokes its offers", async () => {
  const env = setup()
  env.relay.send({ t: "path.hello", v: 1, paths: ["lan"] })
  await settle()
  const { app, verified } = await switched(env)
  env.session.close()
  await settle()
  expect(env.direct.offers.hasOpen()).toBe(false)
  expect(env.closed).toEqual([env.session])
  expect((verified.stream as typeof app.stream).destroyed).toBe(true)
})

test("a hello of this version without a list of paths still gets an answer", async () => {
  const env = setup()
  env.relay.send({ t: "path.hello", v: 1 })
  await settle()
  expect(env.relay.out).toEqual([{ t: "path.offer", v: 1, refused: "unavailable" }])
})

test("a switch to a connection the host never had is answered with path.lost, and both go back to the relay", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: "bm90LWEtY29ubmVjdGlvbg" })
  await settle()
  expect(env.relay.out.at(-1)).toEqual({
    t: "path.lost",
    v: 1,
    conn: "bm90LWEtY29ubmVjdGlvbg",
    reason: "not connected",
  })
  expect(env.session.path).toBe("relay")
  expect((verified.stream as typeof app.stream).destroyed).toBe(true)
  env.relay.send(req(9))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 9 })
})

test("a late switch to a connection the host already dropped is not answered again", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  app.stream.destroy()
  await settle()
  const lost = env.relay.out.filter((message) => message.t === "path.lost")
  expect(lost).toEqual([{ t: "path.lost", v: 1, conn: verified.conn, reason: "closed" }])
  // The client's switch crossed the host's path.lost on the relay.
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  env.relay.send(req(10))
  await settle()
  expect(env.relay.out.filter((message) => message.t === "path.lost")).toHaveLength(1)
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 10 })
})

test("a planned switch back the client does not follow within 10 s is a loss", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  env.session.directDisabled()
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  app.send({ t: "path.ping", v: 1 })
  await settle()
  env.clock.advance(timing.switchBack - 1)
  await settle()
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
  env.clock.advance(1)
  await settle()
  expect(env.relay.out.at(-1)).toEqual({ t: "path.lost", v: 1, conn: verified.conn, reason: "timeout" })
  expect((verified.stream as typeof app.stream).destroyed).toBe(true)
})

test("a planned switch back the client follows in time is not a loss", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  env.session.directDisabled()
  await settle()
  app.send({ t: "path.switch", v: 1, path: "relay" })
  await settle()
  env.clock.advance(timing.switchBack)
  await settle()
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
  expect((verified.stream as typeof app.stream).ended).toBe(true)
})

test("a client that closes as soon as it reads the host's answering switch ends a planned switch, not a loss", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  app.send({ t: "sub", id: 3, path: "/api/event" })
  await settle()
  expect(app.received.at(-1)).toMatchObject({ t: "evt", id: 3 })
  // The socket is backed up, so the host's write of its switch has not returned when the client reads it and closes.
  const host = verified.stream as typeof app.stream
  host.backlog = 2 * 1024 * 1024
  app.send({ t: "path.switch", v: 1, path: "relay" })
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  app.stream.destroy()
  await settle()
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
  expect(env.aborted).toEqual([])
  expect(env.session.path).toBe("relay")
  expect(env.reports.at(-1)).toBe("ch_1")
  // The subscription and the requests go on over the relay.
  env.relay.send(req(4))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 4 })
  expect(env.relay.out.some((message) => message.t === "end")).toBe(false)
})

test("a client that closes right after reading the host's planned switch back loses nothing", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  app.send({ t: "sub", id: 3, path: "/api/event" })
  await settle()
  const host = verified.stream as typeof app.stream
  host.backlog = 2 * 1024 * 1024
  env.session.directDisabled()
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  // The client closes without writing its own switch on the connection: it writes on the relay from now on.
  app.stream.destroy()
  await settle()
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
  expect(env.aborted).toEqual([])
  expect(env.session.path).toBe("relay")
  env.relay.send(req(5))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 5 })
  // The switch back is over: its 10 s wait does not turn into a loss.
  env.clock.advance(timing.switchBack)
  await settle()
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
})

test("a connection that closes while both directions still use it is still a loss", async () => {
  const env = setup()
  const { app, verified } = await switched(env)
  env.relay.send({ t: "path.switch", v: 1, path: "lan", conn: verified.conn })
  await settle()
  const host = verified.stream as typeof app.stream
  host.backlog = 2 * 1024 * 1024
  app.stream.destroy()
  await settle()
  expect(env.relay.out.at(-1)).toEqual({ t: "path.lost", v: 1, conn: verified.conn, reason: "closed" })
})

// --- The only-direct rule of `iroh` (DIRECT.md §4.3 step 3).

test("an iroh connection through an iroh relay carries nothing until its path is direct", async () => {
  const env = setup()
  const { app, verified } = verifiedPair("iroh", { direct: false })
  env.session.adopt(verified)
  await settle()
  expect(app.received[0]).toEqual({ t: "path.auth", v: 1, role: "host" })
  expect(env.relay.out.some((message) => message.t === "path.switch")).toBe(false)
  expect(env.session.path).toBe("relay")
  ;(verified.stream as typeof app.stream).setRoute(true, "public")
  await settle()
  expect(env.relay.out.at(-1)).toEqual({ t: "path.switch", v: 1, path: "iroh", conn: verified.conn })
  expect(env.session.path).toBe("iroh")
  expect(env.session.device.network).toBe("public")
})

test("an iroh connection that is not direct within 10 s closes, and the session stays on the relay", async () => {
  const env = setup()
  const { app, verified } = verifiedPair("iroh", { direct: false })
  env.session.adopt(verified)
  await settle()
  env.clock.advance(timing.directWait)
  await settle()
  expect((verified.stream as typeof app.stream).ended).toBe(true)
  expect(env.relay.out.some((message) => message.t === "path.lost" || message.t === "path.switch")).toBe(false)
  env.relay.send(req(1))
  await settle()
  expect(env.relay.out.at(-1)).toMatchObject({ t: "res", id: 1 })
})

test("an iroh path back through an iroh relay for 10 s goes back to the relay with a planned switch", async () => {
  const env = setup()
  const { app, verified } = verifiedPair("iroh", { direct: true })
  env.session.adopt(verified)
  await settle()
  env.relay.send({ t: "path.switch", v: 1, path: "iroh", conn: verified.conn })
  await settle()
  const host = verified.stream as typeof app.stream
  // A short stretch through a relay changes nothing.
  host.setRoute(false)
  env.clock.advance(timing.directWait - 1_000)
  host.setRoute(true)
  env.clock.advance(5_000)
  await settle()
  expect(app.received.some((message) => message.t === "path.switch")).toBe(false)
  host.setRoute(false)
  env.clock.advance(timing.directWait)
  await settle()
  expect(app.received.at(-1)).toEqual({ t: "path.switch", v: 1, path: "relay" })
  expect(env.session.path).toBe("relay")
  app.send({ t: "path.switch", v: 1, path: "relay" })
  await settle()
  expect(host.ended).toBe(true)
  expect(env.relay.out.some((message) => message.t === "path.lost")).toBe(false)
})

test("a detached session whose iroh path stays on an iroh relay for 10 s ends", async () => {
  const env = setup()
  const { app, verified } = verifiedPair("iroh", { direct: true })
  env.session.adopt(verified)
  await settle()
  env.relay.send({ t: "path.switch", v: 1, path: "iroh", conn: verified.conn })
  await settle()
  env.session.relayClosed(1001)
  expect(env.session.state).toBe("detached")
  ;(verified.stream as typeof app.stream).setRoute(false)
  env.clock.advance(timing.directWait)
  await settle()
  expect(env.closed).toEqual([env.session])
})

test("a relay socket that drops leaves what its channel admitted open; a session that closes closes it", async () => {
  const env = setup()
  const forgotten: [string, boolean | undefined][] = []
  env.direct.channelClosed = (channel, closeOpen) => void forgotten.push([channel, closeOpen])
  env.relay.send({ t: "path.hello", v: 1, paths: ["lan"] })
  await settle()
  // A detached session lives on its connection for the grace period: the allowlist forgets the channel, nothing more.
  env.session.relayClosed(1001)
  expect(forgotten).toEqual([["ch_1", undefined]])
  expect(env.direct.offers.hasOpen()).toBe(false)
  const other = setup()
  const closed: [string, boolean | undefined][] = []
  other.direct.channelClosed = (channel, closeOpen) => void closed.push([channel, closeOpen])
  // The relay closed the channel (DIRECT.md §1 rule 8): what it admitted closes at once.
  other.session.close()
  expect(closed).toEqual([["ch_1", true]])
})
