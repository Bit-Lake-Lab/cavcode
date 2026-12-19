// Offers (DIRECT.md §3.2, §1 rule 4) and the host's direct service: limits, expiry, single use, refusals, and a
// listener that starts with the first offer and stops when nothing needs it.
import { expect, test } from "bun:test"
import type { ServerFactory } from "../src/remote/direct/listener"
import { OfferRegistry } from "../src/remote/direct/offers"
import { DirectService, type DirectOwner } from "../src/remote/direct/service"
import { FakeClock } from "./lib/direct"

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

function servers() {
  const events: string[] = []
  let fail = false
  const factory: ServerFactory = {
    async listen(port) {
      if (fail) throw new Error("EADDRINUSE")
      events.push(`listen ${port}`)
      return { port: 50731, close: () => events.push("close") }
    },
  }
  return { factory, events, failNext: () => void (fail = true) }
}

test("the service answers each hello with an offer or the refusal the contract names", async () => {
  const clock = new FakeClock()
  const fake = servers()
  const service = new DirectService({
    clock,
    servers: fake.factory,
    candidates: async (port) => [{ host: "192.168.0.62", port }],
  })
  const a = owner("a")
  const offer = await service.offer(a, ["lan", "iroh"])
  expect(offer).toMatchObject({ t: "path.offer", v: 1, expires_in: 60, lan: [{ host: "192.168.0.62", port: 50731 }] })
  expect(offer).not.toHaveProperty("iroh")
  expect(fake.events).toEqual(["listen 0"])
  expect(await service.offer(a, ["iroh"])).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect(await service.offer(a, [])).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  for (let i = 0; i < 3; i++) await service.offer(a, ["lan"])
  expect(await service.offer(a, ["lan"])).toEqual({ t: "path.offer", v: 1, refused: "busy" })
  // One listener for every offer.
  expect(fake.events).toEqual(["listen 0"])

  service.setEnabled(false)
  expect(fake.events).toEqual(["listen 0", "close"])
  expect(await service.offer(a, ["lan"])).toEqual({ t: "path.offer", v: 1, refused: "disabled" })
})

test("the listener stops once no offer is open, and an offer without addresses or port is refused", async () => {
  const clock = new FakeClock()
  const fake = servers()
  let addresses = [{ host: "10.0.0.5" }]
  const service = new DirectService({
    clock,
    servers: fake.factory,
    candidates: async (port) => addresses.map((address) => ({ ...address, port })),
  })
  await service.offer(owner("a"), ["lan"])
  expect(service.listening).toBe(50731)
  clock.advance(60_000)
  expect(service.listening).toBeUndefined()
  expect(fake.events).toEqual(["listen 0", "close"])

  addresses = []
  expect(await service.offer(owner("a"), ["lan"])).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
  expect(service.listening).toBeUndefined()

  fake.failNext()
  addresses = [{ host: "10.0.0.5" }]
  expect(await service.offer(owner("b"), ["lan"])).toEqual({ t: "path.offer", v: 1, refused: "unavailable" })
})
