// /download: the model catalog, downloads with their progress under the prompt, and the first-run model pick
// (FORK.md §6). Models are only ever downloaded through the runtime from the model hub. The runtime and its models are
// shared with CavChat: a download started there shows here, removing a model removes it there too, and the models
// CavChat installed for chat are listed ("Also installed (from CavChat)"), usable when they call tools.
import { Plugin } from "@opencode/plugin/tui"
import { For, Show } from "solid-js"
import { MeshClient } from "../mesh/client"
import type { CatalogModel } from "../mesh/types"
import { Settings } from "../settings"
import {
  downloading,
  downloads,
  follow,
  installed,
  onDownloadElsewhere,
  percent,
  refreshInstalled,
  refreshSettings,
  settings,
  startDownload,
} from "./state"

function sizeLine(entry: CatalogModel) {
  return [
    MeshClient.formatBytes(entry.size_bytes),
    entry.context_length ? `${Math.round(entry.context_length / 1024)}k context` : "",
    entry.capabilities?.vision ? "images" : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

function download(context: Plugin.Context, entry: CatalogModel) {
  const name = entry.name ?? entry.id
  context.ui.toast.show({
    message: `Downloading ${name}${entry.size_bytes ? ` (${MeshClient.formatBytes(entry.size_bytes)})` : ""}`,
  })
  startDownload(entry.id, name, (error) => {
    if (error) {
      context.ui.toast.show({ variant: "error", title: `${name} was not downloaded`, message: error.message })
      return
    }
    context.ui.toast.show({
      variant: "success",
      message: `${name} is ready${Settings.read().model === entry.id ? " and is the default model" : ""}`,
    })
    void context.attention.notify({ title: "CavCode", message: `${name} is ready`, notification: { when: "blurred" } })
  })
}

async function loadCatalog(context: Plugin.Context) {
  try {
    const catalog = await MeshClient.catalog()
    await MeshClient.sync().catch(() => undefined)
    refreshInstalled()
    return catalog
  } catch (error) {
    context.ui.toast.show({
      variant: "error",
      title: "The model catalog is not available",
      message: error instanceof Error ? error.message : String(error),
    })
    return undefined
  }
}

async function showCatalog(context: Plugin.Context) {
  context.ui.toast.show({ message: "Loading the model catalog…", duration: 1500 })
  const catalog = await loadCatalog(context)
  if (!catalog) return
  const have = new Set(installed())
  const ram = MeshClient.ramGb()
  const fits = new Set(MeshClient.offered(catalog).map((entry) => entry.id))
  const options = catalog.map((entry) => {
    const isInstalled = have.has(entry.id)
    const status = isInstalled
      ? settings().model === entry.id
        ? "default"
        : entry.update_available
          ? "update available"
          : "installed"
      : downloading(entry.id)
        ? "downloading"
        : fits.has(entry.id)
          ? MeshClient.tier(entry)
            ? `recommended for ${MeshClient.tier(entry)} computers`
            : ""
          : `needs ${entry.min_ram_gb} GB of memory (this computer has ${Math.round(ram)} GB)`
    return {
      title: entry.name ?? entry.id,
      value: entry,
      description: [sizeLine(entry), status].filter(Boolean).join(" · "),
      category: isInstalled ? "Installed" : fits.has(entry.id) ? "Available" : "Too large for this computer",
      disabled: !isInstalled && !fits.has(entry.id),
    }
  })
  // CavChat's models: the dialog hides disabled options, so the ones CavCode cannot use stay enabled and say why.
  const cache = MeshClient.cached()
  const also = MeshClient.fromCavchat(cache)
  const alsoOptions = also.map((model) => ({
    title: model.name,
    value: (MeshClient.findInstalled(cache, model.id)?.entry ?? { id: model.id, name: model.name }) as CatalogModel,
    description: [
      MeshClient.formatBytes(model.size),
      model.usable && settings().model === model.id ? "default" : "",
      model.usable ? MeshClient.chatNote : MeshClient.otherNote,
    ]
      .filter(Boolean)
      .join(" · "),
    category: "Also installed (from CavChat)",
  }))
  const picked = await context.ui.dialog.select<CatalogModel>({
    title: "Models",
    placeholder: "Search models",
    options: [...options, ...alsoOptions],
    current: [...options, ...alsoOptions].find((option) => option.value.id === settings().model)?.value,
    actions: [
      {
        bind: "ctrl+d",
        title: "remove",
        onTrigger: (entry) => void removeModel(context, entry),
      },
    ],
  })
  if (!picked) return
  const theirs = also.find((model) => model.id === picked.id)
  if (theirs && !theirs.usable) {
    context.ui.toast.show({
      variant: "warning",
      message: `${theirs.name} ${MeshClient.otherNote}, so CavCode cannot work with it. It stays installed for CavChat.`,
    })
    return
  }
  if (have.has(picked.id) && !picked.update_available) {
    Settings.update((current) => ({ ...current, model: picked.id }))
    refreshSettings()
    context.ui.toast.show({
      variant: "success",
      message: `${picked.name ?? picked.id} is the default model${theirs ? ` (${MeshClient.chatNote})` : ""}`,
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
  const catalog = await loadCatalog(context)
  if (!catalog || installed().length) return
  const pick = MeshClient.recommended(catalog)
  const options = [
    ...(pick
      ? [
          {
            title: `Download ${pick.name ?? pick.id}`,
            value: "pick",
            description: `${sizeLine(pick)} · recommended for this computer`,
          },
        ]
      : []),
    { title: "Choose another model", value: "choose" },
    { title: "Later", value: "later", description: "Download one any time with /download" },
  ]
  const choice = await context.ui.dialog.select({ title: "Download a model to start", options })
  if (choice === "pick" && pick) download(context, pick)
  if (choice === "choose") void showCatalog(context)
}

function Progress(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  return (
    <For each={downloads()}>
      {(item) => (
        <box flexShrink={0} onMouseUp={() => props.context.keymap.dispatch("cavcode.download")}>
          <text fg={item.error ? theme.text.feedback.error.base : theme.text.muted} wrapMode="none">
            ↓ {item.name}
            <Show when={percent(item.progress) !== undefined} fallback={` ${item.progress?.phase ?? ""}`}>
              {` ${percent(item.progress)}%`}
            </Show>
          </text>
        </box>
      )}
    </For>
  )
}

function NoModel(props: { context: Plugin.Context }) {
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
              title: "Download models",
              group: "CavCode",
              slash: { name: "download", aliases: ["catalog", "pull"] },
              palette: true,
              run: () => void showCatalog(context),
            },
            { id: "cavcode.firstrun", title: "First run", run: () => void firstRun(context) },
          ],
        }))
        return null
      },
    })
  },
})
