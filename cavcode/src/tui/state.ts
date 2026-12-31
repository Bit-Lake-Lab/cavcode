// What the interface shows about CavCode: the account, remote access and downloads. Files written by the CLI or the
// background service are re-read every second, so a `cavcode login` or `cavcode remote on` in another terminal shows up.
// The installed models and the downloads follow the model runtime's events, so a download started in CavChat (or in
// another CavCode) shows here too (cavchat-cloud docs/MODELS.md §4).
import { createSignal, type Accessor } from "solid-js"
import { AccountStore } from "../account/store"
import { MeshClient } from "../mesh/client"
import { MeshEvents } from "../mesh/events"
import { type LinkAsk, MeshError, type PullProgress } from "../mesh/types"
import { RemoteStatusFile } from "../remote/status"
import { Settings } from "../settings"

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A signal of a file's content, re-read every `interval` ms once something reads it. */
function polled<T>(read: () => T, interval: number): [Accessor<T>, () => void] {
  const safe = () => {
    try {
      return read()
    } catch {
      return undefined as T
    }
  }
  const [value, set] = createSignal<T>(undefined as T, { equals: same })
  let timer: ReturnType<typeof setInterval> | undefined
  const refresh = () => void set(() => safe())
  const get = () => {
    if (!timer) {
      refresh()
      timer = setInterval(refresh, interval)
      timer.unref?.()
    }
    return value()
  }
  return [get, refresh]
}

const accountProfile = () => {
  const account = AccountStore.read()
  return account ? { uid: account.uid, email: account.email, name: account.name } : undefined
}

export const [account, refreshAccount] = polled(accountProfile, 1_000)
export const [settings, refreshSettings] = polled(() => Settings.read(), 1_000)
export const [remote, refreshRemote] = polled(() => RemoteStatusFile.read(), 1_000)
export const [installed, refreshInstalled] = polled(() => MeshClient.cached().models.map((model) => model.id), 2_000)

export interface Download {
  readonly id: string
  readonly name: string
  readonly progress?: PullProgress
  readonly error?: string
  /** Started elsewhere: in CavChat or another CavCode. */
  readonly elsewhere?: boolean
  /** The runtime stopped answering and the install is going on again from where it stopped. */
  readonly resuming?: boolean
}

const [downloadsSignal, setDownloads] = createSignal<readonly Download[]>([])
export const downloads = downloadsSignal
const controllers = new Map<string, AbortController>()

export function downloading(id: string) {
  return controllers.has(id) || downloadsSignal().some((item) => item.id === id)
}

/** `error` is in plain words already (MeshClient.explain). */
type Finished = (name: string, error?: string) => void
const finishedElsewhere = new Set<Finished>()

/** Called when a download started elsewhere finishes or fails. */
export function onDownloadElsewhere(listener: Finished) {
  finishedElsewhere.add(listener)
}

let following = false

/** Follows the runtime's events for as long as the interface runs. */
export function follow() {
  if (following) return
  following = true
  const drop = (id: string) => setDownloads((list) => list.filter((item) => item.id !== id || !item.elsewhere))
  void MeshEvents.follow(
    {
      installed: () => refreshInstalled(),
      pull: (event) => {
        if (controllers.has(event.model)) return
        const progress: PullProgress = {
          phase: event.phase,
          bytes_done: event.bytes_done,
          bytes_total: event.bytes_total,
        }
        setDownloads((list) => [
          ...list.filter((item) => item.id !== event.model),
          { id: event.model, name: event.name, progress, elsewhere: true },
        ])
      },
      pullDone: (event) => {
        if (controllers.has(event.model)) return
        drop(event.model)
        refreshInstalled()
        for (const listener of finishedElsewhere) listener(event.name)
      },
      pullError: (event) => {
        if (controllers.has(event.model)) return
        drop(event.model)
        // A download CavChat stopped (its user cancelled it) is not a failure here.
        if (event.code === "cancelled") return
        const error = new MeshError(event.code ?? "pull_failed", event.message ?? "failed", undefined, {
          bytes_needed: event.bytes_needed,
          bytes_free: event.bytes_free,
          reason: event.reason,
        })
        const entry = MeshClient.cached().catalog?.find((item) => item.id === event.model)
        for (const listener of finishedElsewhere)
          listener(event.name, MeshClient.explain(error, entry ?? { id: event.model }, againInDownload))
      },
      // A dropped stream may have missed the end of a download; the runtime's snapshot does not repeat it.
      connected: (connected) => {
        if (!connected) setDownloads((list) => list.filter((item) => !item.elsewhere))
      },
    },
    new AbortController().signal,
  )
}

/** How the interface says to try an install again. */
export const againInDownload = "pick it again in /download"

/** Starts a download in the background; the status line and the download list follow it. */
export function startDownload(
  id: string,
  name: string,
  done: (error?: Error) => void,
  options: { readonly reconvert?: boolean; readonly link?: LinkAsk } = {},
) {
  if (controllers.has(id)) return
  // A download started elsewhere is joined: the runtime runs one pull per model.
  const controller = new AbortController()
  controllers.set(id, controller)
  const update = (change: Partial<Download>) =>
    setDownloads((list) => {
      const rest = list.filter((item) => item.id !== id)
      return [...rest, { ...(list.find((item) => item.id === id) ?? { id, name }), ...change }]
    })
  update({ progress: { phase: "resolve" }, error: undefined, elsewhere: false, resuming: false })
  MeshClient.pull(id, {
    reconvert: options.reconvert,
    link: options.link,
    signal: controller.signal,
    onProgress: (progress) => update({ progress, resuming: false }),
    onResume: () => update({ resuming: true }),
  })
    .then(
      () => {
        if (!Settings.read().model) Settings.update((current) => ({ ...current, model: id }))
        refreshInstalled()
        refreshSettings()
        done()
      },
      (error: Error) => {
        if (!controller.signal.aborted) done(error)
      },
    )
    .finally(() => {
      controllers.delete(id)
      setDownloads((list) => list.filter((item) => item.id !== id))
    })
}

export function cancelDownload(id: string) {
  controllers.get(id)?.abort()
}
