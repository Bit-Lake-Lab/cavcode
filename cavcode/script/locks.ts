// The build ratchets (FORK.md §1.5, §3.4): brand.lock lists every literal the bundle-time rewrites changed, hosts.lock
// every URL host found in the compiled binary. A difference stops a release or a sync until someone reviews it.
import { $ } from "bun"
import fs from "fs"
import path from "path"

export const root = path.resolve(import.meta.dirname, "..", "..")
export const observedBrand = path.join(root, "cavcode", ".cache", "brand.lock.observed")

export function ratchet(name: string, observed: string, accept: boolean) {
  const file = path.join(root, "cavcode", "build", name)
  const committed = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined
  if (committed === observed) return true
  if (!accept) {
    const before = new Set((committed ?? "").split("\n"))
    const after = new Set(observed.split("\n"))
    const added = [...after].filter((line) => line && !before.has(line))
    const removed = [...before].filter((line) => line && !after.has(line))
    console.error(`\n${name} changed:`)
    for (const line of added) console.error(`+ ${line}`)
    for (const line of removed) console.error(`- ${line}`)
    console.error(`Review these lines, then run again with --accept-locks to record them.`)
    return false
  }
  fs.writeFileSync(file, observed)
  console.log(`updated cavcode/build/${name}`)
  return true
}

export async function hosts(binary: string) {
  const strings = await $`strings -n 8 ${binary}`.text()
  const found = new Set(
    [...strings.matchAll(/https?:\/\/([a-zA-Z0-9.-]+\.[a-z]{2,})/g)].map((match) => match[1]!.toLowerCase()),
  )
  return [...found].sort().join("\n") + "\n"
}

export function brand() {
  if (!fs.existsSync(observedBrand)) throw new Error("No brand record: the build did not run the cavcode build hooks")
  return fs.readFileSync(observedBrand, "utf8")
}
