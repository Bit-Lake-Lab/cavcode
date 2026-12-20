// How a release signs the cavchat-p2p engine on macOS (FORK.md §9.2): ad hoc, with the hardened runtime, no
// entitlements and a fixed identifier. The fixed identifier makes the ad hoc signature deterministic: signing an engine
// that is already signed this way leaves it byte for byte the same, so the size and SHA-256 p2p.json pins (and a built
// CavCode checks before running the engine) survive the release's signing. Without it every signing gives new bytes.
// cavchat-p2p's build-all.sh signs its macOS sidecars with the same command before writing SHA256SUMS.
import { $ } from "bun"
import fs from "fs"
import os from "os"
import path from "path"

export const engineIdentifier = "cavchat-p2p"

/** Signs the engine at `file` in place, the way a release ships it, and verifies the signature. macOS only. */
export async function signEngine(file: string) {
  await $`codesign --force --sign - --options runtime --identifier ${engineIdentifier} ${file}`.quiet()
  await $`codesign --verify --strict ${file}`.quiet()
}

/**
 * Whether the engine at `file` is already signed the way a release signs it: a copy signed again comes out byte for
 * byte the same. The file itself is not touched.
 */
export async function signedAsReleased(file: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-sign-"))
  try {
    const copy = path.join(directory, path.basename(file))
    fs.copyFileSync(file, copy)
    await signEngine(copy)
    return Buffer.compare(fs.readFileSync(copy), fs.readFileSync(file)) === 0
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}
