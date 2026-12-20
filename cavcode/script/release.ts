#!/usr/bin/env bun
// Builds a CavCode release on this Mac (FORK.md §9.2):
//
//   bun cavcode/script/release.ts <version> [--targets=darwin-arm64,linux-x64] [--accept-locks] [--skip-checks]
//                                           [--reuse-builds]   (keep dist/cavcode/build/<target> from an earlier run)
//
// 1. Preconditions: cavcode/package.json says <version>; the pinned Mesh runtime and p2p engine exist and match
//    mesh.json and p2p.json. After signing (3.), every engine to ship must still match p2p.json.
// 2. Builds each target with upstream's build script (our build hooks apply), each in its own output directory.
// 3. Signs the macOS binaries ad hoc (no Developer ID yet; Windows ships unsigned).
// 4. Checks the host binary: --version, then the brand.lock and hosts.lock ratchets.
// 5. Packages dist/cavcode/assets: one archive per target with cavcode, cavs-mesh, cavchat-p2p, LICENSE,
//    LICENSE.opencode, NOTICE;
//    SHA256SUMS; install.sh and install.ps1. Publish with `cavchatctl cavcode publish <version> dist/cavcode/assets`.
import { $ } from "bun"
import { createHash } from "crypto"
import fs from "fs"
import path from "path"
import { brand, hosts, observedBrand, ratchet } from "./locks"
import { host, meshDist, p2pDist, targets } from "./targets"
import { engineVersion, matchesPin, releasableEngine } from "../src/remote/p2p/binary"
import { signEngine } from "./lib/sign"

const root = path.resolve(import.meta.dirname, "..", "..")
const args = process.argv.slice(2)
const version = args.find((arg) => !arg.startsWith("--"))
const flag = (name: string) => args.includes(`--${name}`)
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
if (!version) {
  console.error(
    "usage: bun cavcode/script/release.ts <version> [--targets=a,b] [--accept-locks] [--skip-checks] [--reuse-builds]",
  )
  process.exit(2)
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, "cavcode", "package.json"), "utf8"))
if (pkg.version !== version) throw new Error(`cavcode/package.json is ${pkg.version}, not ${version}`)
const selected = option("targets")?.split(",") ?? targets.map((target) => target.name)
const chosen = targets.filter((target) => selected.includes(target.name))
if (!chosen.length) throw new Error(`No known target in ${selected.join(", ")}`)

// 1. The pinned binaries that ship next to cavcode: the Mesh runtime and the p2p engine
const sha256 = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex")
/** The pinned version of `name` and its file for each chosen target, checked against the hash in `pinFile`. */
function pinned(name: string, pinFile: string, dist: string, bump: string) {
  const pins = JSON.parse(fs.readFileSync(path.join(root, "cavcode", pinFile), "utf8"))
  const files = new Map<string, string>()
  for (const target of chosen) {
    const pin = pins.targets?.[target.name]
    if (!pin) throw new Error(`${pinFile} pins no ${name} for ${target.name}; run cavcode/script/${bump} <commit>`)
    const file = path.join(dist, pins.commit, pin.file)
    if (!fs.existsSync(file)) throw new Error(`Missing ${file}`)
    if (sha256(file) !== pin.sha256) throw new Error(`${file} does not match the hash pinned in ${pinFile}`)
    files.set(target.name, file)
  }
  return { name, version: pins.version as string, files }
}
const mesh = pinned("cavs-mesh", "mesh.json", meshDist, "bump-mesh.ts")
const p2p = pinned("cavchat-p2p", "p2p.json", p2pDist, "bump-p2p.ts")
// The engine must be one the apps can talk to (local sessions changed in 0.2.0), and the binary what the pin says.
const refusal = releasableEngine(p2p.version)
if (refusal) throw new Error(refusal)
const here = host()
if (here && p2p.files.has(here.name)) {
  const printed = engineVersion(p2p.files.get(here.name)!)
  if (printed !== p2p.version) throw new Error(`cavchat-p2p --version says ${printed}, p2p.json says ${p2p.version}`)
}
// cavcode and cavs-mesh keep Bun's JIT entitlements; the engine runs with the hardened runtime and none at all, signed
// so that its bytes, and so the hash p2p.json pins, do not change (script/lib/sign.ts).
const companions = [
  { ...mesh, signing: "jit" as const },
  { ...p2p, signing: "engine" as const },
]

const out = path.join(root, "dist", "cavcode")
const builds = path.join(out, "build")
const assets = path.join(out, "assets")
fs.rmSync(assets, { recursive: true, force: true })
fs.mkdirSync(assets, { recursive: true })
const reuse = flag("reuse-builds")
if (!reuse) fs.rmSync(observedBrand, { force: true })

// 2. Build
let installed = false
for (const target of chosen) {
  const outdir = path.join(builds, target.name)
  if (reuse && fs.existsSync(path.join(outdir, target.output, "bin", `cavcode${target.exe}`))) {
    console.log(`\n== reusing the build of ${target.name}`)
    continue
  }
  console.log(`\n== building ${target.name}`)
  const flags = ["--skip-web-ui", `--outdir=${outdir}`, ...(installed ? ["--skip-install"] : [])]
  const result = Bun.spawnSync(["nice", process.execPath, "script/build.ts", ...flags], {
    cwd: path.join(root, "packages", "cli"),
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      OPENCODE_VERSION: version,
      OPENCODE_CHANNEL: "latest",
      OPENCODE_TARGET: target.build,
      BUN_COMPILE_RELEASE: process.env.BUN_COMPILE_RELEASE ?? `bun-v${Bun.version}`,
    },
  })
  if (result.exitCode !== 0) throw new Error(`The build of ${target.name} failed`)
  installed = true
}

// 3. Sign (ad hoc) and lay out each target
const stage = path.join(out, "stage")
fs.rmSync(stage, { recursive: true, force: true })
const entitlements = path.join(root, "cavcode", "build", "entitlements.plist")
for (const target of chosen) {
  const directory = path.join(stage, target.name)
  fs.mkdirSync(directory, { recursive: true })
  const binary = path.join(directory, `cavcode${target.exe}`)
  fs.copyFileSync(path.join(builds, target.name, target.output, "bin", `cavcode${target.exe}`), binary)
  const executables: { file: string; signing: "jit" | "engine" }[] = [{ file: binary, signing: "jit" }]
  for (const companion of companions) {
    const file = path.join(directory, `${companion.name}${target.exe}`)
    fs.copyFileSync(companion.files.get(target.name)!, file)
    executables.push({ file, signing: companion.signing })
  }
  for (const { file } of executables) fs.chmodSync(file, 0o755)
  if (target.os === "darwin")
    for (const { file, signing } of executables)
      if (signing === "engine") await signEngine(file)
      else await $`codesign --force --sign - --options runtime --entitlements ${entitlements} ${file}`.quiet()
  // A built cavcode runs only the engine whose size and hash p2p.json pins (matchesPin): check what ships.
  const engine = path.join(directory, `cavchat-p2p${target.exe}`)
  if (!matchesPin(engine, target.name))
    throw new Error(
      `${target.name}: the cavchat-p2p to ship no longer matches p2p.json; the released CavCode would refuse to run it`,
    )
  fs.copyFileSync(path.join(root, "cavcode", "LICENSE"), path.join(directory, "LICENSE"))
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(directory, "LICENSE.opencode"))
}
const notice = path.join(out, "NOTICE")
const notices = Bun.spawnSync([process.execPath, path.join(root, "cavcode", "script", "notices.ts"), notice], {
  stdout: "inherit",
  stderr: "inherit",
})
if (notices.exitCode !== 0) throw new Error("Could not write the third-party notices")
for (const target of chosen) fs.copyFileSync(notice, path.join(stage, target.name, "NOTICE"))

// 4. Checks on the host binary
const mine = host()
const accept = flag("accept-locks")
if (!flag("skip-checks") && mine && chosen.includes(mine)) {
  const binary = path.join(stage, mine.name, `cavcode${mine.exe}`)
  const printed = (await $`${binary} --version`.text()).trim()
  const expected = `cavcode v${version} (opencode ${pkg.upstream.tag.replace(/^v/, "")})`
  if (printed !== expected) throw new Error(`--version printed "${printed}", expected "${expected}"`)
  const locks = [ratchet("brand.lock", brand(), accept), ratchet("hosts.lock", await hosts(binary), accept)]
  if (locks.includes(false)) throw new Error("A build ratchet changed; see above")
}

// 5. Package
for (const target of chosen) {
  const directory = path.join(stage, target.name)
  const files = fs.readdirSync(directory).sort()
  const base = `cavcode-${version}-${target.os}-${target.arch}`
  if (target.os === "windows") await $`cd ${directory} && zip -q -X -9 ${path.join(assets, `${base}.zip`)} ${files}`
  else await $`cd ${directory} && COPYFILE_DISABLE=1 tar -czf ${path.join(assets, `${base}.tar.gz`)} ${files}`
}
for (const script of ["install.sh", "install.ps1"])
  fs.copyFileSync(path.join(root, "cavcode", "install", script), path.join(assets, script))
const sums = fs
  .readdirSync(assets)
  .filter((file) => file.endsWith(".tar.gz") || file.endsWith(".zip"))
  .sort()
  .map((file) => `${sha256(path.join(assets, file))}  ${file}`)
fs.writeFileSync(path.join(assets, "SHA256SUMS"), sums.join("\n") + "\n")
console.log(`\nRelease ${version} is in ${assets}:\n${fs.readdirSync(assets).join("\n")}`)
console.log(
  `\nPublish: cavchatctl cavcode publish ${version} ${assets} --opencode-version ${pkg.upstream.tag.replace(/^v/, "")} --mesh-version ${mesh.version}`,
)
