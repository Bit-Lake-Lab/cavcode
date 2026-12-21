// /remote: turns remote access on and off, lists the connected devices with the key fingerprint, shows "Remote on" in
// the footers and announces each device that connects (FORK.md §8). On Windows it also says when Windows Firewall keeps
// the apps on this network out, from the last firewall check (refreshed in the background, never while rendering).
import { Plugin } from "@opencode/plugin/tui"
import { createEffect, on, Show } from "solid-js"
import { Firewall } from "../remote/firewall"
import { pathLabel, type RemoteDevice } from "../remote/status"
import { Settings } from "../settings"
import { account, refreshRemote, refreshSettings, remote, settings } from "./state"
import { requireSignIn } from "./account"

const enabled = () => Settings.remoteEnabled(settings())

/** A device stays the same session when it resumes on a new relay channel, so it is announced once. */
const deviceKey = (device: RemoteDevice) => device.session ?? device.channel

function label() {
  const status = remote()
  if (!enabled()) return undefined
  // Signed out first: a status file from an earlier session can still say connected.
  if (!account() || status?.state === "signed_out") return { text: "Remote: sign in", ok: false }
  if (status?.state === "connected") {
    const count = status.devices.length
    return { text: `Remote on${count ? ` · ${count} device${count === 1 ? "" : "s"}` : ""}`, ok: true }
  }
  if (status?.state === "error") return { text: "Remote: failing", ok: false }
  return { text: "Remote: connecting", ok: false }
}

export function Indicator(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  return (
    <Show when={label()}>
      {(value) => (
        <box flexShrink={0} onMouseUp={() => props.context.keymap.dispatch("cavcode.remote")}>
          <text fg={theme.text.muted} wrapMode="none">
            <span style={{ fg: value().ok ? theme.text.feedback.success.base : theme.text.feedback.warning.base }}>
              ◉{" "}
            </span>
            {value().text}
          </text>
        </box>
      )}
    </Show>
  )
}

function set(on: boolean) {
  Settings.update((current) => ({ ...current, remote: { ...current.remote, enabled: on } }))
  refreshSettings()
  refreshRemote()
}

async function showRemote(context: Plugin.Context) {
  if (!account() && !(await requireSignIn(context))) return
  if (process.env.CAVCODE_REMOTE === "0") {
    await context.ui.dialog.alert({
      title: "Remote access",
      message: "CAVCODE_REMOTE=0 is set, which keeps remote access off.",
    })
    return
  }
  const status = remote()
  const on = enabled()
  // What the last check said; a stale one is read again in the background for the next time.
  const firewall = on ? Firewall.cachedHints() : []
  if (on) void Firewall.check().catch(() => undefined)
  const state = !on
    ? "Off"
    : !account() || status?.state === "signed_out"
      ? "On · signed out"
      : status?.state === "connected"
        ? "On · connected"
        : status?.state === "error"
          ? "On · failing"
          : "On · connecting"
  const devices = (status?.devices ?? []).map((device) => ({
    title: device.name,
    value: `device:${device.channel}`,
    description: [device.platform, pathLabel(device), device.fingerprint ? `key ${device.fingerprint}` : ""]
      .filter(Boolean)
      .join(" · "),
    category: "Connected devices",
    disabled: true,
  }))
  const choice = await context.ui.dialog.select({
    title: "Remote access",
    options: [
      {
        title: on ? "Turn off" : "Turn on",
        value: on ? "off" : "on",
        description: on
          ? "Disconnects every device"
          : "The CavChat apps on your account can then follow and drive sessions here",
        category: state,
      },
      ...(on && status?.state === "error" && status.error
        ? [{ title: status.error, value: "error", category: state, disabled: true }]
        : []),
      ...firewall.map((said, index) => ({
        title: said,
        value: `firewall:${index}`,
        category: state,
        disabled: true,
      })),
      ...(status?.fingerprint
        ? [
            {
              title: `This computer's key: ${status.fingerprint}`,
              value: "fingerprint",
              description: "The CavChat app shows the same fingerprint",
              category: state,
              disabled: true,
            },
          ]
        : []),
      ...devices,
    ],
  })
  if (choice === "on") {
    set(true)
    context.ui.toast.show({ message: "Remote access is on" })
  }
  if (choice === "off") {
    set(false)
    context.ui.toast.show({ message: "Remote access is off" })
  }
}

export default Plugin.define({
  id: "cavcode.remote",
  setup(context) {
    // Warm the firewall check, so /remote can tell at once (Windows only; a no-op elsewhere).
    if (enabled()) void Firewall.check().catch(() => undefined)
    context.ui.slot({ append: "home.footer.status", render: () => <Indicator context={context} /> })
    context.ui.slot({ append: "prompt.footer.status", render: () => <Indicator context={context} /> })
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "cavcode.remote",
              title: "Remote access",
              group: "CavCode",
              slash: { name: "remote" },
              palette: true,
              run: () => void showRemote(context),
            },
          ],
        }))
        // Announce each device that connects while the interface is open.
        let known: Set<string> | undefined
        createEffect(
          on(
            () => remote()?.devices.map(deviceKey).join(",") ?? "",
            () => {
              const devices = remote()?.devices ?? []
              if (known)
                for (const device of devices)
                  if (!known.has(deviceKey(device))) {
                    const message = `${device.name} connected to this computer${device.fingerprint ? ` (key ${device.fingerprint})` : ""}`
                    context.ui.toast.show({ title: "Remote access", message })
                    void context.attention.notify({
                      title: "CavCode remote access",
                      message,
                      notification: { when: "always" },
                    })
                  }
              known = new Set(devices.map(deviceKey))
            },
          ),
        )
        return null
      },
    })
  },
})
