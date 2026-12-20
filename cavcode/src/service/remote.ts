// Keeps the remote host running while remote access is on and an account is signed in, and stops it otherwise
// (`cavcode remote on|off`, /remote). Turning it off closes the relay socket, which drops every connected app.
// Direct connections and local sessions follow their settings while the host runs.
import { AccountStore } from "../account/store"
import { RemoteHost } from "../remote/host"
import { RemoteStatusFile } from "../remote/status"
import { Settings } from "../settings"
import { sleep } from "../util/sleep"

export async function supervise(
  input: { readonly port: number; readonly password: string },
  signal: AbortSignal,
  log: (message: string) => void,
) {
  let running: { controller: AbortController; done: Promise<void>; key: string; host: RemoteHost } | undefined
  RemoteStatusFile.write({ state: "off", devices: [] })
  while (!signal.aborted) {
    const settings = Settings.read()
    const account = AccountStore.read()
    const wanted = Settings.remoteEnabled(settings) && !!account
    const key = `${account?.sessionId}|${settings.remote?.name ?? ""}`
    if (running && (!wanted || running.key !== key)) {
      running.controller.abort()
      await running.done
      running = undefined
      if (!wanted) RemoteStatusFile.write({ state: "off", devices: [] })
    }
    if (wanted && !running) {
      const controller = new AbortController()
      const host = new RemoteHost({
        port: input.port,
        password: input.password,
        name: settings.remote?.name,
        log,
        direct: { enabled: Settings.directEnabled(settings) },
        p2p: { local: Settings.localEnabled(settings) },
      })
      const done = host.run(controller.signal).catch((error) => {
        log(`remote host failed: ${error instanceof Error ? error.message : error}`)
        RemoteStatusFile.write({ state: "error", devices: [], error: String(error) })
      })
      running = { controller, done, key, host }
    }
    running?.host.setDirect(Settings.directEnabled(settings))
    running?.host.setLocal(Settings.localEnabled(settings))
    await sleep(1_000, signal)
  }
  if (running) {
    running.controller.abort()
    await running.done
  }
}
