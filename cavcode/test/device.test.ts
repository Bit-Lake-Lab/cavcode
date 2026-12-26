// The device object CavCode signs in with: an installation id that a new data folder on the same computer keeps, and the
// Mac's own name.
import "./lib/home"
import { expect, test } from "bun:test"
import fs from "fs"

const device = await import("../src/account/device")
const { Paths } = await import("../src/paths")

const MACHINE = "12345678-9abc-def0-1234-56789abcdef0"

test("the derived id is SHA-256 of product, machine and user in base64url", () => {
  // Same vectors as the CavChat app's MachineInstallationIdTest.
  expect(device.deriveInstallationID("cavcode", MACHINE, "ana")).toBe("s-Jg-dxE9057zEVJv_tdrhZMKxX0DIPIVapZ4MxoUbw")
  expect(device.deriveInstallationID("cavchat", MACHINE, "ana")).toBe("YFyhM9AR36GOnHN6B5dSti5e-8fkOuruVzw2zQ0fttc")
  expect(device.deriveInstallationID("cavcode", MACHINE, "bob")).not.toBe(
    device.deriveInstallationID("cavcode", MACHINE, "ana"),
  )
  expect(device.deriveInstallationID("cavcode", MACHINE, "ana")).toMatch(/^[A-Za-z0-9_-]{43}$/)
})

test("machine ids are trimmed, lower-cased and placeholders refused", () => {
  expect(device.normalizeMachineID(` ${MACHINE.toUpperCase()}\n`)).toBe(MACHINE)
  expect(device.normalizeMachineID("0123456789abcdef0123456789abcdef\n")).toBe("0123456789abcdef0123456789abcdef")
  for (const bad of [
    undefined,
    "",
    "  ",
    "uninitialized",
    "00000000-0000-0000-0000-000000000000",
    "ffffffffffffffff",
    "abc123",
    "not-a-hex-id-at-all",
  ])
    expect(device.normalizeMachineID(bad)).toBeUndefined()
})

test("the machine id is read from ioreg and reg output", () => {
  const ioreg = `+-o Mac16,1  <class IOPlatformExpertDevice, id 0x100000245, registered, matched, active, busy 0 (2 ms), retain 39>
    {
      "IOPlatformSerialNumber" = "XXXXXXXXXX"
      "IOPlatformUUID" = "${MACHINE.toUpperCase()}"
      "model" = <"Mac16,1">
    }`
  expect(device.parseIOPlatformUUID(ioreg)).toBe(MACHINE)
  expect(device.parseIOPlatformUUID("no uuid here")).toBeUndefined()
  expect(device.parseIOPlatformUUID(undefined)).toBeUndefined()
  const reg = `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${MACHINE}\r\n\r\n`
  expect(device.parseMachineGuid(reg)).toBe(MACHINE)
  expect(
    device.parseMachineGuid("ERROR: The system was unable to find the specified registry key or value."),
  ).toBeUndefined()
})

test("without a machine id a new installation gets a random id", () => {
  const a = device.newInstallationID(() => undefined, "ana")
  const b = device.newInstallationID(() => undefined, "ana")
  expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
  expect(a).not.toBe(b)
  expect(device.newInstallationID(() => MACHINE, "ana")).toBe(device.deriveInstallationID("cavcode", MACHINE, "ana"))
})

test("this computer's machine id is found", () => {
  const id = device.machineID()
  if (process.platform === "darwin")
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  if (id !== undefined) expect(device.normalizeMachineID(id)).toBe(id)
})

test("a stored installation id is kept as it is", () => {
  fs.mkdirSync(Paths.data, { recursive: true })
  fs.writeFileSync(Paths.device, JSON.stringify({ installation_id: "Legacy_random-id" }))
  expect(device.installationID()).toBe("Legacy_random-id")
  expect(JSON.parse(fs.readFileSync(Paths.device, "utf8"))).toEqual({ installation_id: "Legacy_random-id" })
})

test("a new data folder on the same computer gets the same installation id", () => {
  fs.rmSync(Paths.device, { force: true })
  const first = device.installationID()
  expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  expect(JSON.parse(fs.readFileSync(Paths.device, "utf8")).installation_id).toBe(first)
  fs.rmSync(Paths.device, { force: true })
  const second = device.installationID()
  if (device.machineID()) {
    expect(second).toBe(first)
    expect(first).toHaveLength(43)
  } else expect(second).not.toBe(first)
  // An id the API would refuse is replaced.
  fs.writeFileSync(Paths.device, JSON.stringify({ installation_id: "bad id!" }))
  expect(device.installationID()).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
})

test("on macOS the device is named like the CavChat app names it", () => {
  const name = device.hostName()
  expect(name.length).toBeGreaterThan(0)
  expect(name.length).toBeLessThanOrEqual(60)
  if (process.platform !== "darwin") return
  const computer = Bun.spawnSync(["/usr/sbin/scutil", "--get", "ComputerName"]).stdout.toString().trim()
  if (computer) expect(name).toBe(computer.slice(0, 60))
})
