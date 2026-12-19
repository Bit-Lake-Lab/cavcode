// The install script and the updater against a fake release server.
import { home } from "./lib/home"
import { afterAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { startFakeReleases } from "./fake/releases"

const releases = startFakeReleases("0.2.0")
afterAll(() => releases.stop())
// The temporary home of lib/home: the install script writes the binaries and the shell startup file under it.
if (process.env.HOME !== home) throw new Error(`The test home is not in effect (HOME=${process.env.HOME})`)
const installDir = path.join(home, ".cavcode", "bin")
const script = path.resolve(import.meta.dirname, "..", "install", "install.sh")

// Async: the fake release server runs in this process, so a blocking spawn would never get an answer.
async function install(args: string[] = []) {
  const child = Bun.spawn(["bash", script, ...args], {
    env: { PATH: process.env.PATH!, HOME: home, ZDOTDIR: home, SHELL: "/bin/zsh", CAVCODE_API_URL: releases.url },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

test.skipIf(process.platform === "win32")(
  "install.sh installs the latest release and adds it to PATH once",
  async () => {
    const result = await install()
    expect(result.stderr).not.toContain("Error")
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("CavCode 0.2.0 is installed")
    for (const file of ["cavcode", "cavs-mesh", "LICENSE", "LICENSE.opencode", "NOTICE"])
      expect(fs.existsSync(path.join(installDir, file))).toBe(true)
    const rc = fs.readFileSync(path.join(home, ".zshrc"), "utf8")
    expect(rc).toContain(`export PATH="${installDir}:$PATH" # cavcode: .cavcode/bin`)
    expect((await install()).exitCode).toBe(0)
    expect(fs.readFileSync(path.join(home, ".zshrc"), "utf8").split(".cavcode/bin").length - 1).toBe(2)
  },
)

test.skipIf(process.platform === "win32")("install.sh refuses a version that does not exist", async () => {
  const missing = await install(["--version", "9.9.9", "--no-modify-path"])
  expect(missing.exitCode).toBe(1)
  expect(missing.stdout + missing.stderr).toContain("9.9.9")
})

test.skipIf(process.platform === "win32")("the updater finds the release and runs the installer for it", async () => {
  process.env.CAVCODE_API_URL = releases.url
  process.env.CAVCODE_INSTALL_DIR = installDir
  const { CavcodeUpdater } = await import("../src/updater")
  expect(CavcodeUpdater.managed(path.join(installDir, "cavcode"))).toBe(true)
  expect(CavcodeUpdater.managed("/usr/local/bin/cavcode")).toBe(false)
  const release = await CavcodeUpdater.latest()
  expect(release.version).toBe("0.2.0")
  fs.rmSync(installDir, { recursive: true, force: true })
  await CavcodeUpdater.install("0.2.0")
  expect(fs.existsSync(path.join(installDir, "cavcode"))).toBe(true)
  expect(releases.calls).toContain("/v1/products/cavcode/install.sh")
})
