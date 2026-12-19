// `cavcode uninstall`: stops the background service and the model runtime, removes the binaries and the PATH entry.
// Sessions, settings, the account and the models stay unless --purge is given.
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
  line(`  Background service and model runtime: stopped`)
  line(`  Cache: ${Global.Path.cache}`)
  if (managed) line(`  Programs: ${bin}`)
  if (input.purge) {
    line(`  Sessions, account and models: ${Global.Path.data}`)
    line(`  Settings: ${Paths.config}`)
    line(`  State: ${Global.Path.state}`)
  } else line(style.dim("  Sessions, settings, the account and the models stay (use --purge to delete them)."))
  if (!input.force) {
    if (!process.stdin.isTTY) throw new Error("Use --force to uninstall without an interactive terminal.")
    const accepted = await confirm({ message: "Uninstall CavCode?", initialValue: false })
    if (isCancel(accepted) || !accepted) return line("Cancelled")
  }
  await stopService()
  await Mesh.stop().catch(() => undefined)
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
  if (managed) {
    if (process.platform === "win32") {
      line(`To finish, close this window and delete ${bin}`)
      line(`and remove it from your user PATH (Settings > Environment variables).`)
    } else remove(bin)
  } else line(`CavCode was not installed by its installer; remove ${process.execPath} yourself.`)
  line(style.green("CavCode is uninstalled."))
}
