// The direct-connections and local-sessions settings (on unless turned off, `CAVCODE_REMOTE_DIRECT=0` and
// `CAVCODE_REMOTE_LOCAL=0` force them off) and how the status names a device's path.
import "./lib/home"
import { afterEach, expect, test } from "bun:test"

const { Settings } = await import("../src/settings")
const { setDirect, setLocal } = await import("../src/cli/remote")
const { pathLabel } = await import("../src/remote/status")

afterEach(() => {
  delete process.env.CAVCODE_REMOTE_DIRECT
  delete process.env.CAVCODE_REMOTE_LOCAL
})

test("direct connections are on by default, follow the setting, and the variable forces them off", () => {
  expect(Settings.directEnabled({})).toBe(true)
  expect(Settings.directEnabled({ remote: { enabled: true } })).toBe(true)
  expect(Settings.directEnabled({ remote: { direct: false } })).toBe(false)
  setDirect(false)
  expect(Settings.read().remote?.direct).toBe(false)
  expect(Settings.directEnabled()).toBe(false)
  setDirect(true)
  expect(Settings.directEnabled()).toBe(true)
  process.env.CAVCODE_REMOTE_DIRECT = "0"
  expect(Settings.directEnabled()).toBe(false)
})

test("local sessions are on by default, follow the setting, and the variable forces them off", () => {
  expect(Settings.localEnabled({})).toBe(true)
  expect(Settings.localEnabled({ remote: { local: false } })).toBe(false)
  setLocal(false)
  expect(Settings.read().remote?.local).toBe(false)
  expect(Settings.localEnabled()).toBe(false)
  setLocal(true)
  expect(Settings.localEnabled()).toBe(true)
  process.env.CAVCODE_REMOTE_LOCAL = "0"
  expect(Settings.localEnabled()).toBe(false)
})

test("the status names each path the way the apps do", () => {
  const device = { channel: "ch_1", name: "Pixel 9", since: 0 }
  expect(pathLabel(device)).toBe("relay")
  expect(pathLabel({ ...device, path: "relay" })).toBe("relay")
  expect(pathLabel({ ...device, path: "lan" })).toBe("direct · this network")
  expect(pathLabel({ ...device, path: "iroh" })).toBe("direct · internet")
  expect(pathLabel({ ...device, path: "iroh", network: "public" })).toBe("direct · internet")
  expect(pathLabel({ ...device, path: "iroh", network: "private" })).toBe("direct · this network")
  expect(pathLabel({ ...device, path: "local" })).toBe("local · without the relay")
  expect(pathLabel({ ...device, path: "lan", detached: true })).toBe("direct · this network · relay lost, waiting")
})
