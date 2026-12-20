// Windows Firewall and remote access (docs/cli.md "Windows Firewall") with a scripted PowerShell: the rules
// `cavcode remote firewall` adds and removes (only its own group, elevated through UAC when needed), reading the rules
// and the networks back, what the status says about them, and the cached check that keeps PowerShell off the hot path.
import "./lib/home"
import fs from "fs"
import path from "path"
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"

const { Firewall } = await import("../src/remote/firewall")
const { Paths } = await import("../src/paths")
const { AccountStore } = await import("../src/account/store")
const { Settings } = await import("../src/settings")
const { printStatus } = await import("../src/cli/remote")

const programs = {
  cavcode: "C:\\Users\\Pat O'Neil\\.cavcode\\bin\\cavcode.exe",
  engine: "C:\\Users\\Pat O'Neil\\.cavcode\\bin\\cavchat-p2p.exe",
}

/** What the detection script printed on a Windows 11 laptop on a Public Wi-Fi, with the rules added. */
const detected = {
  rules: [
    {
      name: "CavCode connection engine (UDP)",
      program: programs.engine,
      protocol: 17,
      profiles: 3,
      enabled: true,
      inbound: true,
      allow: true,
      remote: "LocalSubnet",
    },
    {
      name: "CavCode direct connections (TCP)",
      program: programs.cavcode,
      protocol: 6,
      profiles: 3,
      enabled: true,
      inbound: true,
      allow: true,
      remote: "LocalSubnet",
    },
  ],
  networks: [{ name: "Guara 5G", interface: "Wi-Fi", category: "Public" }],
  current: 4,
  enabled: { private: true, domain: true, public: true },
  blockAll: { private: false, domain: false, public: false },
}

const decode = (script: string) => {
  const encoded = /FromBase64String\('([^']+)'\)/.exec(script)?.[1]
  return encoded ? Buffer.from(encoded, "base64").toString("utf16le") : undefined
}

/** A scripted PowerShell: records each script and answers with `answer`. */
function powershell(answer: (script: string) => { code?: number; stdout?: string; stderr?: string } = () => ({})) {
  const scripts: string[] = []
  const run = async (script: string) => {
    scripts.push(script)
    const result = answer(script)
    return { code: result.code ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
  }
  return { run, scripts }
}

beforeEach(() => {
  fs.rmSync(Paths.firewall, { force: true })
})

afterEach(() => {
  AccountStore.clear()
  fs.rmSync(Paths.remote, { force: true })
  Settings.update(() => ({}))
})

// --- The rules.

test("the rules let in CavCode over TCP and the engine over UDP, from the local subnet, in CavCode's group only", () => {
  const rules = Firewall.rulesFor(programs)
  expect(rules.map((rule) => [rule.id, rule.protocol, rule.program])).toEqual([
    ["CavCode-Direct-TCP", "TCP", programs.cavcode],
    ["CavCode-Engine-UDP", "UDP", programs.engine],
  ])
  expect(Firewall.rulesFor({ cavcode: programs.cavcode }).map((rule) => rule.id)).toEqual(["CavCode-Direct-TCP"])
  const script = Firewall.allowScript(rules, false)
  // Our group's rules are replaced, so running it twice leaves two rules; nothing else is removed.
  expect(script.match(/Remove-NetFirewallRule/g)).toHaveLength(1)
  expect(script).toContain(
    "Get-NetFirewallRule -Group 'CavCode' -ErrorAction SilentlyContinue | Remove-NetFirewallRule",
  )
  expect(script.match(/New-NetFirewallRule/g)).toHaveLength(2)
  for (const line of script.split("\n").filter((line) => line.includes("New-NetFirewallRule"))) {
    expect(line).toContain("-Group 'CavCode' -Direction Inbound -Action Allow")
    expect(line).toContain("-RemoteAddress LocalSubnet -Profile Domain,Private ")
  }
  // Paths are quoted for PowerShell, apostrophes included.
  expect(script).toContain("-Program 'C:\\Users\\Pat O''Neil\\.cavcode\\bin\\cavcode.exe'")
  expect(script).toContain("-Protocol UDP -Program 'C:\\Users\\Pat O''Neil\\.cavcode\\bin\\cavchat-p2p.exe'")
  expect(Firewall.allowScript(rules, true)).toContain("-Profile Domain,Private,Public ")
  expect(Firewall.removeScript()).toContain("Get-NetFirewallRule -Group 'CavCode'")
  expect(Firewall.removeScript()).not.toContain("New-NetFirewallRule")
})

test("changes run as administrator: directly when already elevated, otherwise through the UAC prompt", () => {
  const inner = Firewall.allowScript(Firewall.rulesFor(programs), false)
  const script = Firewall.elevatedScript(inner)
  expect(script).toContain("IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)")
  expect(script).toContain("Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru")
  expect(script).toContain("exit 1223")
  // The same script in both branches, encoded so no quoting reaches the command line.
  expect(decode(script)).toBe(inner)
  expect(script).toContain(`'-EncodedCommand', '${Firewall.encodeCommand(inner)}'`)
  expect(Buffer.from(Firewall.encodeCommand("é"), "base64").toString("utf16le")).toBe("é")
})

test("adding and removing the rules: what runs, a declined prompt, a refusal, and the check read again", async () => {
  fs.mkdirSync(path.dirname(Paths.firewall), { recursive: true })
  fs.writeFileSync(Paths.firewall, JSON.stringify({ checked: Date.now(), state: detected }))
  const ok = powershell()
  const rules = await Firewall.allow({ programs, includePublic: true, run: ok.run })
  expect(rules).toHaveLength(2)
  expect(decode(ok.scripts[0]!)).toBe(Firewall.allowScript(rules, true))
  expect(Firewall.cached()).toBeUndefined()
  await Firewall.remove({ run: ok.run })
  expect(decode(ok.scripts[1]!)).toBe(Firewall.removeScript())
  const declined = powershell(() => ({ code: 1223, stderr: "The operation was canceled by the user." }))
  expect(Firewall.allow({ programs, run: declined.run })).rejects.toThrow("did not give administrator rights")
  const refused = powershell(() => ({ code: 1, stderr: "The protocol is invalid.\r\n" }))
  expect(Firewall.remove({ run: refused.run })).rejects.toThrow(
    "Windows Firewall refused the change: The protocol is invalid.",
  )
})

test("PowerShell's errors read as their message, also in the CLIXML form of a redirected stderr", () => {
  const clixml =
    '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' +
    '<S S="Error">Get-NetFirewallRule : No MSFT_NetFirewallRule objects found with property _x000D__x000A_</S>' +
    "<S S=\"Error\">'CavCode-X' equal to &apos;x&apos;._x000D__x000A_</S>" +
    '<S S="Error">At line:1 char:76_x000D__x000A_</S>' +
    "<S S=\"Error\">+ ... Get-NetFirewallRule -Name 'CavCode-X'_x000D__x000A_</S>" +
    '<S S="Error">    + CategoryInfo          : ObjectNotFound_x000D__x000A_</S></Objs>'
  expect(Firewall.readableError(clixml)).toBe(
    "Get-NetFirewallRule : No MSFT_NetFirewallRule objects found with property 'CavCode-X' equal to 'x'.",
  )
  expect(Firewall.readableError("one\r\ntwo\r\n")).toBe("one two")
})

// --- Reading the firewall back.

test("what the detection prints is read, in the shapes Windows PowerShell 5.1 writes arrays in", () => {
  expect(Firewall.detectScript).toContain("New-Object -ComObject HNetCfg.FwPolicy2")
  expect(Firewall.detectScript).toContain("$_.Grouping -eq 'CavCode'")
  expect(Firewall.detectScript).not.toMatch(/New-NetFirewallRule|Remove-NetFirewallRule|Set-Net/)
  expect(Firewall.parseState(JSON.stringify(detected))).toEqual(detected)
  const wrapped = Firewall.parseState(
    JSON.stringify({ ...detected, rules: { value: detected.rules, Count: 2 }, networks: detected.networks[0] }),
  )
  expect(wrapped?.rules).toHaveLength(2)
  expect(wrapped?.networks).toEqual(detected.networks)
  expect(Firewall.parseState("Get-NetConnectionProfile : not found")).toBeUndefined()
  expect(Firewall.parseState("null")).toBeUndefined()
})

const both = { direct: true, local: true }
const privateNetwork = {
  ...detected,
  networks: [{ name: "Home", interface: "Wi-Fi", category: "Private" }],
  current: 2,
}

test("no rules on a Private network: the status names what is blocked and the command", () => {
  const advice = Firewall.advise({ ...privateNetwork, rules: [] }, both, programs)
  expect(advice).toEqual({ blocked: ["direct", "local"], publicNetworks: [], shielded: false })
  expect(Firewall.hints(advice, both)).toEqual([
    "Windows Firewall keeps the apps on this network from direct connections and local sessions. Allow them with: cavcode remote firewall",
    "Relayed sessions, and peer-to-peer connections the relay sets up, work anyway.",
  ])
  // With the rules (paths compared as Windows does, whatever the case), nothing to say.
  const upper = {
    ...privateNetwork,
    rules: privateNetwork.rules.map((rule) => ({ ...rule, program: rule.program.toUpperCase() })),
  }
  expect(Firewall.hints(Firewall.advise(upper, both, programs), both)).toEqual([])
  // A rule for another copy of CavCode, or a disabled one, does not count.
  const moved = {
    ...privateNetwork,
    rules: [{ ...detected.rules[1]!, program: "D:\\old\\cavcode.exe" }, detected.rules[0]!],
  }
  expect(Firewall.advise(moved, both, programs).blocked).toEqual(["direct"])
  const disabled = { ...privateNetwork, rules: [{ ...detected.rules[0]!, enabled: false }, detected.rules[1]!] }
  expect(Firewall.advise(disabled, both, programs).blocked).toEqual(["local"])
})

test("a Public network: the rules do not apply there, and the status says how to fix it", () => {
  const advice = Firewall.advise(detected, both, programs)
  expect(advice).toEqual({ blocked: [], publicNetworks: ["Guara 5G"], shielded: false })
  expect(Firewall.hints(advice, both)[0]).toBe(
    "Windows Firewall: Windows calls this network (Guara 5G) Public, so the apps on it cannot reach direct connections or local sessions. Make it a Private network in Windows settings; or allow Public networks too: cavcode remote firewall --public",
  )
  // Without any rule, making it Private is not enough: the command is named too.
  const bare = Firewall.hints(Firewall.advise({ ...detected, rules: [] }, both, programs), both)[0]
  expect(bare).toContain("Make it a Private network in Windows settings and run: cavcode remote firewall;")
  // Rules that include Public: nothing to say.
  const everywhere = { ...detected, rules: detected.rules.map((rule) => ({ ...rule, profiles: 7 })) }
  expect(Firewall.hints(Firewall.advise(everywhere, both, programs), both)).toEqual([])
})

test("only what is on counts; a firewall that is off or blocks everything is said as such", () => {
  const none = { ...privateNetwork, rules: [] }
  expect(Firewall.advise(none, { direct: true, local: false }, programs).blocked).toEqual(["direct"])
  // No engine next to CavCode: local sessions cannot run, so no rule is asked for them.
  expect(Firewall.advise(none, both, { cavcode: programs.cavcode }).blocked).toEqual(["direct"])
  const off = { ...none, enabled: { domain: true, private: false, public: true } }
  expect(Firewall.hints(Firewall.advise(off, both, programs), both)).toEqual([])
  const shields = { ...privateNetwork, blockAll: { domain: false, private: true, public: false } }
  expect(Firewall.hints(Firewall.advise(shields, both, programs), both)[0]).toContain(
    "blocks every incoming connection",
  )
  // No connection profile listed: the active profiles alone decide.
  const unnamed = { ...none, networks: [], current: 4 }
  expect(Firewall.advise(unnamed, both, programs)).toMatchObject({ blocked: ["direct", "local"], publicNetworks: [""] })
  expect(Firewall.hints(Firewall.advise(unnamed, both, programs), both)[0]).toContain(
    "Windows calls this network Public",
  )
})

// --- The cached check.

test("the check runs PowerShell only on Windows, at most once per two minutes, and keeps the last answer", async () => {
  const shell = powershell(() => ({ stdout: JSON.stringify(detected) }))
  expect(await Firewall.check({ run: shell.run, platform: "darwin" })).toBeUndefined()
  expect(shell.scripts).toEqual([])
  expect(await Firewall.check({ run: shell.run, platform: "win32" })).toEqual(detected)
  expect(shell.scripts).toEqual([Firewall.detectScript])
  // Fresh: no PowerShell. Two at once share one run.
  await Firewall.check({ run: shell.run, platform: "win32" })
  expect(shell.scripts).toHaveLength(1)
  await Promise.all([
    Firewall.check({ run: shell.run, platform: "win32", maxAge: 0 }),
    Firewall.check({ run: shell.run, platform: "win32", maxAge: 0 }),
  ])
  expect(shell.scripts).toHaveLength(2)
  // A failing run keeps the last state.
  const broken = powershell(() => ({ code: 1, stderr: "COM error" }))
  expect(await Firewall.check({ run: broken.run, platform: "win32", maxAge: 0 })).toEqual(detected)
  expect(Firewall.cached()?.state).toEqual(detected)
})

test("the status shows the firewall's hints when remote access is on, and the interface reads them from the cache", async () => {
  AccountStore.write({
    uid: "uid-1",
    email: "pat@example.com",
    idToken: "id",
    idTokenExpiresAt: Date.now() + 3_600_000,
    refreshToken: "refresh",
    sessionId: "session-1",
    apiKey: "key",
    signedInAt: Date.now(),
  })
  const shell = powershell(() => ({ stdout: JSON.stringify({ ...privateNetwork, rules: [] }) }))
  // Remote access off: nothing to check.
  expect(await Firewall.statusHints({ run: shell.run, platform: "win32" })).toEqual([])
  expect(shell.scripts).toEqual([])
  Settings.update((current) => ({ ...current, remote: { enabled: true } }))
  const said = await Firewall.statusHints({ run: shell.run, platform: "win32" })
  expect(said[0]).toContain("Allow them with: cavcode remote firewall")
  expect(Firewall.cachedHints("win32")).toEqual(said)
  expect(Firewall.cachedHints("linux")).toEqual([])
  const lines: string[] = []
  const write = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  try {
    printStatus({ firewall: said })
  } finally {
    write.mockRestore()
  }
  const printed = lines.join("")
  expect(printed).toContain("Local sessions: on\n")
  expect(printed).toContain(`${said[0]}\n${said[1]}\n`)
})
