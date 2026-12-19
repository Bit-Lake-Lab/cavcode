#!/usr/bin/env bun
// Writes the NOTICE shipped in the release archives: the repository's NOTICE, then the license of every third-party
// package the cavcode program can include (the production dependency closure of packages/cli and of cavcode, workspace
// packages followed through). Listing a package the bundler dropped is harmless; missing one is not.
//   bun cavcode/script/notices.ts <output file>
import fs from "fs"
import { createRequire } from "module"
import path from "path"

const root = path.resolve(import.meta.dirname, "..", "..")
const output = process.argv[2]
if (!output) throw new Error("usage: bun cavcode/script/notices.ts <output file>")

interface Found {
  name: string
  version: string
  license: string
  text: string
}
const found = new Map<string, Found>()
const visited = new Set<string>()
const licenseNames = /^(licen[sc]e|copying|notice)(\.(md|txt|markdown))?$/i

function packageJson(directory: string) {
  return JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"))
}

function resolve(name: string, from: string) {
  try {
    return path.dirname(createRequire(path.join(from, "package.json")).resolve(`${name}/package.json`))
  } catch {
    // Packages whose exports hide package.json: walk node_modules upward.
    for (let directory = from; ; directory = path.dirname(directory)) {
      const candidate = path.join(directory, "node_modules", name)
      if (fs.existsSync(path.join(candidate, "package.json"))) return candidate
      if (directory === path.dirname(directory)) return undefined
    }
  }
}

function visit(directory: string) {
  const real = fs.realpathSync(directory)
  if (visited.has(real)) return
  visited.add(real)
  const pkg = packageJson(real)
  const workspace = !real.split(path.sep).includes("node_modules")
  if (!workspace) {
    const key = `${pkg.name}@${pkg.version}`
    if (!found.has(key)) {
      const files = fs
        .readdirSync(real)
        .filter((file) => licenseNames.test(file))
        .sort()
      const text = files.map((file) => fs.readFileSync(path.join(real, file), "utf8").trim()).join("\n\n")
      const license =
        typeof pkg.license === "string" ? pkg.license : (pkg.license?.type ?? pkg.licenses?.[0]?.type ?? "see text")
      found.set(key, { name: pkg.name, version: pkg.version, license, text })
    }
  }
  const dependencies = { ...pkg.dependencies, ...pkg.optionalDependencies }
  for (const name of Object.keys(dependencies)) {
    const target = resolve(name, real)
    if (target) visit(target)
  }
}

visit(path.join(root, "packages", "cli"))
visit(path.join(root, "cavcode"))

const sections = [...found.values()]
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  .map(
    (item) =>
      `${item.name} ${item.version} (${item.license})\n${"-".repeat(item.name.length + item.version.length + 1)}\n\n${item.text || `License: ${item.license} (the package ships no license file).`}`,
  )
const notice = fs.readFileSync(path.join(root, "NOTICE"), "utf8").trimEnd()
fs.writeFileSync(
  output,
  `${notice}\n\n\nThird-party notices\n===================\n\nThe cavcode program bundles these open source packages, under the licenses below.\n\n${sections.join("\n\n\n")}\n`,
)
console.log(`notices: ${found.size} third-party packages written to ${output}`)
