// A stand-in for the release endpoints of the account API: one release with a tar.gz per target, its SHA256SUMS and
// the installers from cavcode/install.
import { createHash } from "crypto"
import fs from "fs"
import os from "os"
import path from "path"

export function startFakeReleases(version: string) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "cavcode-releases-"))
  const stage = path.join(work, "stage")
  fs.mkdirSync(stage)
  // The "binaries" are scripts, enough for the installer's checks.
  fs.writeFileSync(path.join(stage, "cavcode"), `#!/bin/sh\necho "cavcode v${version} (opencode 2.6.4)"\n`, {
    mode: 0o755,
  })
  fs.writeFileSync(path.join(stage, "cavs-mesh"), `#!/bin/sh\necho "cavs-mesh 0.6.0"\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(stage, "cavchat-p2p"), `#!/bin/sh\necho "cavchat-p2p 0.1.0"\n`, { mode: 0o755 })
  for (const doc of ["LICENSE", "LICENSE.opencode", "NOTICE"]) fs.writeFileSync(path.join(stage, doc), doc)
  const files: Record<string, string> = {}
  for (const [os_, arch] of [
    ["darwin", "arm64"],
    ["darwin", "x64"],
    ["linux", "x64"],
    ["linux", "arm64"],
  ]) {
    const name = `cavcode-${version}-${os_}-${arch}.tar.gz`
    const file = path.join(work, name)
    const members = ["cavcode", "cavs-mesh", "cavchat-p2p", "LICENSE", "LICENSE.opencode", "NOTICE"]
    Bun.spawnSync(["tar", "-czf", file, "-C", stage, ...members], { env: { ...process.env, COPYFILE_DISABLE: "1" } })
    files[name] = file
  }
  const sums = Object.entries(files)
    .map(([name, file]) => `${createHash("sha256").update(fs.readFileSync(file)).digest("hex")}  ${name}`)
    .join("\n")
  const installers = path.resolve(import.meta.dirname, "..", "..", "install")
  const calls: string[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      calls.push(url.pathname)
      const prefix = "/v1/products/cavcode/"
      if (url.pathname === `${prefix}releases/latest`)
        return Response.json({
          version,
          assets: Object.keys(files).map((name) => ({ file_name: name, url: `${prefix}releases/${version}/${name}` })),
        })
      if (url.pathname === `${prefix}install.sh`)
        return new Response(fs.readFileSync(path.join(installers, "install.sh")))
      if (url.pathname === `${prefix}install.ps1`)
        return new Response(fs.readFileSync(path.join(installers, "install.ps1")))
      if (url.pathname === `${prefix}releases/${version}/SHA256SUMS`) return new Response(sums + "\n")
      const name = url.pathname.slice(`${prefix}releases/${version}/`.length)
      if (files[name]) return new Response(Bun.file(files[name]))
      return Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    calls,
    stop() {
      server.stop(true)
      fs.rmSync(work, { recursive: true, force: true })
    },
  }
}
