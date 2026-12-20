// The release signs the macOS engine (script/lib/sign.ts) after p2p.json pinned its hash, and a built CavCode runs only
// the engine whose size and hash match the pin. So signing an engine that is already signed must not change a byte.
import { home } from "./lib/home"
import { $ } from "bun"
import { createHash } from "crypto"
import { expect, test } from "bun:test"
import fs from "fs"
import path from "path"

const { engineIdentifier, signEngine, signedAsReleased } = await import("../script/lib/sign")
const { p2pDist } = await import("../script/targets")
const binary = await import("../src/remote/p2p/binary")
const pin = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "..", "p2p.json"), "utf8"))

const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex")
const macOS = process.platform === "darwin"

test.skipIf(!macOS)(
  "signing an engine again keeps its bytes, with the hardened runtime and no entitlements",
  async () => {
    // Any Mach-O executable stands in for the engine.
    const file = path.join(home, "engine")
    fs.copyFileSync("/usr/bin/true", file)
    await $`codesign --remove-signature ${file}`.quiet()
    expect(await signedAsReleased(file)).toBe(false)
    await signEngine(file)
    const signed = sha256(file)
    await signEngine(file)
    expect(sha256(file)).toBe(signed)
    expect(await signedAsReleased(file)).toBe(true)
    const shown = await $`codesign -dv --entitlements - ${file}`.quiet().nothrow()
    const text = shown.stdout.toString() + shown.stderr.toString()
    expect(text).toContain(`Identifier=${engineIdentifier}`)
    expect(text).toMatch(/flags=0x\w+\(adhoc,runtime\)/)
    // codesign lists entitlements as `[Key] …` (older versions: `<key>…`); the engine has none.
    expect(text).not.toMatch(/\[Key\]|<key>/)
  },
)

const pinned = pin.targets[binary.platformTarget()] as { file: string; sha256: string } | undefined
const engine = pinned ? path.join(p2pDist, pin.commit, pinned.file) : undefined

test.skipIf(!macOS || !engine || !fs.existsSync(engine))(
  "the pinned engine still matches p2p.json after the release signs it",
  async () => {
    const file = path.join(home, "cavchat-p2p")
    fs.copyFileSync(engine!, file)
    await signEngine(file)
    expect(sha256(file)).toBe(pinned!.sha256)
    expect(binary.matchesPin(file)).toBe(true)
  },
)
