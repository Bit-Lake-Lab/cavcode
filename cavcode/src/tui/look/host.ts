// The plugin context of CavCode's look, kept by its plugin (plugin.tsx) for the parts that upstream's hooks render:
// they have no plugin context of their own, and the keymap is reached only through one (its shortcuts and commands).
import type { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"

const [host, setHost] = createSignal<Plugin.Context>()

export { host, setHost }

/** The keys bound to a command, as the person's keymap writes them ("esc" for escape), or the fallback. */
export function shortcut(id: string, fallback: string) {
  return (host()?.keymap.shortcuts(id)[0] ?? fallback).replace(/\bescape\b/g, "esc")
}
