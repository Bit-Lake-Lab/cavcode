// `cavcode models`: list, pull, rm, use (FORK.md §6). The models are shared with CavChat (cavchat-cloud
// docs/MODELS.md): a download started there shows as downloading here, `rm` removes a model from both, and the models
// CavChat installed for chat are listed too ("Also installed (from CavChat)"): usable when they call tools.
import { confirm, isCancel } from "@clack/prompts"
import { MeshClient } from "../mesh/client"
import type { CatalogModel, PullProgress, Status } from "../mesh/types"
import { Settings } from "../settings"
import { line, style, table } from "./output"

type Pulls = NonNullable<Status["pulls"]>

function describe(entry: CatalogModel, installed: Set<string>, ram: number, pulls: Pulls) {
  if (installed.has(entry.id))
    return entry.update_available ? style.yellow("update available") : style.green("installed")
  const pull = pulls.find((item) => item.model === entry.id)
  if (pull) {
    const share = pull.bytes_total ? ` ${Math.floor(((pull.bytes_done ?? 0) / pull.bytes_total) * 100)}%` : ""
    return style.cyan(`downloading${share}`)
  }
  if (entry.min_ram_gb && entry.min_ram_gb > ram + 0.5) return style.dim(`needs ${entry.min_ram_gb} GB of memory`)
  const tier = MeshClient.tier(entry)
  return tier ? `recommended (${tier})` : ""
}

export async function list(input: { readonly json: boolean; readonly all: boolean }) {
  const catalog = await MeshClient.catalog()
  const sync = await MeshClient.sync()
  const pulls = (await MeshClient.status().catch(() => undefined))?.pulls ?? []
  const installed = new Set(sync.models.filter((model) => !model.chat).map((model) => model.id))
  const also = MeshClient.fromCavchat(sync)
  const ram = MeshClient.ramGb()
  const entries = input.all
    ? catalog
    : catalog.filter((entry) => installed.has(entry.id) || MeshClient.offered([entry]).length)
  const settings = Settings.read()
  if (input.json) {
    line(
      JSON.stringify(
        [
          ...entries.map((entry) => ({
            ...entry,
            installed: installed.has(entry.id),
            default: settings.model === entry.id,
          })),
          ...also.map((model) => ({
            id: model.id,
            name: model.name,
            size_bytes: model.size,
            context_length: model.context,
            installed: true,
            default: settings.model === model.id,
            from_cavchat: true,
            usable: model.usable,
            note: model.usable ? MeshClient.chatNote : MeshClient.otherNote,
          })),
        ],
        null,
        2,
      ),
    )
    return
  }
  const context = (tokens: number | undefined) => (tokens ? `${Math.round(tokens / 1024)}k` : "")
  const header = ["", "ID", "NAME", "SIZE", "CONTEXT", "STATUS"].map(style.bold)
  const ours = entries.map((entry) => [
    settings.model === entry.id ? style.green("*") : " ",
    entry.id,
    entry.name ?? entry.id,
    MeshClient.formatBytes(entry.size_bytes),
    context(entry.context_length),
    describe(entry, installed, ram, pulls),
  ])
  const theirs = also.map((model) => [
    settings.model === model.id ? style.green("*") : " ",
    model.id,
    model.name,
    MeshClient.formatBytes(model.size),
    context(model.context),
    model.usable ? style.yellow(MeshClient.chatNote) : style.dim(MeshClient.otherNote),
  ])
  if (!entries.length) line("No models are available for this computer yet.")
  if (ours.length || theirs.length)
    table(
      [header, ...ours, ...theirs],
      theirs.length
        ? { [ours.length + 1]: `${ours.length ? "\n" : ""}${style.bold("Also installed (from CavChat)")}` }
        : {},
    )
  if (!installed.size) {
    const pick = MeshClient.recommended(catalog)
    if (pick) line(`\nDownload a model made for coding with: cavcode models pull ${pick.id}`)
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

export async function remove(input: { readonly id: string; readonly force: boolean }) {
  const before = await MeshClient.sync()
  const found = MeshClient.findInstalled(before, input.id)
  if (!found) throw new Error(`${input.id} is not installed. See the installed models with: cavcode models`)
  const entry = found.entry
  if (!input.force) {
    const name = found.name
    if (!process.stdin.isTTY)
      throw new Error(
        MeshClient.sharedWithChat(entry)
          ? `CavChat uses ${name} too, and removing it removes it there as well. Use --force to remove it without asking.`
          : `Use --force to remove ${name} without an interactive terminal.`,
      )
    line(MeshClient.removalMessage(entry))
    const accepted = await confirm({ message: `Remove ${name}?`, initialValue: false })
    if (isCancel(accepted) || !accepted) return line("Cancelled")
  }
  await MeshClient.remove(input.id)
  await MeshClient.sync()
  if (Settings.read().model === input.id) Settings.update(({ model: _model, ...rest }) => rest)
  line(`Removed ${input.id}`)
}

export async function use(input: { readonly id: string }) {
  const cached = MeshClient.cached()
  const found =
    MeshClient.findInstalled(cached, input.id) ?? MeshClient.findInstalled(await MeshClient.sync(), input.id)
  if (!found) throw new Error(`${input.id} is not installed. Download it with: cavcode models pull ${input.id}`)
  if (!found.usable)
    throw new Error(`${found.name} is a CavChat model that ${MeshClient.otherNote}: CavCode cannot work with it.`)
  Settings.update((current) => ({ ...current, model: input.id }))
  line(`Default model: ${input.id}${found.chat ? ` (${MeshClient.chatNote})` : ""}`)
}
