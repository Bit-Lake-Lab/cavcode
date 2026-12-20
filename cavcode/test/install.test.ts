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

// The PATH the installer sees: only the system directories (curl, tar, shasum) and the given ones, never a real
// directory such as /opt/homebrew/bin where the installer could leave a link.
const systemPath = "/usr/bin:/bin"
function shellHome(name: string) {
  const directory = path.join(home, "shells", name)
  fs.mkdirSync(directory, { recursive: true })
  return directory
}
const target = path.join(installDir, "cavcode")

// Async: the fake release server runs in this process, so a blocking spawn would never get an answer.
async function install(args: string[] = [], options: { dirs?: string[]; zdotdir?: string; then?: string } = {}) {
  const command = options.then ? `bash "${script}" ${args.join(" ")} && ${options.then}` : undefined
  const child = Bun.spawn(command ? ["bash", "-c", command] : ["bash", script, ...args], {
    env: {
      PATH: [...(options.dirs ?? []), systemPath].join(":"),
      HOME: home,
      ZDOTDIR: options.zdotdir ?? home,
      SHELL: "/bin/zsh",
      CAVCODE_API_URL: releases.url,
    },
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
  "install.sh falls back to the shell startup file, once, when no PATH directory can take a link",
  async () => {
    const result = await install()
    expect(result.stderr).not.toContain("Error")
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain("CavCode 0.2.0 is installed")
    expect(result.stdout).toContain(`To use it in this terminal now, run: export PATH="${installDir}:$PATH"`)
    for (const file of ["cavcode", "cavs-mesh", "cavchat-p2p", "LICENSE", "LICENSE.opencode", "NOTICE"])
      expect(fs.existsSync(path.join(installDir, file))).toBe(true)
    const rc = fs.readFileSync(path.join(home, ".zshrc"), "utf8")
    expect(rc).toContain(`export PATH="${installDir}:$PATH" # cavcode: .cavcode/bin`)
    expect((await install()).exitCode).toBe(0)
    expect(fs.readFileSync(path.join(home, ".zshrc"), "utf8").split(".cavcode/bin").length - 1).toBe(2)
  },
)

test.skipIf(process.platform === "win32")(
  "install.sh links cavcode into the first writable PATH directory, so the same shell runs it at once",
  async () => {
    const local = path.join(home, ".local", "bin")
    const bin = path.join(home, "bin")
    fs.mkdirSync(local, { recursive: true })
    fs.mkdirSync(bin, { recursive: true })
    // Someone else's cavcode in the first candidate stays as it is; the link goes to the next one.
    fs.writeFileSync(path.join(local, "cavcode"), "#!/bin/sh\necho foreign\n", { mode: 0o755 })
    const zdotdir = shellHome("link")
    // The same shell runs it by name right after the installer.
    const result = await install([], { dirs: [bin, local], zdotdir, then: "cavcode --version" })
    expect(result.stderr).not.toContain("Error")
    expect(result.exitCode).toBe(0)
    expect(fs.readlinkSync(path.join(bin, "cavcode"))).toBe(target)
    expect(fs.readFileSync(path.join(local, "cavcode"), "utf8")).toContain("foreign")
    expect(result.stdout).toContain(`Linked ${path.join(bin, "cavcode")}`)
    expect(result.stdout).toContain("Run: cavcode")
    expect(result.stdout.trim().split("\n").at(-1)).toBe("cavcode v0.2.0 (opencode 2.6.4)")
    // No startup file is touched when the link does the job.
    expect(fs.existsSync(path.join(zdotdir, ".zshrc"))).toBe(false)

    // An upgrade (--no-modify-path) keeps the link and adds none.
    fs.rmSync(path.join(local, "cavcode"))
    const upgrade = await install(["--no-modify-path"], { dirs: [local, bin], zdotdir })
    expect(upgrade.exitCode).toBe(0)
    expect(fs.existsSync(path.join(local, "cavcode"))).toBe(false)
    expect(fs.readlinkSync(path.join(bin, "cavcode"))).toBe(target)
  },
)

test.skipIf(process.platform === "win32")(
  "install.sh leaves a link that is not its own and says how to use cavcode in this terminal",
  async () => {
    const local = path.join(home, ".local", "bin")
    fs.rmSync(local, { recursive: true, force: true })
    fs.mkdirSync(local, { recursive: true })
    fs.symlinkSync("/usr/bin/true", path.join(local, "cavcode"))
    const zdotdir = shellHome("foreign")
    const result = await install([], { dirs: [local], zdotdir })
    expect(result.exitCode).toBe(0)
    expect(fs.readlinkSync(path.join(local, "cavcode"))).toBe("/usr/bin/true")
    expect(result.stdout).toContain(`Note: another cavcode comes first on your PATH: ${path.join(local, "cavcode")}`)
    expect(fs.readFileSync(path.join(zdotdir, ".zshrc"), "utf8")).toContain("# cavcode: .cavcode/bin")
  },
)

test.skipIf(process.platform === "win32")("uninstall removes only the links to its own binary", async () => {
  const { linkDirs, removeLinks } = await import("../src/cli/uninstall")
  expect(linkDirs(home, "/a:/b").slice(0, 2)).toEqual([path.join(home, ".local", "bin"), path.join(home, "bin")])
  expect(linkDirs(home, "/a:/b")).toContain("/b")
  const dirs = ["ours", "other", "file"].map((name) => path.join(home, "links", name))
  for (const dir of dirs) fs.mkdirSync(dir, { recursive: true })
  fs.symlinkSync(target, path.join(dirs[0], "cavcode"))
  fs.symlinkSync("/usr/bin/true", path.join(dirs[1], "cavcode"))
  fs.writeFileSync(path.join(dirs[2], "cavcode"), "not ours")
  expect(removeLinks(target, dirs)).toEqual([path.join(dirs[0], "cavcode")])
  expect(fs.existsSync(path.join(dirs[0], "cavcode"))).toBe(false)
  expect(fs.readlinkSync(path.join(dirs[1], "cavcode"))).toBe("/usr/bin/true")
  expect(fs.readFileSync(path.join(dirs[2], "cavcode"), "utf8")).toBe("not ours")
})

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
