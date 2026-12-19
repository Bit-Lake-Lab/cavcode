#!/usr/bin/env bun
// Builds the binary for this machine with the release settings and checks it: --version, the brand.lock and hosts.lock
// ratchets, a smoke run against the fake runtime (models list) and the safety check (check-safety.ts). Used by
// sync-upstream.sh.
//   bun cavcode/script/check-build.ts [--accept-locks]
import { $ } from "bun"
import fs from "fs"
import os from "os"
import path from "path"
import { checkSafety } from "./check-safety"
import { brand, hosts, observedBrand, ratchet, root } from "./locks"
import { host } from "./targets"

const target = host()
if (!target) throw new Error("This machine is not a release target")
const pkg = JSON.parse(fs.readFileSync(path.join(root, "cavcode", "package.json"), "utf8"))
const outdir = path.join(root, "dist", "cavcode", "check")
fs.rmSync(observedBrand, { force: true })
const build = Bun.spawnSync(
  ["nice", process.execPath, "script/build.ts", "--single", "--skip-web-ui", "--skip-install", `--outdir=${outdir}`],
  {
    cwd: path.join(root, "packages", "cli"),
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env, OPENCODE_VERSION: pkg.version, OPENCODE_CHANNEL: "latest" },
  },
)
if (build.exitCode !== 0) throw new Error("The build failed")
const binary = path.join(outdir, target.output.replace("-baseline", ""), "bin", `cavcode${target.exe}`)
const printed = (await $`${binary} --version`.text()).trim()
const expected = `cavcode v${pkg.version} (opencode ${pkg.upstream.tag.replace(/^v/, "")})`
if (printed !== expected) throw new Error(`--version printed "${printed}", expected "${expected}"`)
const accept = process.argv.includes("--accept-locks")
const locks = [ratchet("brand.lock", brand(), accept), ratchet("hosts.lock", await hosts(binary), accept)]

// Smoke: an empty home, the fake runtime, the models list.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-smoke-"))
const fake = path.join(home, "fake-mesh")
fs.writeFileSync(
  fake,
  `#!/bin/sh\nexec "${process.execPath}" "${path.join(root, "cavcode", "test", "fake", "mesh.ts")}" "$@"\n`,
  { mode: 0o755 },
)
const env = {
  ...process.env,
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, ".config"),
  XDG_DATA_HOME: path.join(home, ".local", "share"),
  XDG_STATE_HOME: path.join(home, ".local", "state"),
  XDG_CACHE_HOME: path.join(home, ".cache"),
  CAVCODE_MESH_BIN: fake,
}
const list = Bun.spawnSync([binary, "models", "--all"], { env, stdout: "pipe", stderr: "pipe" })
const output = list.stdout.toString() + list.stderr.toString()
Bun.spawnSync([binary, "uninstall", "--force"], { env, stdout: "ignore", stderr: "ignore" })
fs.rmSync(home, { recursive: true, force: true })
if (list.exitCode !== 0 || !output.includes("tiny-test")) throw new Error(`Smoke run failed:\n${output}`)
checkSafety(binary)
console.log(
  `check-build: ${printed}; models list works against the fake runtime; nothing outside the project was written ` +
    "and Claude Code's files were not read",
)
if (locks.includes(false)) process.exit(1)
