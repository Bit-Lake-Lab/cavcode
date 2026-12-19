#!/usr/bin/env bun
// Pins a cavs-mesh build: `bun cavcode/script/bump-mesh.ts <commit>` reads the release binaries of that commit from
// /Volumes/Data/cavcode-dist/mesh/<commit>/<target>/ (or CAVCODE_MESH_DIST), hashes them, asks the host one for its
// version and the API level its server reports, and rewrites cavcode/mesh.json. The release refuses binaries whose hash
// differs (FORK.md §9.1).
import { createHash } from "crypto"
import fs from "fs"
import os from "os"
import path from "path"
import { host, meshDist, targets } from "./targets"

const commit = process.argv[2]
if (!commit) {
  console.error("usage: bun cavcode/script/bump-mesh.ts <cavs-mesh commit>")
  process.exit(2)
}
const root = path.resolve(import.meta.dirname, "..", "..")
const file = path.join(root, "cavcode", "mesh.json")
const current = JSON.parse(fs.readFileSync(file, "utf8"))
const base = path.join(meshDist, commit)
if (!fs.existsSync(base)) throw new Error(`No Mesh binaries for ${commit} in ${meshDist}`)

export function locate(target: (typeof targets)[number]) {
  const name = `cavs-mesh${target.exe}`
  for (const directory of target.mesh) {
    for (const candidate of [path.join(base, directory, name), path.join(base, directory, "bin", name)])
      if (fs.existsSync(candidate)) return path.relative(base, candidate)
  }
  return undefined
}

const pinned: Record<string, { file: string; sha256: string; size: number }> = {}
for (const target of targets) {
  const relative = locate(target)
  if (!relative)
    throw new Error(`Missing cavs-mesh for ${target.name} under ${base} (looked in ${target.mesh.join(", ")})`)
  const bytes = fs.readFileSync(path.join(base, relative))
  pinned[target.name] = {
    file: relative.replaceAll("\\", "/"),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  }
}

const mine = host()
if (!mine) throw new Error("This machine is not one of the release targets")
const result = Bun.spawnSync([path.join(base, pinned[mine.name]!.file), "--version"], {
  stdout: "pipe",
  stderr: "pipe",
})
const text = (result.stdout.toString() + result.stderr.toString()).trim()
const version = text.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/)?.[0]
if (result.exitCode !== 0 || !version) throw new Error(`cavs-mesh --version failed: ${text}`)

// The API level (cavchat-cloud docs/MODELS.md §3) is in the server's ready line; a server without one is level 0. It
// starts on an empty folder with a missing source, which it accepts, and stops after a second without requests.
const probe = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-mesh-probe-"))
const serve = Bun.spawnSync(
  [
    path.join(base, pinned[mine.name]!.file),
    "serve",
    "--source",
    path.join(probe, "no-source"),
    "--data-dir",
    path.join(probe, "data"),
    "--state-file",
    path.join(probe, "serve.json"),
    "--listen",
    "127.0.0.1:0",
    "--api-token",
    "probe",
    "--idle-exit",
    "1",
  ],
  { stdout: "pipe", stderr: "ignore", timeout: 60_000 },
)
fs.rmSync(probe, { recursive: true, force: true })
const ready = serve.stdout
  .toString()
  .split("\n")
  .map((line) => {
    try {
      return JSON.parse(line) as { event?: string; api?: unknown }
    } catch {
      return undefined
    }
  })
  .find((line) => line?.event === "ready")
if (!ready) throw new Error(`cavs-mesh serve printed no ready line (exit ${serve.exitCode})`)
const api = typeof ready.api === "number" ? ready.api : 0

const next = { ...current, version, commit, api, targets: pinned }
fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n")
console.log(
  `Pinned cavs-mesh ${version} (${commit.slice(0, 12)}), API level ${api}, for ${Object.keys(pinned).join(", ")}`,
)
