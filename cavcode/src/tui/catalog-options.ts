// The rows of the /download dialog (tui/models.tsx), apart so they can be tested without a terminal: each catalog
// entry with where it comes from, its state and its group. Retired models show only while installed (remove only);
// those that need a newer CavCode stay listed to say so; those too large for this computer are hidden.
import { MeshClient } from "../mesh/client"
import type { Catalog, CatalogModel } from "../mesh/types"

export interface CatalogView {
  /** The installed ids. */
  readonly installed: ReadonlySet<string>
  /** The default model. */
  readonly model?: string
  /** True while the model is being installed. */
  readonly downloading: (id: string) => boolean
  /** The computer's memory, in GB. */
  readonly ram: number
}

/** What the dialog says about an entry. */
export function status(entry: CatalogModel, view: CatalogView, runtime: MeshClient.Runtime | undefined) {
  const newer = MeshClient.needsNewer(entry, runtime)
  const fits = !entry.min_ram_gb || entry.min_ram_gb <= view.ram + 0.5
  if (view.downloading(entry.id)) return "installing"
  if (view.installed.has(entry.id)) {
    const state = entry.retired
      ? "retired: no longer offered, remove only (ctrl+d)"
      : entry.update_available
        ? newer
          ? "update needs a newer CavCode"
          : MeshClient.updateLabel(entry)
        : entry.reconvert
          ? MeshClient.reconvertLabel(entry)
          : ""
    if (view.model === entry.id) return ["default", state].filter(Boolean).join(" · ")
    return state || "installed"
  }
  if (newer) return `needs a newer CavCode (${MeshClient.updateCommand})`
  if (!fits) return `needs ${entry.min_ram_gb} GB of memory (this computer has ${Math.round(view.ram)} GB)`
  const tier = MeshClient.tier(entry)
  return tier ? `recommended for ${tier} computers` : ""
}

/** Size, context, images and where the model comes from: "523 MB · 32k context · from Ollama". */
export function sizeLine(entry: CatalogModel) {
  return [
    MeshClient.formatBytes(entry.size_bytes),
    entry.context_length ? `${Math.round(entry.context_length / 1024)}k context` : "",
    entry.capabilities?.vision ? "images" : "",
    MeshClient.fromLabel(entry),
  ]
    .filter(Boolean)
    .join(" · ")
}

/** The dialog's rows for CavCode's catalog entries (`info.models`, already those whose `products` has `code`). */
export function catalogOptions(info: Pick<Catalog, "models" | "importer" | "features">, view: CatalogView) {
  return MeshClient.listed(info.models, view.installed).map((entry) => {
    const isInstalled = view.installed.has(entry.id)
    const newer = MeshClient.needsNewer(entry, info)
    const fits = !entry.min_ram_gb || entry.min_ram_gb <= view.ram + 0.5
    return {
      title: entry.name ?? entry.id,
      value: entry,
      description: [sizeLine(entry), status(entry, view, info)].filter(Boolean).join(" · "),
      category: isInstalled
        ? "Installed"
        : newer
          ? "Needs a newer CavCode"
          : fits
            ? "Available"
            : "Too large for this computer",
      // The dialog hides disabled options; those that need a newer CavCode stay, to say so.
      disabled: !isInstalled && !newer && !fits,
    }
  })
}
