#!/usr/bin/env bun
// Pins a cavchat-p2p build: `bun cavcode/script/bump-p2p.ts <commit>` reads the sidecar of that commit from
// /Volumes/Data/cavcode-dist/p2p/<commit>/<target>/ (or CAVCODE_P2P_DIST), checks it against that folder's
// SHA256SUMS (every binary must be listed there with the same hash), asks the host one for its version (0.2.0 or
// later, what a release may ship) and rewrites cavcode/p2p.json. The release refuses a binary whose hash differs
// (FORK.md §9.1), like the Mesh runtime's.
import { createHash } from "crypto"
import fs from "fs"
import path from "path"
import { host, p2pDist, targets } from "./targets"
import { releasableEngine } from "../src/remote/p2p/binary"

const commit = process.argv[2]
if (!commit) {
  console.error("usage: bun cavcode/script/bump-p2p.ts <cavchat-p2p commit>")
  process.exit(2)
}
const root = path.resolve(import.meta.dirname, "..", "..")
const file = path.join(root, "cavcode", "p2p.json")
const base = path.join(p2pDist, commit)
if (!fs.existsSync(base)) throw new Error(`No cavchat-p2p build for ${commit} in ${p2pDist}`)

// SHA256SUMS lists `<hash>  <target>/<file>` for every artifact of the build.
const sums = new Map<string, string>()
const listed = path.join(base, "SHA256SUMS")
if (!fs.existsSync(listed)) throw new Error(`No ${listed}: the build must list its artifacts`)
for (const line of fs.readFileSync(listed, "utf8").split("\n")) {
  const match = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/)
  if (match) sums.set(match[2]!.trim(), match[1]!)
}

const pinned: Record<string, { file: string; sha256: string; size: number }> = {}
for (const target of targets) {
  const relative = `${target.name}/cavchat-p2p${target.exe}`
  const binary = path.join(base, relative)
  if (!fs.existsSync(binary)) throw new Error(`Missing ${binary}`)
  const bytes = fs.readFileSync(binary)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const expected = sums.get(relative)
  if (!expected) throw new Error(`${relative} is not listed in ${listed}`)
  if (expected !== sha256) throw new Error(`${relative} does not match ${listed}`)
  pinned[target.name] = { file: relative, sha256, size: bytes.length }
}

const mine = host()
if (!mine) throw new Error("This machine is not one of the release targets")
const result = Bun.spawnSync([path.join(base, pinned[mine.name]!.file), "--version"], {
  stdout: "pipe",
  stderr: "pipe",
})
const text = (result.stdout.toString() + result.stderr.toString()).trim()
const version = text.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/)?.[0]
if (result.exitCode !== 0 || !version) throw new Error(`cavchat-p2p --version failed: ${text}`)
const refusal = releasableEngine(version)
if (refusal) throw new Error(refusal.replace("p2p.json pins", "this build is"))

fs.writeFileSync(file, JSON.stringify({ version, commit, targets: pinned }, null, 2) + "\n")
console.log(`cavcode/p2p.json now pins cavchat-p2p ${version} (${commit})`)
