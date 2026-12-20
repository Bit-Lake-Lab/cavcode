// Offers (DIRECT.md §3.2, §1 rule 4) and the host's direct service: limits, expiry, single use, refusals, and a
// listener that starts with the first offer and stops when nothing needs it.
import { expect, test } from "bun:test"
import type { ServerFactory } from "../src/remote/direct/listener"
import { OfferRegistry } from "../src/remote/direct/offers"
import { DirectService, type DirectOwner } from "../src/remote/direct/service"
import type { ByteStream } from "../src/remote/direct/stream"
import { FakeClock, settle, streamPair } from "./lib/direct"

const owner = (id: string): DirectOwner => ({ id, adopt: () => {} })

test("an owner gets at most 4 unexpired offers; expired and used ones stop counting", () => {
  const clock = new FakeClock()
  const offers = new OfferRegistry({ clock })
  const a = owner("a")
  const made = [1, 2, 3, 4].map(() => offers.create(a))
  expect(made.every((offer) => offer !== "busy")).toBe(true)
  expect(offers.create(a)).toBe("busy")
  // Another channel has its own budget.
  expect(offers.create(owner("b"))).not.toBe("busy")
  const first = made[0] as Exclude<(typeof made)[number], "busy">
  expect(offers.use(first)).toBe(true)
  expect(offers.create(a)).not.toBe("busy")
  clock.advance(60_000)
  expect(offers.create(a)).not.toBe("busy")
})

test("an offer is found while open or just used, never once expired, and is used only once", () => {
  const clock = new FakeClock()
  const settled: number[] = []
  const offers = new OfferRegistry({ clock, onSettled: () => settled.push(clock.now()) })
  const offer = offers.create(owner("a"))
  if (offer === "busy") throw new Error("busy")
  expect(offer.id).toHaveLength(16)
  expect(offer.secret).toHaveLength(32)
  expect(offers.lookup(offer.id)).toBe(offer)
  expect(offers.use(offer)).toBe(true)
  // The secret is wiped once it is no longer needed; a sibling attempt still finds the used offer.
  expect(offer.secret.every((byte) => byte === 0)).toBe(true)
  expect(offers.lookup(offer.id)?.state).toBe("used")
  expect(offers.use(offer)).toBe(false)
  clock.advance(59_999)
  expect(offers.lookup(offer.id)).toBeDefined()
  clock.advance(1)
  expect(offers.lookup(offer.id)).toBeUndefined()
  expect(settled).toHaveLength(1)

  const late = offers.create(owner("a"))
  if (late === "busy") throw new Error("busy")
  clock.advance(60_000)
  expect(late.state).toBe("expired")
  expect(offers.use(late)).toBe(false)
  expect(offers.lookup(new Uint8Array(16))).toBeUndefined()
})

test("revoking an owner's offers removes them all", () => {
  const offers = new OfferRegistry({ clock: new FakeClock() })
  const a = owner("a")
  const one = offers.create(a)
  const two = offers.create(a)
  const other = offers.create(owner("b"))
  offers.revoke(a)
  for (const offer of [one, two]) if (offer !== "busy") expect(offers.lookup(offer.id)).toBeUndefined()
  if (other !== "busy") expect(offers.lookup(other.id)).toBe(other)
  expect(offers.hasOpen()).toBe(true)
  offers.revokeAll()
  expect(offers.hasOpen()).toBe(false)
})

/** Servers that bind nothing: they record binds and closes, hold binds back on request, and hand streams in. */
function servers() {
  const events: string[] = []
  let fail = false
  let held: (() => void)[] | undefined
  const accept = new Map<string, (stream: ByteStream) => void>()
  const factory: ServerFactory = {
    async listen(host, port, onStream) {
      if (held) await new Promise<void>((resolve) => held!.push(resolve))
      if (fail) throw new Error("EADDRINUSE")
      events.push(`listen ${host} ${port}`)
      accept.set(host, onStream)
      return {
        port: port || 50731,
        close: () => {
          accept.delete(host)
          events.push(`close ${host}`)
        },
      }
    },
  }
  return {
    factory,
    events,
    failNext: () => void (fail = true),
    hold: () => void (held = []),
    release: () => {
      const waiting = held ?? []
      held = undefined
      for (const resolve of waiting) resolve()
    },
    /** A connection from `address` arriving on `host`, if it is listened on; the peer's end comes back. */
    connect(host: string, address: string) {
      const [server, peer] = streamPair(address)
      const onStream = accept.get(host)
      if (!onStream) return undefined
      onStream(server)
      return { server, peer }
    },
  }
}

const lan = (host: string) => async () => [{ host, bind: host }]

test("the service answers each hello with an offer or the refusal the contract names", async () => {
  const clock = new FakeClock()
  const fake = servers()
  const service = new DirectService({ clock, servers: fake.factory, addresses: lan("192.168.0.62") })
  const a = owner("a")
  const offer = await service.offer(a, { paths: ["lan", "iroh"] })
  expect(offer).toMatchObject({ t: "path.offer", v: 1, expires_in: 60, lan: [{ host: "192.168.0.62", port: 50731 }] })
  expect(offer).not.toHaveProperty("iroh")
  // Only the offered address is listened on.
  expect(fake.events).toEqual(["listen 192.168.0.62 0"])
  expect(await service.offer(a, { paths: ["iroh"] })).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect(await service.offer(a, { paths: [] })).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  for (let i = 0; i < 3; i++) await service.offer(a, { paths: ["lan"] })
  expect(await service.offer(a, { paths: ["lan"] })).toEqual({ t: "path.offer", v: 1, refused: "busy" })
  // One listener for every offer.
  expect(fake.events).toEqual(["listen 192.168.0.62 0"])

  service.setEnabled(false)
  expect(fake.events).toEqual(["listen 192.168.0.62 0", "close 192.168.0.62"])
  expect(await service.offer(a, { paths: ["lan"] })).toEqual({ t: "path.offer", v: 1, refused: "disabled" })
})

test("every offered address is listened on with the same port; one that cannot be bound is not offered", async () => {
  const fake = servers()
  const service = new DirectService({
    clock: new FakeClock(),
    servers: fake.factory,
    addresses: async () => [
      { host: "192.168.0.62", bind: "192.168.0.62" },
      { host: "10.0.2.2", bind: "127.0.0.1" },
      { host: "fd8a::1", bind: "fd8a::1" },
    ],
    port: 8788,
  })
  const offer = await service.offer(owner("a"), { paths: ["lan"] })
  expect(offer.lan).toEqual([
    { host: "192.168.0.62", port: 8788 },
    { host: "10.0.2.2", port: 8788 },
    { host: "fd8a::1", port: 8788 },
  ])
  expect(fake.events).toEqual(["listen 192.168.0.62 8788", "listen 127.0.0.1 8788", "listen fd8a::1 8788"])
})

test("the listener stops once no offer is open, and an offer without addresses or port is refused", async () => {
  const clock = new FakeClock()
  const fake = servers()
  let addresses = [{ host: "10.0.0.5", bind: "10.0.0.5" }]
  const service = new DirectService({ clock, servers: fake.factory, addresses: async () => addresses })
  await service.offer(owner("a"), { paths: ["lan"] })
  expect(service.listening).toBe(50731)
  clock.advance(60_000)
  expect(service.listening).toBeUndefined()
  expect(fake.events).toEqual(["listen 10.0.0.5 0", "close 10.0.0.5"])

  addresses = []
  expect(await service.offer(owner("a"), { paths: ["lan"] })).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect(service.listening).toBeUndefined()

  fake.failNext()
  addresses = [{ host: "10.0.0.5", bind: "10.0.0.5" }]
  expect(await service.offer(owner("b"), { paths: ["lan"] })).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
})

test("one source cannot hold the handshake slots or keep the listener open (review regression)", async () => {
  const clock = new FakeClock()
  const fake = servers()
  const service = new DirectService({ clock, servers: fake.factory, addresses: lan("192.168.0.62") })
  await service.offer(owner("s1"), { paths: ["lan"] })
  const attacker = "192.168.0.66"
  const held: NonNullable<ReturnType<typeof fake.connect>>[] = []
  const open = () => {
    const connection = fake.connect("192.168.0.62", attacker)
    if (connection) held.push(connection)
    return connection
  }
  for (let i = 0; i < 16; i++) {
    open()
    clock.advance(300)
    await settle()
  }
  // At most 4 of those are in handshake: the rest were closed at once.
  expect(held.filter((connection) => !connection.server.destroyed)).toHaveLength(4)
  // Rotating sockets, each closed before its deadline, counts against the source until it is refused.
  for (let step = 0; step < 40; step++) {
    held.shift()?.peer.destroy()
    await settle()
    open()
    await settle()
    clock.advance(300)
  }
  const refused = open()
  await settle()
  expect(refused?.server.destroyed).toBe(true)
  // Another device on the network still gets in while the offer is open.
  const legit = fake.connect("192.168.0.62", "192.168.0.20")
  await settle()
  expect(legit?.server.destroyed).toBe(false)
  // Once no offer is open the listener closes, with every handshake still running.
  clock.advance(60_000)
  await settle()
  expect(service.listening).toBeUndefined()
  expect(fake.events).toContain("close 192.168.0.62")
  expect(legit?.server.destroyed).toBe(true)
  expect(fake.connect("192.168.0.62", "192.168.0.20")).toBeUndefined()
})

test("IPv6 sources are limited and throttled per /64, whatever address in it they use", async () => {
  const clock = new FakeClock()
  const fake = servers()
  const service = new DirectService({ clock, servers: fake.factory, addresses: lan("fd8a:99b1:11de:d101::5") })
  await service.offer(owner("s1"), { paths: ["lan"] })
  const from = (n: number) => fake.connect("fd8a:99b1:11de:d101::5", `fd8a:99b1:11de:d101::${n.toString(16)}`)!
  const waiting = [1, 2, 3, 4].map(from)
  const fifth = from(5)
  await settle()
  expect(waiting.every((connection) => !connection.server.destroyed)).toBe(true)
  expect(fifth.server.destroyed).toBe(true)
  for (const connection of waiting) connection.peer.destroy()
  await settle()
  // Ten failures from ten different addresses of the /64 refuse all of it.
  for (let n = 10; n < 20; n++) {
    from(n).peer.destroy()
    await settle()
  }
  const rotated = from(0xbeef)
  await settle()
  expect(rotated.server.destroyed).toBe(true)
  const other = fake.connect("fd8a:99b1:11de:d101::5", "fd8a:99b1:11de:d102::1")!
  await settle()
  expect(other.server.destroyed).toBe(false)
})

test("turning direct off while the listener binds leaves nothing listening (review regression)", async () => {
  const fake = servers()
  const service = new DirectService({ clock: new FakeClock(), servers: fake.factory, addresses: lan("192.168.0.62") })
  fake.hold()
  const pending = service.offer(owner("s1"), { paths: ["lan"] })
  await settle()
  service.setEnabled(false)
  fake.release()
  expect(await pending).toEqual({ t: "path.offer", v: 1, refused: "disabled" })
  await settle()
  expect(service.listening).toBeUndefined()
  expect(fake.events).toEqual(["listen 192.168.0.62 0", "close 192.168.0.62"])
})

test("the channel closing while the listener binds leaves nothing listening (review regression)", async () => {
  const fake = servers()
  const clock = new FakeClock()
  const service = new DirectService({ clock, servers: fake.factory, addresses: lan("192.168.0.62") })
  const first = owner("s1")
  fake.hold()
  const pending = service.offer(first, { paths: ["lan"] })
  await settle()
  service.offers.revoke(first)
  fake.release()
  expect(await pending).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  await settle()
  expect(service.listening).toBeUndefined()
  expect(fake.events).toEqual(["listen 192.168.0.62 0", "close 192.168.0.62"])
  // The next offer binds afresh and its port works.
  const next = await service.offer(owner("s2"), { paths: ["lan"] })
  expect(next.lan).toEqual([{ host: "192.168.0.62", port: 50731 }])
  expect(service.listening).toBe(50731)
  expect(fake.connect("192.168.0.62", "192.168.0.20")).toBeDefined()
})

test("an offer made while a stopped start is still binding gets a listener of its own", async () => {
  const fake = servers()
  const service = new DirectService({ clock: new FakeClock(), servers: fake.factory, addresses: lan("192.168.0.62") })
  const first = owner("s1")
  fake.hold()
  const stale = service.offer(first, { paths: ["lan"] })
  await settle()
  service.offers.revoke(first)
  const fresh = service.offer(owner("s2"), { paths: ["lan"] })
  await settle()
  fake.release()
  await settle()
  fake.release()
  expect(await stale).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect((await fresh).lan).toEqual([{ host: "192.168.0.62", port: 50731 }])
  expect(service.listening).toBe(50731)
  expect(fake.connect("192.168.0.62", "192.168.0.20")).toBeDefined()
})
