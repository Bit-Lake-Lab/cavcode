// What the interface shows about CavCode: the account, remote access and downloads. Files written by the CLI or the
// background service are re-read every second, so a `cavcode login` or `cavcode remote on` in another terminal shows up.
import { createSignal, type Accessor } from "solid-js"
import { AccountStore } from "../account/store"
import { MeshClient } from "../mesh/client"
import type { PullProgress } from "../mesh/types"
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
}

const [downloadsSignal, setDownloads] = createSignal<readonly Download[]>([])
export const downloads = downloadsSignal
const controllers = new Map<string, AbortController>()

export function downloading(id: string) {
  return controllers.has(id)
}

/** Starts a download in the background; the status line and the download list follow it. */
export function startDownload(id: string, name: string, done: (error?: Error) => void) {
  if (controllers.has(id)) return
  const controller = new AbortController()
  controllers.set(id, controller)
  const update = (change: Partial<Download>) =>
    setDownloads((list) => {
      const rest = list.filter((item) => item.id !== id)
      return [...rest, { ...(list.find((item) => item.id === id) ?? { id, name }), ...change }]
    })
  update({ progress: { phase: "resolving" }, error: undefined })
  MeshClient.pull(id, { signal: controller.signal, onProgress: (progress) => update({ progress }) })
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

export function percent(progress: PullProgress | undefined) {
  if (!progress?.bytes_total) return undefined
  return Math.min(100, Math.floor(((progress.bytes_done ?? 0) / progress.bytes_total) * 100))
}
