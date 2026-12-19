#!/usr/bin/env bun
// Serves a built release (dist/cavcode/assets) the way the account API will once it is published, so the installers
// can be tested from a local copy before `cavchatctl cavcode publish`:
//   bun cavcode/script/serve-assets.ts <assets dir> [--port 18787] [--host 0.0.0.0]
//   CAVCODE_API_URL=http://<this machine>:18787 bash install.sh
import fs from "fs"
import path from "path"

const args = process.argv.slice(2)
const dir = path.resolve(args.find((arg) => !arg.startsWith("--")) ?? "dist/cavcode/assets")
const option = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1]! : fallback
}
const files = fs.readdirSync(dir)
const archives = files.filter((file) => /^cavcode-.+-(darwin|linux|windows)-(arm64|x64)\.(tar\.gz|zip)$/.test(file))
const version = archives[0]?.match(/^cavcode-(.+)-(darwin|linux|windows)-/)?.[1]
if (!version) throw new Error(`No release archives in ${dir}`)
const sums = new Map(
  fs
    .readFileSync(path.join(dir, "SHA256SUMS"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(/\s+\*?/).reverse() as [string, string]),
)
const prefix = "/v1/products/cavcode/"
const release = (base: string) => ({
  version,
  released_at: new Date().toISOString(),
  assets: archives.map((file) => {
    const [, os, arch] = file.match(/-(darwin|linux|windows)-(arm64|x64)\./)!
    return {
      os,
      arch,
      file_name: file,
      size: fs.statSync(path.join(dir, file)).size,
      sha256: sums.get(file),
      url: `${base}${prefix}releases/${version}/${file}`,
    }
  }),
  checksums_url: `${base}${prefix}releases/${version}/SHA256SUMS`,
})
const server = Bun.serve({
  hostname: option("host", "127.0.0.1"),
  port: Number(option("port", "18787")),
  fetch(request) {
    const url = new URL(request.url)
    const base = `${url.protocol}//${url.host}`
    console.log(`${request.method} ${url.pathname}`)
    if (url.pathname === `${prefix}releases/latest` || url.pathname === `${prefix}releases/${version}`)
      return Response.json(release(base))
    if (url.pathname === `${prefix}install.sh` || url.pathname === `${prefix}install.ps1`)
      return new Response(Bun.file(path.join(dir, path.basename(url.pathname))))
    const name = url.pathname.startsWith(`${prefix}releases/${version}/`) ? path.basename(url.pathname) : undefined
    if (name && files.includes(name)) return new Response(Bun.file(path.join(dir, name)))
    return Response.json({ error: { code: "not_found", message: "not found" } }, { status: 404 })
  },
})
console.log(`Serving CavCode ${version} from ${dir} at http://${server.hostname}:${server.port}`)
