// Windows Firewall and remote access (docs/cli.md "Windows Firewall"). Windows drops every unsolicited inbound packet
// to a program without a rule, and puts a new network in the Public profile: then the LAN listener (cavcode.exe, TCP)
// and the engine's local endpoints (cavchat-p2p.exe, UDP) are unreachable from the apps on the network, while relayed
// sessions and iroh connections that hole-punch through the relay keep working. `cavcode remote firewall` adds two
// program-scoped inbound rules for the local subnet in one rule group, elevating through UAC when it must; the status
// reads the rules and the active network's category (cached: PowerShell takes a second or two) and says what to run.
// Only rules of our own group are ever read or changed.
import path from "path"
import { Paths } from "../paths"
import { Settings } from "../settings"
import { readJson, writeJson } from "../util/json-file"
import { sidecarBinary } from "./p2p/binary"

/** The rule group CavCode's rules carry; nothing outside it is touched. */
export const ruleGroup = "CavCode"

/** The programs the rules let in: the CavCode binary (the LAN listener runs in its background service) and the engine. */
export interface Programs {
  readonly cavcode: string
  readonly engine?: string
}

export interface Rule {
  /** The rule's unique name (`New-NetFirewallRule -Name`). */
  readonly id: string
  readonly displayName: string
  readonly description: string
  readonly protocol: "TCP" | "UDP"
  readonly program: string
}

/** The rules for these programs: the LAN listener over TCP and the engine over UDP, inbound from the local subnet. */
export function rulesFor(programs: Programs): Rule[] {
  const rules: Rule[] = [
    {
      id: "CavCode-Direct-TCP",
      displayName: "CavCode direct connections (TCP)",
      description:
        "Lets the CavChat apps of your account on this network connect to CavCode directly. Added by cavcode remote firewall.",
      protocol: "TCP",
      program: programs.cavcode,
    },
  ]
  if (programs.engine)
    rules.push({
      id: "CavCode-Engine-UDP",
      displayName: "CavCode connection engine (UDP)",
      description:
        "Lets the CavChat apps of your account on this network use CavCode without the relay. Added by cavcode remote firewall.",
      protocol: "UDP",
      program: programs.engine,
    })
  return rules
}

/** The programs of the running CavCode: its own binary and the engine next to it. */
export function currentPrograms(): Programs {
  return { cavcode: process.execPath, engine: sidecarBinary() }
}

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`

/**
 * Every script writes UTF-8 (network names), stops at the first error, and shows no progress bars (they reach stderr as
 * CLIXML when redirected).
 */
const prelude =
  "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'"

/** `lines` with the prelude, ending with exit code 1 and the error's message alone on stderr when one fails. */
const guarded = (lines: readonly string[]) =>
  [
    prelude,
    "try {",
    ...lines.map((line) => `  ${line}`),
    "} catch {",
    "  [Console]::Error.WriteLine($_.Exception.Message)",
    "  exit 1",
    "}",
  ].join("\n")

/** Removes every rule of our group. */
const removeOurs = `Get-NetFirewallRule -Group ${quote(ruleGroup)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule`

/** Replaces our group's rules with these, for the Domain and Private profiles, and Public with `includePublic`. */
export function allowScript(rules: readonly Rule[], includePublic: boolean) {
  const profiles = includePublic ? "Domain,Private,Public" : "Domain,Private"
  return guarded([
    removeOurs,
    ...rules.map(
      (rule) =>
        `New-NetFirewallRule -Name ${quote(rule.id)} -DisplayName ${quote(rule.displayName)} ` +
        `-Description ${quote(rule.description)} -Group ${quote(ruleGroup)} -Direction Inbound -Action Allow ` +
        `-Protocol ${rule.protocol} -Program ${quote(rule.program)} -RemoteAddress LocalSubnet -Profile ${profiles} ` +
        "| Out-Null",
    ),
  ])
}

/** Removes our group's rules. */
export function removeScript() {
  return guarded([removeOurs])
}

/**
 * Runs `inner` with administrator rights: directly when this PowerShell already has them (an elevated terminal, or an
 * SSH session of an administrator), otherwise through the UAC prompt (`Start-Process -Verb RunAs`). Exit code 1223 when
 * the prompt was declined or could not be shown.
 */
export function elevatedScript(inner: string) {
  const encoded = encodeCommand(inner)
  return [
    prelude,
    "$identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()",
    "if ($identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {",
    `  & ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}'))))`,
    "  exit 0",
    "}",
    "try {",
    "  $child = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList " +
      `@('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', '${encoded}')`,
    "  exit $child.ExitCode",
    "} catch {",
    "  [Console]::Error.WriteLine($_.Exception.Message)",
    "  exit 1223",
    "}",
  ].join("\n")
}

/**
 * Reads our group's rules, the firewall's state per profile and the active networks' categories, as JSON. It needs no
 * administrator rights. The firewall's COM object answers in a fraction of the time `Get-NetFirewallRule` takes.
 */
export const detectScript = guarded([
  "$policy = New-Object -ComObject HNetCfg.FwPolicy2",
  `$rules = @($policy.Rules | Where-Object { $_.Grouping -eq ${quote(ruleGroup)} } | ForEach-Object {`,
  "  [ordered]@{ name = [string]$_.Name; program = [string]$_.ApplicationName; protocol = [int]$_.Protocol;",
  "    profiles = [int]$_.Profiles; enabled = [bool]$_.Enabled; inbound = ([int]$_.Direction -eq 1);",
  "    allow = ([int]$_.Action -eq 1); remote = [string]$_.RemoteAddresses } })",
  "$networks = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object {",
  "  [ordered]@{ name = [string]$_.Name; interface = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory } })",
  "$enabled = @{}; $blocked = @{}",
  "foreach ($entry in @(@('domain', 1), @('private', 2), @('public', 4))) {",
  "  $enabled[$entry[0]] = [bool]$policy.FirewallEnabled($entry[1])",
  "  $blocked[$entry[0]] = [bool]$policy.BlockAllInboundTraffic($entry[1]) }",
  "ConvertTo-Json -Compress -Depth 4 -InputObject ([ordered]@{ rules = $rules; networks = $networks;",
  "  current = [int]$policy.CurrentProfileTypes; enabled = $enabled; blockAll = $blocked })",
])

/** PowerShell's `-EncodedCommand`: the script as base64 of UTF-16LE, so no quoting reaches the command line. */
export function encodeCommand(script: string) {
  return Buffer.from(script, "utf16le").toString("base64")
}

export interface PowerShellResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** Runs a PowerShell script; tests replace it. */
export type PowerShell = (script: string, timeout: number) => Promise<PowerShellResult>

export const powershell: PowerShell = async (script, timeout) => {
  const child = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encodeCommand(script),
    ],
    { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout, windowsHide: true },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stdout, stderr }
}

// --- What the firewall says.

export interface FirewallRuleState {
  readonly name: string
  readonly program: string
  /** 6 TCP, 17 UDP, 256 any. */
  readonly protocol: number
  /** Bits: 1 Domain, 2 Private, 4 Public. */
  readonly profiles: number
  readonly enabled: boolean
  readonly inbound: boolean
  readonly allow: boolean
  readonly remote: string
}

export interface NetworkState {
  readonly name: string
  readonly interface: string
  /** `Public`, `Private` or `DomainAuthenticated`. */
  readonly category: string
}

type Profiles = Readonly<Record<"domain" | "private" | "public", boolean>>

export interface FirewallState {
  readonly rules: readonly FirewallRuleState[]
  readonly networks: readonly NetworkState[]
  /** The active profiles, as bits. */
  readonly current: number
  readonly enabled: Profiles
  readonly blockAll: Profiles
}

/** Windows PowerShell 5.1 sometimes writes an array as `{value: [...], Count}`, and one element as the element. */
function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value && typeof value === "object" && Array.isArray((value as { value?: unknown }).value))
    return (value as { value: unknown[] }).value
  return value && typeof value === "object" ? [value] : []
}

const text = (value: unknown) => (typeof value === "string" ? value : "")
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0)
const profiles = (value: unknown): Profiles => {
  const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>
  return { domain: record.domain === true, private: record.private === true, public: record.public === true }
}

/** Parses what `detectScript` prints, or undefined when it is not that. */
export function parseState(output: string): FirewallState | undefined {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(output.trim())
  } catch {
    return undefined
  }
  if (!value || typeof value !== "object") return undefined
  return {
    rules: list(value.rules).map((rule) => {
      const entry = rule as Record<string, unknown>
      return {
        name: text(entry.name),
        program: text(entry.program),
        protocol: number(entry.protocol),
        profiles: number(entry.profiles),
        enabled: entry.enabled === true,
        inbound: entry.inbound === true,
        allow: entry.allow === true,
        remote: text(entry.remote),
      }
    }),
    networks: list(value.networks).map((network) => {
      const entry = network as Record<string, unknown>
      return { name: text(entry.name), interface: text(entry.interface), category: text(entry.category) }
    }),
    current: number(value.current),
    enabled: profiles(value.enabled),
    blockAll: profiles(value.blockAll),
  }
}

// --- What that means for remote access.

export type Feature = "direct" | "local"

export interface Advice {
  /** Features no rule lets in on the active networks Windows does not call Public. */
  readonly blocked: readonly Feature[]
  /** Active networks Windows calls Public where a feature that is on is not let in. */
  readonly publicNetworks: readonly string[]
  /** Windows blocks every incoming connection on an active network, whatever the rules say. */
  readonly shielded: boolean
}

const bits = { domain: 1, private: 2, public: 4 } as const
const categoryBit = (category: string) =>
  category === "Public" ? bits.public : category === "Private" ? bits.private : category ? bits.domain : 0

const samePath = (a: string, b: string) =>
  path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase()

/** The active networks (name and profile bit); without names, the active profiles alone. */
function activeNetworks(state: FirewallState) {
  const named = state.networks
    .map((network) => ({ name: network.name || network.interface, bit: categoryBit(network.category) }))
    .filter((network) => network.bit)
  if (named.length) return named
  return Object.values(bits)
    .filter((bit) => state.current & bit)
    .map((bit) => ({ name: "", bit }))
}

const firewallOn = (state: FirewallState, bit: number) =>
  bit === bits.public ? state.enabled.public : bit === bits.private ? state.enabled.private : state.enabled.domain
const blocksAll = (state: FirewallState, bit: number) =>
  bit === bits.public ? state.blockAll.public : bit === bits.private ? state.blockAll.private : state.blockAll.domain

/** Which features that are on the firewall keeps the apps on the active networks from reaching. */
export function advise(state: FirewallState, wanted: Readonly<Record<Feature, boolean>>, programs: Programs): Advice {
  const needs: { feature: Feature; protocol: number; program?: string }[] = []
  if (wanted.direct) needs.push({ feature: "direct", protocol: 6, program: programs.cavcode })
  if (wanted.local && programs.engine) needs.push({ feature: "local", protocol: 17, program: programs.engine })
  const networks = activeNetworks(state).filter((network) => firewallOn(state, network.bit))
  const blocked = new Set<Feature>()
  const publicNetworks = new Set<string>()
  for (const need of needs) {
    const covered = state.rules
      .filter(
        (rule) =>
          rule.enabled &&
          rule.inbound &&
          rule.allow &&
          (rule.protocol === need.protocol || rule.protocol === 256) &&
          !!rule.program &&
          samePath(rule.program, need.program!),
      )
      .reduce((all, rule) => all | rule.profiles, 0)
    for (const network of networks) {
      if (covered & network.bit) continue
      if (network.bit === bits.public) publicNetworks.add(network.name)
      else blocked.add(need.feature)
    }
    // No rule at all: the command is needed whatever the network.
    if (!covered && networks.length) blocked.add(need.feature)
  }
  return {
    blocked: [...blocked],
    publicNetworks: [...publicNetworks],
    shielded: networks.some((network) => blocksAll(state, network.bit)),
  }
}

/** What the status says about an advice: what is blocked, why, and the exact command to run. Empty when nothing is. */
export function hints(advice: Advice, wanted: Readonly<Record<Feature, boolean>>): string[] {
  const lines: string[] = []
  const what = [wanted.direct ? "direct connections" : "", wanted.local ? "local sessions" : ""]
    .filter(Boolean)
    .join(" or ")
  if (advice.publicNetworks.length) {
    const names = advice.publicNetworks.filter(Boolean)
    const network = names.length ? `this network (${names.join(", ")})` : "this network"
    lines.push(
      `Windows Firewall: Windows calls ${network} Public, so the apps on it cannot reach ${what}. ` +
        `Make it a Private network in Windows settings${advice.blocked.length ? " and run: cavcode remote firewall" : ""}` +
        "; or allow Public networks too: cavcode remote firewall --public",
    )
  } else if (advice.blocked.length) {
    const blocked = advice.blocked.map((feature) => (feature === "direct" ? "direct connections" : "local sessions"))
    lines.push(
      `Windows Firewall keeps the apps on this network from ${blocked.join(" and ")}. Allow them with: cavcode remote firewall`,
    )
  }
  if (advice.shielded)
    lines.push(
      'Windows Firewall blocks every incoming connection on this network ("Block all incoming connections"), whatever the rules say.',
    )
  if (lines.length) lines.push("Relayed sessions, and peer-to-peer connections the relay sets up, work anyway.")
  return lines
}

// --- The cached check.

interface Cached {
  readonly checked: number
  readonly state: FirewallState
}

/** How long a check stays good for the status: the network may change, but PowerShell is slow. */
export const checkMaxAge = 2 * 60_000

const cachePath = () => Paths.firewall

/** The last check, however old (the interface reads it on every render). */
export function cached(): Cached | undefined {
  const value = readJson<Cached>(cachePath())
  return value && typeof value.checked === "number" && value.state ? value : undefined
}

let running: Promise<FirewallState | undefined> | undefined

/** The firewall's state, checked again when the last check is older than `maxAge`; undefined off Windows or on failure. */
export async function check(
  options: { maxAge?: number; run?: PowerShell; platform?: NodeJS.Platform } = {},
): Promise<FirewallState | undefined> {
  if ((options.platform ?? process.platform) !== "win32") return undefined
  const last = cached()
  if (last && Date.now() - last.checked < (options.maxAge ?? checkMaxAge)) return last.state
  running ??= (async () => {
    try {
      const result = await (options.run ?? powershell)(detectScript, 15_000)
      const state = result.code === 0 ? parseState(result.stdout) : undefined
      if (state) writeJson(cachePath(), { checked: Date.now(), state } satisfies Cached)
      return state ?? last?.state
    } catch {
      return last?.state
    } finally {
      running = undefined
    }
  })()
  return running
}

/** Forgets the last check, so the next one reads the firewall again (after the rules changed). */
export function forget() {
  writeJson(cachePath(), {})
}

/** What remote access is on for, from the settings: nothing when remote access is off. */
export function wantedFeatures(): Record<Feature, boolean> {
  const settings = Settings.read()
  const on = Settings.remoteEnabled(settings)
  return { direct: on && Settings.directEnabled(settings), local: on && Settings.localEnabled(settings) }
}

/** The status lines about the firewall, from a check at most `maxAge` old. Empty off Windows or when nothing blocks. */
export async function statusHints(options: { maxAge?: number; run?: PowerShell; platform?: NodeJS.Platform } = {}) {
  const wanted = wantedFeatures()
  if (!wanted.direct && !wanted.local) return []
  const state = await check(options)
  return state ? hints(advise(state, wanted, currentPrograms()), wanted) : []
}

/** The same from the last check only, whatever its age: for the interface, which never waits on PowerShell. */
export function cachedHints(platform: NodeJS.Platform = process.platform) {
  if (platform !== "win32") return []
  const wanted = wantedFeatures()
  const last = cached()
  if (!last || (!wanted.direct && !wanted.local)) return []
  return hints(advise(last.state, wanted, currentPrograms()), wanted)
}

// --- Changing the rules.

export class FirewallError extends Error {}

/** Adds (or replaces) CavCode's rules, through UAC when needed; returns the rules added. */
export async function allow(
  options: { includePublic?: boolean; programs?: Programs; run?: PowerShell } = {},
): Promise<Rule[]> {
  const rules = rulesFor(options.programs ?? currentPrograms())
  await elevated(allowScript(rules, options.includePublic ?? false), options.run)
  return rules
}

/** Removes CavCode's rules, through UAC when needed. */
export async function remove(options: { run?: PowerShell } = {}) {
  await elevated(removeScript(), options.run)
}

async function elevated(inner: string, run: PowerShell = powershell) {
  const result = await run(elevatedScript(inner), 10 * 60_000)
  forget()
  if (result.code === 1223)
    throw new FirewallError(
      "Windows did not give administrator rights (the prompt was declined or could not be shown). Run it again from a terminal opened as administrator.",
    )
  if (result.code !== 0) {
    const detail = readableError(result.stderr) || result.stdout.trim().split("\n").slice(-3).join(" ").trim()
    throw new FirewallError(
      `Windows Firewall refused the change${detail ? `: ${detail}` : ` (exit code ${result.code})`}`,
    )
  }
}

/**
 * The message in what PowerShell wrote to stderr: plain lines, or its CLIXML form (`#< CLIXML` and `<S S="Error">`
 * elements) when the output is redirected.
 */
export function readableError(stderr: string) {
  const trimmed = stderr.trim()
  if (!trimmed.startsWith("#< CLIXML")) return trimmed.split(/\r?\n/).slice(-3).join(" ").trim()
  const lines = [...trimmed.matchAll(/<S S="Error">([^<]*)<\/S>/g)]
    .map((match) =>
      match[1]!
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&"),
    )
    .join("")
    .split("_x000D__x000A_")
  // The message, without the location PowerShell adds after it (a line, then `+ …` lines with the code).
  const code = lines.findIndex((line) => line.trimStart().startsWith("+"))
  const message = code > 0 ? lines.slice(0, code - 1) : lines
  return message.join(" ").replace(/\s+/g, " ").trim()
}

export * as Firewall from "./firewall"
