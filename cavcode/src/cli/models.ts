// `cavcode models`: list, pull, rm, use (FORK.md §6).
import { MeshClient } from "../mesh/client"
import type { CatalogModel, PullProgress } from "../mesh/types"
import { Settings } from "../settings"
import { line, style, table } from "./output"

function describe(entry: CatalogModel, installed: Set<string>, ram: number) {
  if (installed.has(entry.id))
    return entry.update_available ? style.yellow("update available") : style.green("installed")
  if (entry.min_ram_gb && entry.min_ram_gb > ram + 0.5) return style.dim(`needs ${entry.min_ram_gb} GB of memory`)
  return entry.recommended ? `recommended (${entry.recommended})` : ""
}

export async function list(input: { readonly json: boolean; readonly all: boolean }) {
  const catalog = await MeshClient.catalog()
  const sync = await MeshClient.sync()
  const installed = new Set(sync.models.map((model) => model.id))
  const ram = MeshClient.ramGb()
  const entries = input.all
    ? catalog
    : catalog.filter((entry) => installed.has(entry.id) || MeshClient.offered([entry]).length)
  const settings = Settings.read()
  if (input.json) {
    line(
      JSON.stringify(
        entries.map((entry) => ({
          ...entry,
          installed: installed.has(entry.id),
          default: settings.model === entry.id,
        })),
        null,
        2,
      ),
    )
    return
  }
  if (!entries.length) {
    line("No models are available for this computer yet.")
    return
  }
  table([
    ["", "ID", "NAME", "SIZE", "CONTEXT", "STATUS"].map(style.bold),
    ...entries.map((entry) => [
      settings.model === entry.id ? style.green("*") : " ",
      entry.id,
      entry.name ?? entry.id,
      MeshClient.formatBytes(entry.size_bytes),
      entry.context_length ? `${Math.round(entry.context_length / 1024)}k` : "",
      describe(entry, installed, ram),
    ]),
  ])
  if (!installed.size) {
    const pick = MeshClient.recommended(catalog)
    if (pick) line(`\nDownload one with: cavcode models pull ${pick.id}`)
  } else if (!settings.model) line("\nChoose the default with: cavcode models use <id>")
}

function bar(progress: PullProgress) {
  const total = progress.bytes_total ?? 0
  const done = progress.bytes_done ?? 0
  if (!total) return progress.phase
  const width = 30
  const ratio = Math.min(1, done / total)
  const filled = Math.round(ratio * width)
  return `${progress.phase.padEnd(11)} [${"#".repeat(filled)}${" ".repeat(width - filled)}] ${(ratio * 100).toFixed(0).padStart(3)}%  ${MeshClient.formatBytes(done)} / ${MeshClient.formatBytes(total)}`
}

export async function pull(input: { readonly id: string }) {
  const catalog = await MeshClient.catalog()
  const entry = catalog.find((item) => item.id === input.id)
  if (!entry) throw new Error(`Unknown model ${input.id}. See the list with: cavcode models`)
  line(
    `Downloading ${entry.name ?? entry.id}${entry.size_bytes ? ` (${MeshClient.formatBytes(entry.size_bytes)})` : ""}`,
  )
  const tty = process.stderr.isTTY
  let last = ""
  await MeshClient.pull(entry.id, {
    onProgress: (progress) => {
      const text = bar(progress)
      if (tty) process.stderr.write(`\r\x1b[2K${text}`)
      else if (progress.phase !== last) process.stderr.write(`${progress.phase}\n`)
      last = progress.phase
    },
  })
  if (tty) process.stderr.write("\r\x1b[2K")
  const settings = Settings.read()
  if (!settings.model) Settings.update((current) => ({ ...current, model: entry.id }))
  line(`${style.green("Ready:")} ${entry.id}${settings.model ? "" : " (now the default model)"}`)
}

export async function remove(input: { readonly id: string }) {
  await MeshClient.remove(input.id)
  await MeshClient.sync()
  if (Settings.read().model === input.id) Settings.update(({ model: _model, ...rest }) => rest)
  line(`Removed ${input.id}`)
}

export async function use(input: { readonly id: string }) {
  const cached = MeshClient.cached()
  const installed = cached.models.some((model) => model.id === input.id)
    ? true
    : (await MeshClient.sync()).models.some((model) => model.id === input.id)
  if (!installed) throw new Error(`${input.id} is not installed. Download it with: cavcode models pull ${input.id}`)
  Settings.update((current) => ({ ...current, model: input.id }))
  line(`Default model: ${input.id}`)
}
