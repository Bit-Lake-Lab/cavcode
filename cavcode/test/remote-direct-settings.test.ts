// The direct-connections setting (on unless turned off, `CAVCODE_REMOTE_DIRECT=0` forces it off) and how the status
// names a device's path.
import "./lib/home"
import { afterEach, expect, test } from "bun:test"

const { Settings } = await import("../src/settings")
const { setDirect } = await import("../src/cli/remote")
const { pathLabel } = await import("../src/remote/status")

afterEach(() => {
  delete process.env.CAVCODE_REMOTE_DIRECT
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

test("the status names each path the way the apps do", () => {
  const device = { channel: "ch_1", name: "Pixel 9", since: 0 }
  expect(pathLabel(device)).toBe("relay")
  expect(pathLabel({ ...device, path: "relay" })).toBe("relay")
  expect(pathLabel({ ...device, path: "lan" })).toBe("direct · this network")
  expect(pathLabel({ ...device, path: "iroh" })).toBe("direct · internet")
  expect(pathLabel({ ...device, path: "lan", detached: true })).toBe("direct · this network · relay lost, waiting")
})
