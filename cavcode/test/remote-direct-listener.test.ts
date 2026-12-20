// The LAN listener (DIRECT.md §1 rule 5, §3.5) over real TCP on loopback: which sources it takes, the handshake and
// its deadline, the limits of connections in handshake, the per-source throttle, and the addresses an offer lists and
// the listener binds.
import { afterEach, expect, test } from "bun:test"
import net from "net"
import os from "os"
import {
  canonicalAddress,
  fixedAddresses,
  isAllowedSource,
  isCandidateAddress,
  isVirtualInterface,
  lanAddresses,
  sourceKey,
} from "../src/remote/direct/address"
import type { Verified } from "../src/remote/direct/connection"
import { FrameSealer } from "../src/remote/direct/frames"
import { connectionKeys, randomBytes } from "../src/remote/direct/keys"
import { LanListener } from "../src/remote/direct/listener"
import { type Offer, type OfferOwner, OfferRegistry } from "../src/remote/direct/offers"
import { encodePathPreamble } from "../src/remote/direct/preamble"
import { Throttle } from "../src/remote/direct/throttle"
import { FakeClock } from "./lib/direct"

test("only loopback, private, link-local, CGNAT and ULA sources may connect", () => {
  const allowed = [
    "127.0.0.1",
    "::1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.62",
    "169.254.10.1",
    "100.64.0.1",
    "100.127.255.254",
    "fd8a:99b1:11de:d101::1",
    "fc00::1",
    "fe80::1%en0",
    "::ffff:192.168.1.4",
    "::ffff:127.0.0.1",
  ]
  const refused = [
    "8.8.8.8",
    "172.32.0.1",
    "172.15.255.255",
    "100.128.0.1",
    "100.63.255.255",
    "192.169.0.1",
    "2001:db8::1",
    "2606:4700::1111",
    "::ffff:8.8.8.8",
    "fec0::1",
    "::",
    "0.0.0.0",
    "not an address",
    "",
  ]
  for (const address of allowed) expect(isAllowedSource(address), address).toBe(true)
  for (const address of refused) expect(isAllowedSource(address), address).toBe(false)
  expect(isAllowedSource(undefined)).toBe(false)
})

const info = (address: string, internal = false): os.NetworkInterfaceInfo =>
  address.includes(":")
    ? { address, netmask: "", family: "IPv6", mac: "", internal, cidr: null, scopeid: 0 }
    : { address, netmask: "", family: "IPv4", mac: "", internal, cidr: null }

test("offers list private, CGNAT, link-local IPv4 and ULA addresses only, default route first, at most 8", async () => {
  for (const address of ["192.168.0.62", "10.0.0.1", "100.100.1.1", "169.254.1.1", "fd00::5"])
    expect(isCandidateAddress(address), address).toBe(true)
  for (const address of ["127.0.0.1", "fe80::1", "8.8.8.8", "2001:db8::2", "::1", "localhost"])
    expect(isCandidateAddress(address), address).toBe(false)
  const addresses = await lanAddresses({
    interfaces: () => ({
      lo0: [info("127.0.0.1", true)],
      bridge0: [info("169.254.7.7")],
      utun3: [info("100.101.102.103"), info("fe80::1")],
      en0: [info("fe80::2"), info("fd8a::1"), info("192.168.0.62")],
      en5: Array.from({ length: 10 }, (_, i) => info(`10.0.0.${i + 1}`)),
    }),
    defaultRoute: async () => "192.168.0.62",
  })
  // Each address is listened on itself.
  expect(addresses.slice(0, 3)).toEqual([
    { host: "fd8a::1", bind: "fd8a::1" },
    { host: "192.168.0.62", bind: "192.168.0.62" },
    { host: "100.101.102.103", bind: "100.101.102.103" },
  ])
  expect(addresses).toHaveLength(8)
  // Link-local IPv4 only works on the same link: it goes last, here past the limit.
  expect(addresses.map((address) => address.host)).not.toContain("169.254.7.7")
  const few = await lanAddresses({
    interfaces: () => ({ bridge0: [info("169.254.7.7")], en0: [info("192.168.0.62")] }),
    defaultRoute: async () => undefined,
  })
  expect(few.map((address) => address.host)).toEqual(["192.168.0.62", "169.254.7.7"])
  expect(canonicalAddress("::ffff:10.0.0.1")).toBe("10.0.0.1")
  expect(canonicalAddress("[FD00::1%en0]")).toBe("fd00::1")
})

test("containers' and virtual machines' interfaces are never offered; VPNs and Tailscale are", async () => {
  for (const name of ["docker0", "br-1a2b3c", "veth12ab", "virbr0", "vmnet8", "vboxnet0", "vnic0", "lxcbr0", "lxdbr0"])
    expect(isVirtualInterface(name), name).toBe(true)
  for (const name of ["cni0", "podman0", "bridge100", "bridge101", "vEthernet (WSL)", "VMware Network Adapter VMnet8"])
    expect(isVirtualInterface(name), name).toBe(true)
  for (const name of ["en0", "en5", "eth0", "wlan0", "wlp3s0", "utun3", "tailscale0", "bridge0", "Wi-Fi", "Ethernet"])
    expect(isVirtualInterface(name), name).toBe(false)
  const addresses = await lanAddresses({
    interfaces: () => ({
      docker0: [info("172.17.0.1")],
      bridge100: [info("192.168.64.1")],
      vboxnet0: [info("192.168.56.1")],
      tailscale0: [info("100.101.102.103")],
      en0: [info("192.168.0.62")],
    }),
    defaultRoute: async () => "192.168.0.62",
  })
  expect(addresses.map((address) => address.host)).toEqual(["192.168.0.62", "100.101.102.103"])
})

test("the development addresses: IPs only; the emulator's alias is listened on loopback, the computer's on itself", () => {
  const local = () => ({ lo0: [info("127.0.0.1", true), info("::1", true)], en0: [info("192.168.0.62")] })
  expect(
    fixedAddresses("127.0.0.1, nope, ::1, 10.0.2.2, 8.8.8.8, fe80::1, localhost, 192.168.0.62, 10.0.2.2", local),
  ).toEqual([
    { host: "127.0.0.1", bind: "127.0.0.1" },
    { host: "::1", bind: "::1" },
    { host: "10.0.2.2", bind: "127.0.0.1" },
    { host: "192.168.0.62", bind: "192.168.0.62" },
  ])
})

test("handshakes and failures are counted per IPv4 address and per IPv6 /64", () => {
  expect(sourceKey("192.168.0.9")).toBe("192.168.0.9")
  expect(sourceKey("::ffff:192.168.0.9")).toBe("192.168.0.9")
  expect(sourceKey("fd8a:99b1:11de:d101::1")).toBe(sourceKey("fd8a:99b1:11de:d101:aaaa:bbbb:cccc:dddd"))
  expect(sourceKey("fd8a:99b1:11de:d101::1")).toBe("fd8a:99b1:11de:d101::/64")
  expect(sourceKey("fd8a:99b1:11de:d102::1")).not.toBe(sourceKey("fd8a:99b1:11de:d101::1"))
  expect(sourceKey("fe80::1%en0")).toBe("fe80:0:0:0::/64")
})

test("ten failures within a minute refuse an address for a minute", () => {
  const clock = new FakeClock()
  const throttle = new Throttle(clock, { failures: 10, window: 60_000, block: 60_000, addresses: 3 })
  for (let i = 0; i < 9; i++) throttle.fail("192.168.0.9")
  expect(throttle.refused("192.168.0.9")).toBe(false)
  clock.advance(61_000)
  // Old failures leave the window.
  throttle.fail("192.168.0.9")
  expect(throttle.refused("192.168.0.9")).toBe(false)
  for (let i = 0; i < 9; i++) throttle.fail("192.168.0.9")
  expect(throttle.refused("192.168.0.9")).toBe(true)
  expect(throttle.refused("192.168.0.10")).toBe(false)
  clock.advance(60_000)
  expect(throttle.refused("192.168.0.9")).toBe(false)
  // It remembers a bounded number of addresses.
  for (const address of ["a", "b", "c", "d"]) for (let i = 0; i < 10; i++) throttle.fail(address)
  expect(throttle.refused("a")).toBe(false)
  expect(throttle.refused("d")).toBe(true)
})

// --- The listener over real sockets.

const listeners: LanListener<OfferOwner>[] = []
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.stop()
})

function setup(
  options: {
    allowed?: (address: string | undefined) => boolean
    handshakes?: number
    handshakesPerSource?: number
  } = {},
) {
  const clock = new FakeClock()
  const offers = new OfferRegistry<OfferOwner>({ clock })
  const accepted: { offer: Offer<OfferOwner>; verified: Verified }[] = []
  const throttle = new Throttle(clock)
  const listener = new LanListener<OfferOwner>({
    offers,
    clock,
    accept: (offer, verified) => accepted.push({ offer, verified }),
    throttle,
    allowed: options.allowed,
    handshakes: options.handshakes,
    handshakesPerSource: options.handshakesPerSource,
  })
  listeners.push(listener)
  return { clock, offers, accepted, listener, throttle }
}

/** Connects and resolves when the server closes the socket (or after `wait` ms with it still open). */
async function attempt(port: number, bytes: Uint8Array[] = [], wait = 300) {
  const socket = net.connect({ host: "127.0.0.1", port })
  const received: Buffer[] = []
  socket.on("data", (chunk) => received.push(chunk))
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  for (const chunk of bytes) socket.write(chunk)
  const closed = await Promise.race([
    new Promise<boolean>((resolve) => socket.once("close", () => resolve(true))),
    Bun.sleep(wait).then(() => false),
  ])
  return { socket, closed, received: Buffer.concat(received) }
}

function handshakeBytes(offer: Offer<OfferOwner>, options: { tamper?: boolean; secret?: Uint8Array } = {}) {
  const conn = randomBytes(16)
  const keys = connectionKeys(options.secret ?? offer.secret, offer.id, conn, "lan")
  const frame = new FrameSealer(keys.frameC2H).seal(JSON.stringify({ t: "path.auth", v: 1, role: "client" }))
  if (options.tamper) frame[frame.length - 1]! ^= 1
  return { conn, bytes: [encodePathPreamble("lan", offer.id, conn), frame] }
}

test("a preamble with an open offer and a frame 0 that opens is verified and handed over", async () => {
  const { offers, accepted, listener } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  const secret = new Uint8Array(offer.secret)
  const { conn, bytes } = handshakeBytes(offer)
  // Written a byte at a time: the handshake reassembles it.
  const split = bytes.flatMap((chunk) => Array.from(chunk, (byte) => new Uint8Array([byte])))
  const result = await attempt(port, split)
  expect(result.closed).toBe(false)
  expect(accepted).toHaveLength(1)
  expect(accepted[0]!.verified).toMatchObject({
    kind: "lan",
    conn: Buffer.from(conn).toString("base64url"),
    offer: offer.key,
  })
  expect(offer.state).toBe("used")
  // A second attempt with the used offer is closed, and does not count against the address.
  const again = await attempt(port, handshakeBytes(offer, { secret }).bytes)
  expect(again.closed).toBe(true)
  expect(again.received).toHaveLength(0)
  result.socket.destroy()
  accepted[0]!.verified.stream.destroy()
})

test("an unknown offer, a frame that does not open, or garbage closes the socket without an answer", async () => {
  const { offers, accepted, listener } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  const unknown = await attempt(port, [encodePathPreamble("lan", randomBytes(16), randomBytes(16))])
  expect(unknown).toMatchObject({ closed: true })
  expect(unknown.received).toHaveLength(0)
  const tampered = await attempt(port, handshakeBytes(offer, { tamper: true }).bytes)
  expect(tampered.closed).toBe(true)
  const iroh = await attempt(port, [encodePathPreamble("iroh", offer.id, randomBytes(16))])
  expect(iroh.closed).toBe(true)
  const garbage = await attempt(port, [new TextEncoder().encode("GET / HTTP/1.1\r\nHost: x\r\n\r\n.........")])
  expect(garbage.closed).toBe(true)
  expect(accepted).toHaveLength(0)
  // None of that used the offer.
  expect(offer.state).toBe("open")
})

test("a handshake that does not finish in 5 seconds is closed", async () => {
  const { clock, offers, listener } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  const slow = await attempt(port, [encodePathPreamble("lan", offer.id, randomBytes(16))], 100)
  expect(slow.closed).toBe(false)
  expect(listener.handshaking).toBe(1)
  const closed = new Promise<void>((resolve) => slow.socket.once("close", () => resolve()))
  clock.advance(5_000)
  await closed
  expect(listener.handshaking).toBe(0)
})

test("at most 16 connections wait in handshake; more are closed at once", async () => {
  const { listener } = setup({ handshakes: 3, handshakesPerSource: 16 })
  const port = (await listener.start(["127.0.0.1"])).port
  const waiting = await Promise.all([1, 2, 3].map(() => attempt(port, [], 100)))
  expect(waiting.every((entry) => !entry.closed)).toBe(true)
  expect(listener.handshaking).toBe(3)
  const extra = await attempt(port, [], 300)
  expect(extra.closed).toBe(true)
  for (const entry of waiting) entry.socket.destroy()
})

test("an address that fails 10 times in a minute is refused, and sources outside the networks always are", async () => {
  const { offers, listener, throttle } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  for (let i = 0; i < 10; i++) await attempt(port, [encodePathPreamble("lan", randomBytes(16), randomBytes(16))])
  expect(throttle.refused("127.0.0.1")).toBe(true)
  // Even a valid handshake from it is closed now.
  const valid = await attempt(port, handshakeBytes(offer).bytes)
  expect(valid.closed).toBe(true)
  expect(offer.state).toBe("open")

  const outside = setup({ allowed: () => false })
  const outsidePort = (await outside.listener.start(["127.0.0.1"])).port
  const other = outside.offers.create({ id: "s" })
  if (other === "busy") throw new Error("busy")
  expect((await attempt(outsidePort, handshakeBytes(other).bytes)).closed).toBe(true)
  expect(outside.accepted).toHaveLength(0)
})

test("stopping the listener closes handshakes but not verified connections", async () => {
  const { offers, accepted, listener } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  const verified = await attempt(port, handshakeBytes(offer).bytes)
  const pending = await attempt(port, [], 100)
  listener.stop()
  const closed = await Promise.race([
    new Promise<boolean>((resolve) => pending.socket.once("close", () => resolve(true))),
    Bun.sleep(500).then(() => false),
  ])
  expect(closed).toBe(true)
  expect(verified.socket.destroyed).toBe(false)
  expect(listener.port).toBeUndefined()
  verified.socket.destroy()
  accepted[0]?.verified.stream.destroy()
})

test("at most 4 connections from one source wait in handshake", async () => {
  const { listener } = setup({ handshakesPerSource: 2 })
  const port = (await listener.start(["127.0.0.1"])).port
  const waiting = await Promise.all([1, 2].map(() => attempt(port, [], 100)))
  expect(waiting.every((entry) => !entry.closed)).toBe(true)
  expect((await attempt(port, [], 300)).closed).toBe(true)
  for (const entry of waiting) entry.socket.destroy()
})

test("closing before naming an open offer counts against the source; closing after naming one does not", async () => {
  const { offers, listener, throttle } = setup()
  const port = (await listener.start(["127.0.0.1"])).port
  const offer = offers.create({ id: "s" })
  if (offer === "busy") throw new Error("busy")
  for (let i = 0; i < 10; i++) {
    const entry = await attempt(port, [encodePathPreamble("lan", offer.id, randomBytes(16))], 50)
    entry.socket.destroy()
    await Bun.sleep(20)
  }
  expect(throttle.refused("127.0.0.1")).toBe(false)
  for (let i = 0; i < 10; i++) {
    const entry = await attempt(port, [new Uint8Array([0x43, 0x56])], 50)
    entry.socket.destroy()
    await Bun.sleep(20)
  }
  expect(throttle.refused("127.0.0.1")).toBe(true)
})

test("the listener listens only on the addresses asked for, all on one port", async () => {
  const { listener } = setup()
  const { port, bound } = await listener.start(["127.0.0.1"])
  expect([...bound]).toEqual(["127.0.0.1"])
  // Nothing on the other loopback address: it was not asked for.
  const refused = await new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: "::1", port })
    socket.once("connect", () => (socket.destroy(), resolve(false)))
    socket.once("error", () => resolve(true))
  })
  expect(refused).toBe(true)
  const more = await listener.start(["::1", "127.0.0.1"])
  expect(more.port).toBe(port)
  expect([...more.bound].sort()).toEqual(["127.0.0.1", "::1"])
  // An address that is not this computer's cannot be listened on, and is left out.
  const partly = await listener.start(["127.0.0.1", "192.0.2.77"])
  expect([...partly.bound]).toEqual(["127.0.0.1"])
  await expect(setup().listener.start(["192.0.2.77"])).rejects.toThrow()
})
