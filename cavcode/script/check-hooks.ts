#!/usr/bin/env bun
// Only the upstream files in cavcode/build/hooks.manifest may differ from the upstream tag (deleted, pruned files
// aside), and each keeps its number of hook lines. `bun cavcode/script/check-hooks.ts [<upstream tag>]`
import { $ } from "bun"
import fs from "fs"
import path from "path"
import { root } from "./locks"

const pkg = JSON.parse(fs.readFileSync(path.join(root, "cavcode", "package.json"), "utf8"))
const tag = process.argv[2] ?? pkg.upstream.tag
const manifest = new Map(
  fs
    .readFileSync(path.join(root, "cavcode", "build", "hooks.manifest"), "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"))
    .map((line) => line.split("\t") as [string, string]),
)
const changed = (await $`git -C ${root} diff --name-only --diff-filter=AMR ${tag} -- . :!cavcode :!dist`.text())
  .split("\n")
  .filter(Boolean)
const problems: string[] = []
for (const file of changed) if (!manifest.has(file)) problems.push(`${file} differs from ${tag} but is not a hook file`)
for (const [file, expected] of manifest) {
  if (expected === "-") continue
  const full = path.join(root, file)
  if (!fs.existsSync(full)) {
    problems.push(`${file} is gone (upstream moved or deleted it): find where its hook belongs now`)
    continue
  }
  const count = fs
    .readFileSync(full, "utf8")
    .split("\n")
    .filter((line) => line.includes("cavcode")).length
  if (String(count) !== expected) problems.push(`${file} has ${count} hook lines, expected ${expected}`)
}
if (problems.length) {
  console.error(problems.map((line) => `check-hooks: ${line}`).join("\n"))
  process.exit(1)
}
console.log(`check-hooks: ${manifest.size} hook files, nothing else differs from ${tag}`)
