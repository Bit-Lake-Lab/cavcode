// Which cavchat-p2p CavCode runs and how (FORK.md §9): a release ignores `CAVCODE_P2P_BIN` and runs only the pinned
// engine; the engine starts with a minimal environment; versions decide local sessions and what a release may ship.
import "./lib/home"
import fs from "fs"
import path from "path"
import { afterEach, expect, test } from "bun:test"
import { home } from "./lib/home"
import { testSidecar } from "./fake/p2p-client"

const { Brand } = await import("../src/brand")
const binary = await import("../src/remote/p2p/binary")
const pin = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "..", "p2p.json"), "utf8"))

const saved = { ...process.env }
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]
  Object.assign(process.env, saved)
  ;(Brand as { built: boolean }).built = false
})

test("development and tests may point at another engine; a release binary never does", () => {
  const other = path.join(home, "other-engine")
  fs.writeFileSync(other, "")
  process.env.CAVCODE_P2P_BIN = other
  expect(binary.sidecarBinary()).toBe(other)
  ;(Brand as { built: boolean }).built = true
  // No engine next to the test runner: a release finds none rather than the configured one.
  expect(binary.sidecarBinary()).not.toBe(other)
})

test("the engine starts with what it needs and nothing that changes how it loads or this process's secrets", () => {
  process.env.DYLD_INSERT_LIBRARIES = "/tmp/inject.dylib"
  process.env.LD_PRELOAD = "/tmp/inject.so"
  process.env.CAVCODE_SERVER_PASSWORD = "secret"
  process.env.LC_ALL = "es_ES.UTF-8"
  process.env.CCP_LOG = "debug"
  const env = binary.engineEnvironment({ CCP_LOG: undefined, EXTRA: "1" })
  expect(env.DYLD_INSERT_LIBRARIES).toBeUndefined()
  expect(env.LD_PRELOAD).toBeUndefined()
  expect(env.CAVCODE_SERVER_PASSWORD).toBeUndefined()
  expect(env.CCP_LOG).toBeUndefined()
  expect(env).toMatchObject({ HOME: home, LC_ALL: "es_ES.UTF-8", EXTRA: "1" })
  expect(env.PATH).toBe(process.env.PATH!)
  expect(binary.engineEnvironment().CCP_LOG).toBe("debug")
})

test("versions: local sessions need 0.2.0, and so does a release", () => {
  expect(binary.compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0)
  expect(binary.compareVersions("0.10.0", "0.2.0")).toBeGreaterThan(0)
  expect(binary.compareVersions("v0.2.0-rc.1", "0.2.0")).toBe(0)
  expect(binary.compareVersions("garbage", "0.2.0")).toBeNaN()
  expect(binary.supportsLocal("0.1.0")).toBe(false)
  expect(binary.supportsLocal("0.2.0")).toBe(true)
  expect(binary.supportsLocal(undefined)).toBe(false)
  expect(binary.releasableEngine("0.1.0")).toContain("needs 0.2.0")
  expect(binary.releasableEngine(undefined)).toContain("no usable")
  expect(binary.releasableEngine("x.y")).toContain("no usable")
  expect(binary.releasableEngine("0.2.0")).toBeUndefined()
  // The release check reads p2p.json: what is pinned now may ship.
  expect(binary.releasableEngine(pin.version)).toBeUndefined()
})

test.skipIf(process.platform === "win32")(
  "the version comes from `cavchat-p2p --version`, run with the minimal environment",
  () => {
    const script = path.join(home, "fake-engine")
    fs.writeFileSync(
      script,
      `#!/bin/sh\nif [ -n "$LD_PRELOAD$DYLD_INSERT_LIBRARIES" ]; then exit 3; fi\necho "cavchat-p2p 0.1.7"\n`,
    )
    fs.chmodSync(script, 0o755)
    process.env.LD_PRELOAD = "/tmp/inject.so"
    expect(binary.engineVersion(script)).toBe("0.1.7")
    expect(binary.engineVersion(path.join(home, "missing"))).toBeUndefined()
  },
)

test("only the file p2p.json pins for this platform passes as the bundled engine", () => {
  const target = binary.platformTarget()
  const expected = pin.targets[target]
  if (!expected) return
  const wrongSize = path.join(home, "short-engine")
  fs.writeFileSync(wrongSize, "x")
  expect(binary.matchesPin(wrongSize)).toBe(false)
  const sameSize = path.join(home, "same-size-engine")
  fs.writeFileSync(sameSize, Buffer.alloc(expected.size))
  expect(binary.matchesPin(sameSize)).toBe(false)
  expect(binary.matchesPin(path.join(home, "missing"))).toBe(false)
  expect(binary.matchesPin(sameSize, "plan9-mips")).toBe(false)
  const real = testSidecar()
  if (real && !process.env.CAVCODE_P2P_BIN) expect(binary.matchesPin(real)).toBe(true)
})
