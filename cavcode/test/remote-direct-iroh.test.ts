// The `iroh` path on the host (cavchat-cloud docs/DIRECT.md §4.2–4.3) against a scripted engine: what an offer admits
// in the engine's allowlist, the handshake on an admitted stream, the refusals, and the allowlist emptied when offers
// are used, expire or their channel closes.
import { expect, test } from "bun:test"
import { connectionKeys, randomBytes } from "../src/remote/direct/keys"
import { FrameSealer } from "../src/remote/direct/frames"
import { IrohPath, type IrohEngine, offerableAddresses } from "../src/remote/direct/iroh"
import { socketHost, virtualAddresses } from "../src/remote/direct/address"
import { OfferRegistry, type OfferOwner } from "../src/remote/direct/offers"
import { encodePathPreamble } from "../src/remote/direct/preamble"
import { FakeClock, settle, streamPair } from "./lib/direct"

const info = (address: string, family: "IPv4" | "IPv6" = "IPv4") =>
  ({ address, family, internal: false, netmask: "", mac: "", cidr: null }) as never

/** A Windows laptop with WSL and Docker: its Wi-Fi, and the virtual switches only it can reach. */
const windowsInterfaces = {
  "Wi-Fi": [info("192.168.0.62"), info("fd00::1", "IPv6")],
  "vEthernet (WSL (Hyper-V firewall))": [info("172.23.224.1")],
  docker0: [info("172.17.0.1")],
}

interface Owner extends OfferOwner {
  readonly channel: string
}

function iroh() {
  const clock = new FakeClock()
  const offers = new OfferRegistry<Owner>({ clock, onSettled: (offer) => path.settled(offer) })
  const calls: string[] = []
  const engine: IrohEngine = {
    addr: async () => ({
      endpoint_id: "e".repeat(64),
      relay_url: null,
      direct_addrs: ["192.168.0.62:4242", "172.23.224.1:4242", "[fe80::1]:4242", "[fd00::1]:4242", "172.17.0.1:4242"],
    }),
    allow: async (entry) =>
      void calls.push(`allow ${entry.endpoint_id.slice(0, 4)} ${entry.offer} ${entry.channel} ${entry.expires_in_ms}`),
    disallow: async (which) => void calls.push(`disallow ${JSON.stringify(which)}`),
  }
  const accepted: string[] = []
  const path: IrohPath<Owner> = new IrohPath<Owner>({
    offers,
    clock,
    deadline: 5_000,
    accept: (offer, verified) => accepted.push(`${offer.key} ${verified.kind} ${verified.conn}`),
    interfaces: () => windowsInterfaces,
  })
  path.attach(engine)
  return { clock, offers, path, calls, accepted }
}

/** The client's preamble and frame 0 for `offer`, as bytes on the stream. */
function attempt(offer: { id: Uint8Array; secret: Uint8Array }, kind: "lan" | "iroh" = "iroh") {
  const conn = randomBytes(16)
  const keys = connectionKeys(offer.secret, offer.id, conn, kind)
  const frame = new FrameSealer(keys.frameC2H).seal(JSON.stringify({ t: "path.auth", v: 1, role: "client" }))
  return {
    conn: Buffer.from(conn).toString("base64url"),
    bytes: Buffer.concat([encodePathPreamble(kind, offer.id, conn), frame]),
  }
}

const client = "c".repeat(64)

test("an offer admits the announced endpoint for its lifetime and channel, and lists only usable addresses", async () => {
  const env = iroh()
  const offer = env.offers.create({ id: "s1", channel: "ch_1" }) as Exclude<
    ReturnType<typeof env.offers.create>,
    "busy"
  >
  const candidate = await env.path.admit(offer, client, "ch_1")
  expect(candidate).toEqual({
    endpoint_id: "e".repeat(64),
    relay_url: null,
    direct_addrs: ["192.168.0.62:4242", "[fd00::1]:4242"],
  })
  expect(env.calls).toEqual([`allow cccc ${offer.key} ch_1 60000`])
  env.clock.advance(60_000)
  expect(env.calls.at(-1)).toBe(`disallow {"offer":"${offer.key}"}`)
})

test("offers leave out IPv6 link-local addresses and those of virtual interfaces (WSL, Hyper-V, Docker)", () => {
  expect(virtualAddresses(windowsInterfaces)).toEqual(new Set(["172.23.224.1", "172.17.0.1"]))
  // An address a real interface also has stays.
  expect(virtualAddresses({ ...windowsInterfaces, Ethernet: [info("172.17.0.1")] })).toEqual(new Set(["172.23.224.1"]))
  expect(["192.168.0.62:4242", "[fd00::1]:4242", "[::ffff:172.23.224.1]:9", "10.0.0.5"].map(socketHost)).toEqual([
    "192.168.0.62",
    "fd00::1",
    "::ffff:172.23.224.1",
    "10.0.0.5",
  ])
  expect(
    offerableAddresses(
      ["172.23.224.1:50000", "[::ffff:172.23.224.1]:50000", "[fe80::1%3]:50000", "192.168.0.62:50000"],
      () => windowsInterfaces,
    ),
  ).toEqual(["192.168.0.62:50000"])
  // Interfaces that cannot be read leave only the link-local rule.
  expect(
    offerableAddresses(["172.23.224.1:1"], () => {
      throw new Error("no interfaces")
    }),
  ).toEqual(["172.23.224.1:1"])
})

test("a stream from the announced endpoint with a valid preamble and frame 0 is accepted, and the offer leaves", async () => {
  const env = iroh()
  const offer = env.offers.create({ id: "s1", channel: "ch_1" }) as any
  const secret = new Uint8Array(offer.secret)
  await env.path.admit(offer, client, "ch_1")
  const [host, app] = streamPair(client)
  env.path.accept({ stream: host, endpointID: client, dialed: false, offers: [offer.key] })
  const { conn, bytes } = attempt({ id: offer.id, secret })
  app.write(bytes)
  await settle()
  expect(env.accepted).toEqual([`${offer.key} iroh ${conn}`])
  expect(offer.state).toBe("used")
  expect(env.calls.at(-1)).toBe(`disallow {"offer":"${offer.key}"}`)
})

test("another endpoint, an offer the engine did not admit it for, a LAN preamble or a dialed stream are refused", async () => {
  const env = iroh()
  const offer = env.offers.create({ id: "s1", channel: "ch_1" }) as any
  const secret = new Uint8Array(offer.secret)
  await env.path.admit(offer, client, "ch_1")
  const cases = [
    { endpoint: "d".repeat(64), offers: [offer.key], kind: "iroh" as const, dialed: false },
    { endpoint: client, offers: [], kind: "iroh" as const, dialed: false },
    { endpoint: client, offers: [offer.key], kind: "lan" as const, dialed: false },
    { endpoint: client, offers: [offer.key], kind: "iroh" as const, dialed: true },
  ]
  for (const entry of cases) {
    const [host, app] = streamPair(entry.endpoint)
    env.path.accept({ stream: host, endpointID: entry.endpoint, dialed: entry.dialed, offers: entry.offers })
    app.write(attempt({ id: offer.id, secret }, entry.kind).bytes)
    await settle()
    expect(host.destroyed).toBe(true)
    expect(host.codes).toEqual([1])
  }
  expect(env.accepted).toEqual([])
  expect(offer.state).toBe("open")
})

test("a channel that closes, and the iroh path stopping, empty the engine's allowlist", async () => {
  const env = iroh()
  const offer = env.offers.create({ id: "s1", channel: "ch_1" }) as any
  await env.path.admit(offer, client, "ch_1")
  env.path.channelClosed("ch_1")
  expect(env.calls.at(-1)).toBe(`disallow {"channel":"ch_1"}`)
  env.path.channelClosed("ch_1", true)
  expect(env.calls.at(-1)).toBe(`disallow {"channel":"ch_1","close_open":true}`)
  env.path.stop()
  expect(env.calls.at(-1)).toBe(`disallow {"all":true}`)
  env.path.detach()
  expect(env.path.available).toBe(false)
  expect(await env.path.admit(env.offers.create({ id: "s2", channel: "ch_2" }) as any, client)).toBeUndefined()
})
