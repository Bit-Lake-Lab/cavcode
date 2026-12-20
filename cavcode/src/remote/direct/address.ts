// Which peers may reach the LAN listener (DIRECT.md §1 rule 5) and which of this computer's addresses an offer lists
// (§3.2). Pure functions over parsed addresses, plus the default-route probe, injected in tests.
import dgram from "dgram"
import net from "net"
import os from "os"
import { limits } from "./protocol"

const bare = (address: string) => address.replace(/%.*$/, "").replace(/^\[|\]$/g, "")

/** An address as 4 or 16 bytes, IPv4-mapped IPv6 unwrapped to IPv4; undefined when it is not an IP address. */
export function parseAddress(input: string): Uint8Array | undefined {
  const address = bare(input)
  const family = net.isIP(address)
  if (family === 4) return new Uint8Array(address.split(".").map(Number))
  if (family !== 6) return undefined
  const bytes = parseIPv6(address)
  const mapped = bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff
  return mapped ? bytes.slice(12) : bytes
}

/** Expands a valid IPv6 address (net.isIP already said so), embedded IPv4 included. */
function parseIPv6(address: string): Uint8Array {
  let text = address
  let tail: number[] = []
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (dotted) {
    tail = dotted[1]!.split(".").map(Number)
    text = text.slice(0, -dotted[1]!.length) + "0:0"
  }
  const [head, rest] = text.split("::") as [string, string | undefined]
  const left = head ? head.split(":") : []
  const right = rest ? rest.split(":") : []
  const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
  const bytes = new Uint8Array(16)
  groups.forEach((group, index) => {
    const value = parseInt(group, 16)
    bytes[index * 2] = value >> 8
    bytes[index * 2 + 1] = value & 0xff
  })
  if (tail.length) bytes.set(tail, 12)
  return bytes
}

/** Whether the first `bits` bits of `bytes` equal those of `prefix`. */
function within(bytes: Uint8Array, prefix: readonly number[], bits: number) {
  for (let bit = 0; bit < bits; bit++) {
    const mask = 0x80 >> (bit & 7)
    if ((bytes[bit >> 3]! & mask) !== ((prefix[bit >> 3] ?? 0) & mask)) return false
  }
  return true
}

const ranges = {
  /** RFC 1918. */
  private: (b: Uint8Array) => within(b, [10], 8) || within(b, [172, 16], 12) || within(b, [192, 168], 16),
  /** 100.64.0.0/10: carrier-grade NAT, and the range Tailscale hands out. */
  shared: (b: Uint8Array) => within(b, [100, 64], 10),
  loopback4: (b: Uint8Array) => within(b, [127], 8),
  linkLocal4: (b: Uint8Array) => within(b, [169, 254], 16),
  loopback6: (b: Uint8Array) => within(b, [], 127) && b[15] === 1,
  /** fc00::/7. */
  uniqueLocal: (b: Uint8Array) => within(b, [0xfc], 7),
  /** fe80::/10. */
  linkLocal6: (b: Uint8Array) => within(b, [0xfe, 0x80], 10),
}

/** May a TCP connection from this address reach the listener? Loopback, private, link-local, CGNAT and ULA only. */
export function isAllowedSource(address: string | undefined) {
  const bytes = address ? parseAddress(address) : undefined
  if (!bytes) return false
  if (bytes.length === 4)
    return ranges.loopback4(bytes) || ranges.private(bytes) || ranges.linkLocal4(bytes) || ranges.shared(bytes)
  return ranges.loopback6(bytes) || ranges.uniqueLocal(bytes) || ranges.linkLocal6(bytes)
}

/** May an offer list this address of ours? IPv4 private, 100.64/10 or 169.254/16, or IPv6 ULA (§3.2). */
export function isCandidateAddress(address: string) {
  const bytes = parseAddress(address)
  if (!bytes) return false
  return bytes.length === 4
    ? ranges.private(bytes) || ranges.shared(bytes) || ranges.linkLocal4(bytes)
    : ranges.uniqueLocal(bytes)
}

/** The same ranges plus loopback, which only development and tests may list (§3.2). */
function isDevelopmentCandidate(address: string) {
  const bytes = parseAddress(address)
  if (!bytes) return false
  return isCandidateAddress(address) || (bytes.length === 4 ? ranges.loopback4(bytes) : ranges.loopback6(bytes))
}

const isLoopback = (address: string) => {
  const bytes = parseAddress(address)
  return !!bytes && (bytes.length === 4 ? ranges.loopback4(bytes) : ranges.loopback6(bytes))
}

const isLinkLocal4 = (address: string) => {
  const bytes = parseAddress(address)
  return bytes?.length === 4 && ranges.linkLocal4(bytes)
}

/** The textual form an address takes in an offer and in the throttle: IPv6 without brackets or zone, mapped as IPv4. */
export function canonicalAddress(address: string) {
  const bytes = parseAddress(address)
  if (!bytes) return address
  return bytes.length === 4 ? bytes.join(".") : bare(address).toLowerCase()
}

export interface AddressSources {
  readonly interfaces: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>
  /** The local IPv4 address of the default route, when there is one. */
  readonly defaultRoute: () => Promise<string | undefined>
}

/**
 * Asks the kernel which local address it would use towards the internet; connecting a UDP socket sends nothing. Gives
 * up after a second, so an offer is never late because of it (§3.2: the host answers every hello at once).
 */
export function defaultRouteAddress(): Promise<string | undefined> {
  return new Promise((resolve) => {
    let socket: dgram.Socket | undefined
    let settled = false
    const done = (value: string | undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      try {
        socket?.close()
      } catch {}
      resolve(value)
    }
    const timeout = setTimeout(() => done(undefined), 1_000)
    try {
      socket = dgram.createSocket("udp4")
      socket.on("error", () => done(undefined))
      // TEST-NET-1 (RFC 5737): only the routing table is consulted.
      socket.connect(9, "192.0.2.1", () => {
        try {
          done(socket!.address().address)
        } catch {
          done(undefined)
        }
      })
    } catch {
      done(undefined)
    }
  })
}

export const systemAddresses: AddressSources = {
  interfaces: () => os.networkInterfaces(),
  defaultRoute: defaultRouteAddress,
}

/**
 * Interfaces of containers and virtual machines on this computer (Docker, libvirt, VMware, VirtualBox, Parallels, LXC,
 * Podman, Hyper-V/WSL, and macOS's vmnet bridges `bridge100`+). Their private addresses mean nothing on the phone's
 * network, and a different machine there may own the same address, so offers never list them. Real LAN interfaces,
 * VPNs and Tailscale stay.
 */
const virtualInterface =
  /^(docker|br-|veth|virbr|vmnet|vboxnet|vnic|lxc|lxdbr|cni|podman|cali|flannel|kube)|^bridge1\d\d|vethernet|virtualbox|vmware|hyper-v/i

export function isVirtualInterface(name: string) {
  return virtualInterface.test(name)
}

/**
 * The addresses this computer has only on container and virtual machine interfaces (`isVirtualInterface`), canonical.
 * An address also on a real interface is not one of them.
 */
export function virtualAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()) {
  const real = new Set<string>()
  const virtual = new Set<string>()
  for (const [name, list] of Object.entries(interfaces))
    for (const info of list ?? []) (isVirtualInterface(name) ? virtual : real).add(canonicalAddress(info.address))
  for (const address of real) virtual.delete(address)
  return virtual
}

/** The host of an `ip:port` or `[ipv6]:port` socket address, as the engine reports them. */
export function socketHost(address: string) {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address)
  if (bracketed) return bracketed[1]!
  const colon = address.lastIndexOf(":")
  return colon > 0 && address.indexOf(":") === colon ? address.slice(0, colon) : address
}

/** One LAN candidate as the host sees it: the address an offer lists, and the local address listened on for it. */
export interface LanAddress {
  readonly host: string
  readonly bind: string
}

/**
 * The LAN addresses of an offer: this computer's private addresses on real interfaces, each listened on itself, the
 * interface of the default route first and IPv4 link-local addresses last (they work only on the same link), at most 8.
 */
export async function lanAddresses(sources: AddressSources = systemAddresses): Promise<LanAddress[]> {
  const route = await sources.defaultRoute().catch(() => undefined)
  const entries = Object.entries(sources.interfaces())
    .filter(([name]) => !isVirtualInterface(name))
    .map(([, list]) => (list ?? []).filter((info) => !info.internal && isCandidateAddress(info.address)))
  const first = entries.findIndex((addresses) => addresses.some((info) => info.address === route))
  if (first > 0) entries.unshift(...entries.splice(first, 1))
  const hosts = [...new Set(entries.flat().map((info) => canonicalAddress(info.address)))]
  const ordered = [...hosts.filter((host) => !isLinkLocal4(host)), ...hosts.filter(isLinkLocal4)]
  return ordered.slice(0, limits.candidates).map((host) => ({ host, bind: host }))
}

/**
 * Fixed LAN addresses for development and tests across devices (the dev host's `--advertise`; production hosts never
 * use them): IP addresses in the offer ranges or loopback, never host names. Loopback and the addresses of this
 * computer are listened on themselves; any other, such as `10.0.2.2`, the Android emulator's alias of this computer's
 * loopback, is reached through loopback (the emulator's NAT and `adb reverse` both arrive there), so it is listened on
 * `127.0.0.1`.
 */
export function fixedAddresses(
  hosts: string,
  local: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> = () => os.networkInterfaces(),
): LanAddress[] {
  const own = new Set(
    Object.values(local())
      .flatMap((list) => list ?? [])
      .map((info) => canonicalAddress(info.address)),
  )
  const listed = hosts
    .split(",")
    .map((host) => host.trim())
    .filter(isDevelopmentCandidate)
    .map(canonicalAddress)
  return [...new Set(listed)]
    .slice(0, limits.candidates)
    .map((host) => ({ host, bind: own.has(host) || isLoopback(host) ? host : "127.0.0.1" }))
}

/**
 * The key under which the listener counts a source's handshakes and failures: the IPv4 address, or the /64 of an IPv6
 * address (a host owns a whole /64 and can rotate within it at will).
 */
export function sourceKey(address: string) {
  const bytes = parseAddress(address)
  if (!bytes) return address
  if (bytes.length === 4) return bytes.join(".")
  const groups = Array.from({ length: 4 }, (_, index) =>
    ((bytes[index * 2]! << 8) | bytes[index * 2 + 1]!).toString(16),
  )
  return `${groups.join(":")}::/64`
}
