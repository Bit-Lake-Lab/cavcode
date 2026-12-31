// `cavcode models`: list, pull, rm, use, license (FORK.md §6). The list comes from our backend's catalog through the
// runtime; installing a model downloads it from its publisher (Ollama, Hugging Face) and the runtime converts it for
// this computer (cavchat-cloud docs/SOURCES.md). The models are shared with CavChat (docs/MODELS.md): a download
// started there shows as downloading here, `rm` removes a model from both, and the models CavChat installed for chat
// are listed too ("Also installed (from CavChat)"): usable when they call tools.
import { confirm, isCancel, select } from "@clack/prompts"
import { Option } from "effect"
import { MeshClient } from "../mesh/client"
import { MeshLinks } from "../mesh/links"
import { type CatalogModel, type LinkAsk, MeshError, type PullProgress, type Status } from "../mesh/types"
import { Settings } from "../settings"
import { line, style, table } from "./output"

type Pulls = NonNullable<Status["pulls"]>

function describe(entry: CatalogModel, installed: Set<string>, ram: number, pulls: Pulls, runtime: MeshClient.Runtime) {
  const pull = pulls.find((item) => item.model === entry.id)
  if (pull) return style.cyan(MeshClient.describeProgress(pull as PullProgress))
  if (installed.has(entry.id)) {
    if (entry.retired) return style.yellow("retired: no longer offered, remove only")
    if (entry.update_available)
      return MeshClient.needsNewer(entry, runtime)
        ? style.dim("update needs a newer CavCode")
        : style.yellow(MeshClient.updateLabel(entry))
    if (entry.reconvert) return style.yellow(MeshClient.reconvertLabel(entry))
    return style.green("installed")
  }
  if (MeshClient.needsNewer(entry, runtime)) return style.dim(`needs a newer CavCode (${MeshClient.updateCommand})`)
  if (entry.min_ram_gb && entry.min_ram_gb > ram + 0.5) return style.dim(`needs ${entry.min_ram_gb} GB of memory`)
  const tier = MeshClient.tier(entry)
  return tier ? `recommended (${tier})` : ""
}

export async function list(input: { readonly json: boolean; readonly all: boolean }) {
  const info = await MeshClient.catalogInfo()
  const catalog = info.models.filter(MeshClient.forCode)
  const sync = await MeshClient.sync()
  const pulls = (await MeshClient.status().catch(() => undefined))?.pulls ?? []
  const installed = new Set(sync.models.filter((model) => !model.chat).map((model) => model.id))
  const also = MeshClient.fromCavchat(sync)
  const known = new Map(MeshClient.knownEntries(sync).map((entry) => [entry.id, entry]))
  const ram = MeshClient.ramGb()
  const entries = [
    ...MeshClient.listed(catalog, installed).filter(
      (entry) => input.all || installed.has(entry.id) || MeshClient.offered([entry], info).length,
    ),
    // Installed from a link: no catalog has them.
    ...MeshClient.linked(sync),
  ]
  const settings = Settings.read()
  if (input.json) {
    line(
      JSON.stringify(
        [
          ...entries.map((entry) => ({
            ...entry,
            installed: installed.has(entry.id),
            default: settings.model === entry.id,
            // What `cavcode models pull` downloads now: the update's own size for an installed model with one.
            downloads_bytes: MeshClient.downloadSize({ ...entry, installed: installed.has(entry.id) }),
            ...(MeshClient.publisher(entry) ? { from: MeshClient.publisher(entry) } : {}),
            ...(MeshClient.needsNewer(entry, info) ? { needs_update: true } : {}),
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
            ...(MeshClient.publisher(known.get(model.id)) ? { from: MeshClient.publisher(known.get(model.id)) } : {}),
          })),
        ],
        null,
        2,
      ),
    )
    return
  }
  const context = (tokens: number | undefined) => (tokens ? `${Math.round(tokens / 1024)}k` : "")
  const header = ["", "ID", "NAME", "SIZE", "CONTEXT", "FROM", "STATUS"].map(style.bold)
  const ours = entries.map((entry) => [
    settings.model === entry.id ? style.green("*") : " ",
    entry.id,
    entry.name ?? entry.id,
    MeshClient.formatBytes(entry.size_bytes),
    context(entry.context_length),
    MeshClient.publisher(entry) ?? "",
    describe(entry, installed, ram, pulls, info),
  ])
  const theirs = also.map((model) => [
    settings.model === model.id ? style.green("*") : " ",
    model.id,
    model.name,
    MeshClient.formatBytes(model.size),
    context(model.context),
    MeshClient.publisher(known.get(model.id)) ?? "",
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
  if (info.offline) line(`\n${style.yellow(MeshClient.offlineNote)}`)
  if (!installed.size) {
    const pick = MeshClient.recommended(catalog, info)
    if (pick) line(`\nDownload a model made for coding with: cavcode models pull ${pick.id}`)
  } else if (!settings.model) line("\nChoose the default with: cavcode models use <id>")
}

/** One line of progress: the phase in CavCode's words, a bar and the bytes while it counts them. */
export function bar(progress: PullProgress) {
  const label = MeshClient.phaseLabel(progress.phase)
  const share = MeshClient.percent(progress)
  if (share === undefined) return label
  const width = 30
  const filled = Math.round((share / 100) * width)
  const bytes =
    label === "downloading"
      ? `  ${MeshClient.formatBytes(progress.bytes_done) || "0 B"} / ${MeshClient.formatBytes(progress.bytes_total)}`
      : ""
  return `${label.padEnd(12)} [${"#".repeat(filled)}${" ".repeat(width - filled)}] ${String(share).padStart(3)}%${bytes}`
}

/** A link's model, checked before anything is downloaded, then installed. */
async function pullLink(text: string, file: string | undefined) {
  const url = MeshLinks.normalize(text)
  let ask: LinkAsk = { url, ...(file ? { file } : {}) }
  const check = async () => {
    process.stderr.write("Checking the link…\n")
    return MeshLinks.resolve(ask).catch((error) => {
      throw new Error(MeshLinks.explain(error))
    })
  }
  let report = await check()
  if (MeshLinks.mustChoose(report)) {
    if (!process.stdin.isTTY)
      throw new Error(
        `This link holds several models. Choose one with --file:\n${report.variants.map((item) => `  ${item.file}  ${MeshClient.formatBytes(item.size_bytes)}`).join("\n")}`,
      )
    const chosen = await select({
      message: "This link holds several models. Which one?",
      options: report.variants.map((item) => ({
        value: item.file,
        label: item.file,
        hint: MeshClient.formatBytes(item.size_bytes),
      })),
    })
    if (isCancel(chosen)) return line("Cancelled")
    ask = { ...ask, file: chosen as string }
    report = await check()
  }
  const refused = MeshLinks.refusal(report)
  if (refused) {
    const others = report.suggestions?.length
      ? `\nIts page links to these, which you can try:\n${report.suggestions.map((item) => `  ${item}`).join("\n")}`
      : ""
    throw new Error(`${refused}${others}`)
  }
  line(`${report.name}: ${MeshLinks.summary(report)}`)
  if (report.page) line(style.dim(report.page))
  for (const warning of MeshLinks.warnings(report)) line(style.yellow(warning))
  const entry = { id: report.id, name: report.name, publisher: report.publisher, link: { url } }
  line(report.installed ? `Checking ${report.name}` : `Installing ${report.name}`)
  await install(entry, { link: ask }, `run cavcode models pull ${url}${ask.file ? ` --file ${ask.file}` : ""}`)
}

export async function pull(input: { readonly id: string; readonly file?: Option.Option<string> }) {
  const file = input.file ? Option.getOrUndefined(input.file) : undefined
  if (MeshLinks.isLink(MeshLinks.normalize(input.id))) return pullLink(input.id, file)
  if (file) throw new Error("--file goes with a link: cavcode models pull <link> --file <name>")
  const info = await MeshClient.catalogInfo()
  const entry = info.models.filter(MeshClient.forCode).find((item) => item.id === input.id)
  const link = entry ? undefined : MeshClient.linked(await MeshClient.sync()).find((item) => item.id === input.id)
  if (link) {
    line(`Checking ${link.name ?? link.id}`)
    return install(link)
  }
  if (!entry) throw new Error(`Unknown model ${input.id}. See the list with: cavcode models`)
  if (entry.retired)
    throw new Error(
      entry.installed
        ? `${entry.name ?? entry.id} is retired: it is no longer offered or updated. It keeps working until you remove it with: cavcode models rm ${entry.id}`
        : MeshClient.explain(new MeshError("model_retired", `${entry.id} is retired`), entry),
    )
  if (MeshClient.needsNewer(entry, info))
    throw new Error(MeshClient.explain(new MeshError("MESH-E-ENGINE-TOO-OLD", "importer too old"), entry))
  if (info.offline) line(style.yellow(MeshClient.offlineNote))
  // An installed copy from an older importer is converted again: asking for it with `pull` is the user's consent to
  // download it again when that is needed (SOURCES.md §6).
  const reconvert = MeshClient.convertsAgain(entry)
  line(MeshClient.pullLine(entry))
  await install(entry, { reconvert })
}

/** Installs a model with its progress on the terminal, and makes it the default when there is none. */
async function install(
  entry: Pick<CatalogModel, "id" | "name" | "publisher" | "sources" | "link">,
  options: { readonly reconvert?: boolean; readonly link?: LinkAsk } = {},
  again?: string,
) {
  const tty = process.stderr.isTTY
  let last = ""
  try {
    await MeshClient.pull(entry.id, {
      ...options,
      onProgress: (progress) => {
        const label = MeshClient.phaseLabel(progress.phase)
        if (tty) process.stderr.write(`\r\x1b[2K${bar(progress)}`)
        else if (label !== last) process.stderr.write(`${label}\n`)
        last = label
      },
      onResume: (attempt) => {
        process.stderr.write(
          `${tty ? "\r\x1b[2K" : ""}The model runtime stopped answering; going on from where it stopped (${attempt})\n`,
        )
        last = ""
      },
    })
  } catch (error) {
    if (tty) process.stderr.write("\r\x1b[2K")
    throw new Error(MeshClient.explain(error, entry, again))
  }
  if (tty) process.stderr.write("\r\x1b[2K")
  const settings = Settings.read()
  if (!settings.model) Settings.update((current) => ({ ...current, model: entry.id }))
  line(`${style.green("Ready:")} ${entry.id}${settings.model ? "" : " (now the default model)"}`)
}

/** The licence of a model, as its publisher gives it; the catalog's licence name and link when there is no text. */
export async function license(input: { readonly id: string }) {
  const entries = [...(await MeshClient.fullCatalog()), ...((await MeshClient.sync()).links ?? [])]
  const entry = entries.find((item) => item.id === input.id)
  if (!entry) throw new Error(`Unknown model ${input.id}. See the list with: cavcode models`)
  const text = await MeshClient.license(entry.id).catch((error) => {
    if (error instanceof MeshError && error.code === "model_not_found") return undefined
    throw error
  })
  const named = [entry.license, entry.license_url].filter(Boolean).join(" · ")
  if (text?.trim()) {
    if (named) line(style.dim(`${entry.name ?? entry.id} · ${named}\n`))
    line(text.trimEnd())
    return
  }
  if (!named && entry.link) return line(`${entry.name ?? entry.id}: see ${entry.link.page ?? entry.link.url}`)
  if (!named) throw new Error(`No licence is published for ${entry.name ?? entry.id}.`)
  line(`${entry.name ?? entry.id}: ${named}`)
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
