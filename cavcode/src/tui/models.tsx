// /download: the model catalog, installs with their progress under the prompt, and the first-run model pick
// (FORK.md §6). The catalog comes from our backend through the runtime; an install downloads the model from its
// publisher (Ollama, Hugging Face) and the runtime converts it for this computer (cavchat-cloud docs/SOURCES.md). The
// runtime and its models are shared with CavChat: a download started there shows here, removing a model removes it
// there too, and the models CavChat installed for chat are listed ("Also installed (from CavChat)"), usable when they
// call tools.
import { Plugin } from "@opencode/plugin/tui"
import { For, Show } from "solid-js"
import { MeshClient } from "../mesh/client"
import { MeshLinks } from "../mesh/links"
import { type CatalogModel, type LinkAsk, type LinkReport, MeshError } from "../mesh/types"
import { Settings } from "../settings"
import { catalogOptions, sizeLine } from "./catalog-options"
import {
  againInDownload,
  downloading,
  downloads,
  follow,
  installed,
  onDownloadElsewhere,
  refreshInstalled,
  refreshSettings,
  settings,
  startDownload,
} from "./state"

function download(context: Plugin.Context, entry: CatalogModel, link?: LinkAsk) {
  const name = entry.name ?? entry.id
  const reconvert = MeshClient.convertsAgain(entry)
  const again = link ? "add the link again in /download" : againInDownload
  context.ui.toast.show({ message: MeshClient.pullLine(entry) })
  startDownload(
    entry.id,
    name,
    (error) => {
      if (error) {
        context.ui.toast.show({
          variant: "error",
          title: reconvert ? `${name} was not converted again` : `${name} was not installed`,
          message: MeshClient.explain(error, entry, again),
          duration: 15_000,
        })
        return
      }
      context.ui.toast.show({
        variant: "success",
        message: `${name} is ready${Settings.read().model === entry.id ? " and is the default model" : ""}`,
      })
      void context.attention.notify({
        title: "CavCode",
        message: `${name} is ready`,
        notification: { when: "blurred" },
      })
    },
    { reconvert, link },
  )
}

async function loadCatalog(context: Plugin.Context) {
  try {
    const info = await MeshClient.catalogInfo()
    await MeshClient.sync().catch(() => undefined)
    refreshInstalled()
    return { ...info, models: info.models.filter(MeshClient.forCode) }
  } catch (error) {
    context.ui.toast.show({
      variant: "error",
      title: "The model catalog is not available",
      message: MeshClient.explain(error),
    })
    return undefined
  }
}

/**
 * The licence of a model in a scrollable dialog: its publisher's text, else (most Hugging Face repositories publish no
 * licence file) the catalog's licence name and link.
 */
async function showLicense(context: Plugin.Context, entry: CatalogModel) {
  const name = entry.name ?? entry.id
  let text: string | undefined
  try {
    text = await MeshClient.license(entry.id)
  } catch (error) {
    if (!(error instanceof MeshError && error.code === "model_not_found")) {
      context.ui.toast.show({ variant: "error", title: `${name}: licence`, message: MeshClient.explain(error) })
      return
    }
  }
  const named = [entry.license, entry.license_url, entry.link?.page].filter(Boolean).join(" · ")
  if (!text?.trim() && !named) {
    context.ui.toast.show({ variant: "warning", message: `No licence is published for ${name}.` })
    return
  }
  context.ui.dialog.clear()
  context.ui.dialog.show(() => <License context={context} name={name} named={named} text={text?.trimEnd()} />)
  context.ui.dialog.set({ size: "large" })
}

export function License(props: { context: Plugin.Context; name: string; named: string; text?: string }) {
  const theme = props.context.theme
  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text fg={theme.text.base}>{`${props.name}: licence`}</text>
      <Show when={props.named}>
        <text fg={theme.text.muted}>{props.named}</text>
      </Show>
      <Show when={props.text}>
        <scrollbox height={20} focused scrollbarOptions={{ visible: true }}>
          <text fg={theme.text.base} wrapMode="word">
            {props.text}
          </text>
        </scrollbox>
      </Show>
      <text fg={theme.text.muted}>Esc closes</text>
    </box>
  )
}

/** The row of /download that adds a model from a link. */
const addLink: CatalogModel = { id: "", name: "Add a model from a link…" }

function Checking(props: { context: Plugin.Context; url: string }) {
  const theme = props.context.theme
  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text fg={theme.text.base}>Checking the link</text>
      <text fg={theme.text.muted} wrapMode="word">
        {props.url}
      </text>
      <text fg={theme.text.muted}>Nothing is downloaded yet. Esc cancels.</text>
    </box>
  )
}

/** What a link holds, or undefined when the user closed the dialog or it could not be read (which is said). */
async function check(context: Plugin.Context, ask: LinkAsk): Promise<LinkReport | undefined> {
  const controller = new AbortController()
  let finished = false
  context.ui.dialog.show(
    () => <Checking context={context} url={ask.url} />,
    () => finished || controller.abort(),
  )
  try {
    const report = await MeshLinks.resolve(ask, { signal: controller.signal })
    finished = true
    if (controller.signal.aborted) return undefined
    context.ui.dialog.clear()
    return report
  } catch (error) {
    finished = true
    if (controller.signal.aborted) return undefined
    context.ui.dialog.clear()
    await context.ui.dialog.alert({ title: "The link could not be used", message: MeshLinks.explain(error) })
    return undefined
  }
}

async function chooseFile(context: Plugin.Context, report: LinkReport) {
  return context.ui.dialog.select<string>({
    title: `${report.repo ?? report.name}: which one?`,
    placeholder: "Search files",
    options: report.variants.map((item) => ({
      title: item.file,
      value: item.file,
      description: [MeshClient.formatBytes(item.size_bytes), item.default ? "suggested" : ""]
        .filter(Boolean)
        .join(" · "),
    })),
    current: report.variants.find((item) => item.file === report.file)?.file,
  })
}

/**
 * Adds a model from a link the user pastes: the runtime checks it before anything is downloaded, a link that holds
 * several asks which, and one that CavCode cannot use says why (mesh/links.ts).
 */
export async function addFromLink(context: Plugin.Context) {
  const text = await context.ui.dialog.prompt({
    title: "Add a model from a link",
    description: `A model of ${MeshLinks.accepts}. It is checked before anything is downloaded.`,
    placeholder: "https://huggingface.co/…",
  })
  if (!text?.trim()) return
  let ask: LinkAsk = { url: MeshLinks.normalize(text) }
  while (true) {
    const report = await check(context, ask)
    if (!report) return
    if (MeshLinks.mustChoose(report)) {
      const file = await chooseFile(context, report)
      if (!file) return
      ask = { ...ask, file }
      continue
    }
    const refused = MeshLinks.refusal(report)
    if (refused) {
      if (!report.suggestions?.length) {
        await context.ui.dialog.alert({ title: "This model cannot be added", message: refused })
        return
      }
      // A repository of code whose page links to its models: they are offered, never followed.
      context.ui.toast.show({ variant: "warning", message: refused, duration: 10_000 })
      const other = await context.ui.dialog.select<string>({
        title: "It holds no model. Its page links to these:",
        options: report.suggestions.map((url) => ({ title: url, value: url })),
      })
      if (!other) return
      ask = { url: other }
      continue
    }
    const choice = await context.ui.dialog.select<"install" | "choose" | "cancel">({
      title: report.name,
      options: [
        {
          title: report.installed ? "Use it" : "Install",
          value: "install",
          description: [report.installed ? "installed" : MeshLinks.summary(report), ...MeshLinks.warnings(report)].join(
            " · ",
          ),
        },
        ...(report.variants.length > 1
          ? [{ title: "Choose another file", value: "choose" as const, description: `${report.variants.length} files` }]
          : []),
        { title: "Cancel", value: "cancel" },
      ],
    })
    if (choice === "choose") {
      const file = await chooseFile(context, report)
      if (!file) return
      ask = { ...ask, file }
      continue
    }
    if (choice !== "install") return
    if (report.installed) {
      Settings.update((current) => ({ ...current, model: report.id }))
      refreshSettings()
      context.ui.toast.show({ variant: "success", message: `${report.name} is the default model` })
      return
    }
    download(
      context,
      {
        id: report.id,
        name: report.name,
        publisher: report.publisher,
        link: { url: ask.url },
        download_bytes: report.size_bytes ?? undefined,
      },
      ask,
    )
    return
  }
}

async function showCatalog(context: Plugin.Context) {
  context.ui.toast.show({ message: "Loading the model catalog…", duration: 1500 })
  const info = await loadCatalog(context)
  if (!info) return
  if (info.offline) context.ui.toast.show({ variant: "warning", message: MeshClient.offlineNote, duration: 6000 })
  const have = new Set(installed())
  const options = catalogOptions(
    { ...info, models: [...info.models, ...MeshClient.linked(MeshClient.cached())] },
    {
      installed: have,
      model: settings().model,
      downloading,
      ram: MeshClient.ramGb(),
    },
  )
  // CavChat's models: the dialog hides disabled options, so the ones CavCode cannot use stay enabled and say why.
  const cache = MeshClient.cached()
  const also = MeshClient.fromCavchat(cache)
  const alsoOptions = also.map((model) => {
    const entry = MeshClient.findInstalled(cache, model.id)?.entry
    return {
      title: model.name,
      value: (entry ?? { id: model.id, name: model.name }) as CatalogModel,
      description: [
        MeshClient.formatBytes(model.size),
        MeshClient.fromLabel(entry),
        model.usable && settings().model === model.id ? "default" : "",
        model.usable ? MeshClient.chatNote : MeshClient.otherNote,
      ]
        .filter(Boolean)
        .join(" · "),
      category: "Also installed (from CavChat)",
    }
  })
  const add = info.features?.includes(MeshLinks.Feature)
    ? [{ title: addLink.name!, value: addLink, description: MeshLinks.accepts, category: "Yours" }]
    : []
  const picked = await context.ui.dialog.select<CatalogModel>({
    title: info.offline ? "Models (the last list received)" : "Models",
    placeholder: "Search models",
    options: [...add, ...options, ...alsoOptions],
    current: [...options, ...alsoOptions].find((option) => option.value.id === settings().model)?.value,
    actions: [
      {
        bind: "ctrl+d",
        title: "remove",
        onTrigger: (entry) => void removeModel(context, entry),
      },
      {
        bind: "ctrl+l",
        title: "licence",
        onTrigger: (entry) => void (entry === addLink || showLicense(context, entry)),
      },
    ],
  })
  if (!picked) return
  if (picked === addLink) return addFromLink(context)
  const theirs = also.find((model) => model.id === picked.id)
  if (theirs && !theirs.usable) {
    context.ui.toast.show({
      variant: "warning",
      message: `${theirs.name} ${MeshClient.otherNote}, so CavCode cannot work with it. It stays installed for CavChat.`,
    })
    return
  }
  const name = picked.name ?? picked.id
  const newer = MeshClient.needsNewer(picked, info)
  // An installed model is chosen; an update is installed, unless the model is retired or needs a newer CavCode. One
  // whose copy must be converted again, which downloads it again, is converted: its row says so and what it downloads
  // (one converted from the store needs no asking: it converts when it is first used).
  const again = have.has(picked.id) && !picked.retired && !newer && MeshClient.asksToReconvert(picked)
  if (have.has(picked.id) && !again && (!picked.update_available || picked.retired || newer)) {
    Settings.update((current) => ({ ...current, model: picked.id }))
    refreshSettings()
    context.ui.toast.show({
      variant: picked.retired ? "warning" : "success",
      message: picked.retired
        ? `${name} is the default model. It is retired: no longer offered or updated, and it keeps working until you remove it (ctrl+d in /download).`
        : `${name} is the default model${theirs ? ` (${MeshClient.chatNote})` : ""}`,
    })
    return
  }
  if (picked.retired) {
    context.ui.toast.show({
      variant: "warning",
      message: MeshClient.explain(new MeshError("model_retired", ""), picked),
    })
    return
  }
  if (newer) {
    context.ui.toast.show({
      variant: "warning",
      message: MeshClient.explain(new MeshError("MESH-E-ENGINE-TOO-OLD", ""), picked, againInDownload),
    })
    return
  }
  download(context, picked)
}

async function removeModel(context: Plugin.Context, entry: CatalogModel) {
  if (!MeshClient.findInstalled(MeshClient.cached(), entry.id)) return
  context.ui.dialog.clear()
  const sure = await context.ui.dialog.confirm({
    title: `Remove ${entry.name ?? entry.id}?`,
    message: MeshClient.removalMessage(entry),
    label: { confirm: "Remove" },
  })
  if (!sure) return
  try {
    await MeshClient.remove(entry.id)
    await MeshClient.sync()
    if (Settings.read().model === entry.id) Settings.update(({ model: _model, ...rest }) => rest)
    refreshInstalled()
    refreshSettings()
    context.ui.toast.show({ message: `Removed ${entry.name ?? entry.id}` })
  } catch (error) {
    context.ui.toast.show({ variant: "error", message: error instanceof Error ? error.message : String(error) })
  }
}

/** After sign-in, with no model installed: offer the one that fits this computer best. */
async function firstRun(context: Plugin.Context) {
  if (installed().length || downloads().length) return
  const info = await loadCatalog(context)
  if (!info || installed().length) return
  const pick = MeshClient.recommended(info.models, info)
  const options = [
    ...(pick
      ? [
          {
            title: `Install ${pick.name ?? pick.id}`,
            value: "pick",
            description: `${sizeLine(pick)} · recommended for this computer`,
          },
        ]
      : []),
    { title: "Choose another model", value: "choose" },
    { title: "Later", value: "later", description: "Install one any time with /download" },
  ]
  const choice = await context.ui.dialog.select({ title: "Install a model to start", options })
  if (choice === "pick" && pick) download(context, pick)
  if (choice === "choose") void showCatalog(context)
}

export function Progress(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  return (
    <For each={downloads()}>
      {(item) => (
        <box flexShrink={0} onMouseUp={() => props.context.keymap.dispatch("cavcode.download")}>
          <text fg={item.error ? theme.text.feedback.error.base : theme.text.muted} wrapMode="none">
            {`↓ ${item.name} ${item.resuming ? "resuming…" : MeshClient.phaseLabel(item.progress?.phase)}`}
            <Show when={!item.resuming && MeshClient.percent(item.progress) !== undefined}>
              {` ${MeshClient.percent(item.progress)}%`}
            </Show>
          </text>
        </box>
      )}
    </For>
  )
}

export function NoModel(props: { context: Plugin.Context }) {
  return (
    <Show when={!installed().length && !downloads().length}>
      <box flexShrink={0} onMouseUp={() => props.context.keymap.dispatch("cavcode.download")}>
        <text fg={props.context.theme.text.feedback.warning.base} wrapMode="none">
          no model · /download
        </text>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "cavcode.models",
  setup(context) {
    follow()
    onDownloadElsewhere((name, error) =>
      context.ui.toast.show(
        error
          ? { variant: "error", title: `${name} was not downloaded`, message: error }
          : { variant: "success", message: `${name} is ready` },
      ),
    )
    context.ui.slot({
      append: "home.footer.status",
      render: () => (
        <>
          <NoModel context={context} />
          <Progress context={context} />
        </>
      ),
    })
    context.ui.slot({ append: "prompt.footer.status", render: () => <Progress context={context} /> })
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "cavcode.download",
              title: "Install models",
              group: "CavCode",
              slash: { name: "download", aliases: ["catalog", "pull"] },
              palette: true,
              run: () => void showCatalog(context),
            },
            {
              id: "cavcode.addmodel",
              title: "Add a model from a link",
              group: "CavCode",
              slash: { name: "add-model" },
              palette: true,
              run: () => void addFromLink(context),
            },
            { id: "cavcode.firstrun", title: "First run", run: () => void firstRun(context) },
          ],
        }))
        return null
      },
    })
  },
})
