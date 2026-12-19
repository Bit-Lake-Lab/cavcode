// `cavcode uninstall`: stops the background service and, when idle, the model runtime; removes the binaries, the
// installer's link and the PATH entry. Sessions, settings and the account stay unless --purge is given. The models are shared with CavChat
// (cavchat-cloud docs/MODELS.md §1) and always stay.
import { confirm, isCancel } from "@clack/prompts"
import { Global } from "@opencode/util/global"
import fs from "fs"
import os from "os"
import path from "path"
import { Mesh } from "../mesh/ensure"
import { Paths } from "../paths"
import { line, style } from "./output"

const marker = ".cavcode/bin"

export function shellFiles(home = os.homedir()) {
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, ".config")
  const zsh = process.env.ZDOTDIR || home
  return [
    path.join(home, ".config/fish/config.fish"),
    path.join(xdg, "fish/config.fish"),
    path.join(zsh, ".zshrc"),
    path.join(zsh, ".zshenv"),
    path.join(home, ".bashrc"),
    path.join(home, ".bash_profile"),
    path.join(home, ".profile"),
  ]
}

// Where install.sh may have linked `cavcode`: its candidates and every directory on PATH.
export function linkDirs(home = os.homedir(), envPath = process.env.PATH ?? "") {
  const dirs = [path.join(home, ".local", "bin"), path.join(home, "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
  return [...new Set([...dirs, ...envPath.split(path.delimiter)].filter(Boolean))]
}

// Removes the links named `cavcode` that point to `binary`, and nothing else: a `cavcode` that is not ours stays.
export function removeLinks(binary: string, dirs: string[]) {
  const same = (a: string, b: string) => {
    if (a === b) return true
    try {
      return fs.realpathSync(a) === fs.realpathSync(b)
    } catch {
      return false
    }
  }
  const removed: string[] = []
  for (const dir of dirs) {
    const link = path.join(dir, "cavcode")
    try {
      if (!fs.lstatSync(link).isSymbolicLink()) continue
      if (!same(path.resolve(dir, fs.readlinkSync(link)), binary)) continue
      fs.unlinkSync(link)
      removed.push(link)
    } catch {}
  }
  return removed
}

export function cleanShell(content: string) {
  const lines = content.split("\n")
  const entry = (text: string) => /^(?:export PATH=|fish_add_path\s)/.test(text.trim()) && text.includes(marker)
  return lines
    .filter((text, index) => !entry(text) && !(text.trim() === "# cavcode" && entry(lines[index + 1] ?? "")))
    .join("\n")
}

async function stopService() {
  for (const name of fs.existsSync(Global.Path.state) ? fs.readdirSync(Global.Path.state) : []) {
    if (!/^service(?:-.*)?\.json$/.test(name)) continue
    try {
      const registration = JSON.parse(fs.readFileSync(path.join(Global.Path.state, name), "utf8")) as { pid?: number }
      if (registration.pid) process.kill(registration.pid)
    } catch {}
  }
}

export async function uninstall(input: { readonly purge: boolean; readonly force: boolean }) {
  const bin = path.dirname(process.execPath)
  const managed = path.basename(path.dirname(bin)) === ".cavcode" && path.basename(bin) === "bin"
  line(style.bold("Uninstall CavCode"))
  line(`  Background service: stopped (the model runtime too, unless CavChat is using it)`)
  line(`  Cache: ${Global.Path.cache}`)
  if (managed) line(`  Programs: ${bin}`)
  if (input.purge) {
    line(`  Sessions and account: ${Global.Path.data}`)
    line(`  Settings: ${Paths.config}`)
    line(`  State: ${Global.Path.state}`)
  } else line(style.dim("  Sessions, settings and the account stay (use --purge to delete them)."))
  line(
    style.dim(
      `  The models stay, CavChat shares them (${Paths.runtime}): to delete one, run cavcode models rm <id> first.`,
    ),
  )
  if (!input.force) {
    if (!process.stdin.isTTY) throw new Error("Use --force to uninstall without an interactive terminal.")
    const accepted = await confirm({ message: "Uninstall CavCode?", initialValue: false })
    if (isCancel(accepted) || !accepted) return line("Cancelled")
  }
  await stopService()
  await Mesh.stopIfIdle().catch(() => undefined)
  await Bun.sleep(500)
  const remove = (target: string) =>
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  remove(Global.Path.cache)
  if (input.purge) {
    remove(Global.Path.data)
    remove(Paths.config)
    remove(Global.Path.state)
  }
  for (const file of shellFiles()) {
    try {
      const content = fs.readFileSync(file, "utf8")
      const next = cleanShell(content)
      if (next !== content) fs.writeFileSync(file, next)
    } catch {}
  }
  if (managed && process.platform !== "win32")
    for (const link of removeLinks(process.execPath, linkDirs())) line(`Removed the link ${link}`)
  if (managed) {
    if (process.platform === "win32") {
      line(`To finish, close this window and delete ${bin}`)
      line(`and remove it from your user PATH (Settings > Environment variables).`)
    } else remove(bin)
  } else line(`CavCode was not installed by its installer; remove ${process.execPath} yourself.`)
  line(style.green("CavCode is uninstalled."))
}
