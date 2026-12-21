// The prompt in CavCode's look (FORK.md §5.1), the way Claude Code draws it: a rule above and below the input, a
// chevron in the brand's accent, the working line above it while the model runs, and one quiet line of hints below.
// Tokens, context and cache moved to /context; the footer only speaks up when the context is nearly full.
import { RGBA, TextAttributes } from "@opentui/core"
import { onAnimationTick } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { Progress } from "../models"
import { Indicator } from "../remote"
import { accent, gradient } from "./brand"
import { host, shortcut } from "./host"
import { contextUsage, EmptyBorder, useConfig, useData, useLocal, useTerminalDimensions, useTheme } from "./upstream"

const transparent = RGBA.fromInts(0, 0, 0, 0)

type Mode = "normal" | "shell"

/** The rule's colour: quiet, unless the prompt is in shell mode or another agent than the default one is picked. */
function useRuleColor(mode: () => Mode) {
  const theme = useTheme()
  const local = useLocal()
  return createMemo(() => {
    if (mode() === "shell") return (theme.categorical[1] ?? theme.categorical[0])[400]
    const agent = local.agent.current()
    if (agent && agent.id !== "build") return local.agent.color(agent.id)
    return theme.border.base
  })
}

/** Props for the box that holds the input: the two rules, and the chevron beside the input. */
export function frame(input: { mode: () => Mode }) {
  const color = useRuleColor(input.mode)
  return {
    border: ["top", "bottom"] as ("top" | "bottom")[],
    customBorderChars: { ...EmptyBorder, horizontal: "─" },
    get borderColor() {
      return color()
    },
    flexDirection: "row" as const,
  }
}

/** Props for the input's own box: no fill and no padding, the rules frame it. */
export const inner = {
  paddingTop: 0,
  paddingLeft: 0,
  paddingRight: 1,
  backgroundColor: transparent,
}

export function Chevron(props: { mode: Mode }) {
  const theme = useTheme()
  return (
    <box width={2} flexShrink={0}>
      <text
        fg={
          props.mode === "shell" ? (theme.categorical[1] ?? theme.categorical[0])[400] : accent(theme.background.base)
        }
        attributes={TextAttributes.BOLD}
        selectable={false}
      >
        {props.mode === "shell" ? "!" : "❯"}
      </text>
    </box>
  )
}

const verbs = [
  "Thinking",
  "Working",
  "Crafting",
  "Tinkering",
  "Pondering",
  "Weaving",
  "Forging",
  "Sketching",
  "Untangling",
  "Polishing",
  "Assembling",
  "Brewing",
]
const stars = ["·", "✧", "✦", "✶", "✦", "✧"]

export function elapsed(ms: number) {
  if (ms < 1000) return "<1s"
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** 950, 1.2k, 31.9k, 128k, 1.2M. */
export function tokenCount(value: number) {
  const round = (number: number) => number.toFixed(1).replace(/\.0$/, "")
  if (value < 1000) return `${Math.max(0, Math.round(value))}`
  if (value < 100_000) return `${round(value / 1000)}k`
  if (value < 1_000_000) return `${Math.round(value / 1000)}k`
  return `${round(value / 1_000_000)}M`
}

/**
 * The working line above the prompt while the model runs: a star that twinkles across the brand's gradient, a verb,
 * the time since the request and how to interrupt it. Static when animations are off.
 */
export function Working(props: { sessionID?: string; running: boolean; armed: boolean }) {
  const theme = useTheme()
  const data = useData()
  const config = useConfig().data
  const [tick, setTick] = createSignal(0)
  const [now, setNow] = createSignal(Date.now())
  const [verb, setVerb] = createSignal(verbs[0]!)
  const animate = () => props.running && (config.animations ?? true)
  onAnimationTick(
    () => (animate() ? 120 : undefined),
    (_delta, ticks) => setTick((value) => value + ticks),
  )
  createEffect(
    on(
      () => props.running,
      (running) => {
        if (!running) return
        setVerb(verbs[Math.floor(Math.random() * verbs.length)]!)
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        onCleanup(() => clearInterval(timer))
      },
    ),
  )
  // The run started with the last thing the person sent.
  const started = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = data.session.message.list(props.sessionID)
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!
      if (message.type === "user" || message.type === "shell") return message.time.created
    }
    return undefined
  })
  // Output tokens of the answer being written, when the runtime has reported some.
  const tokens = createMemo(() => {
    if (!props.sessionID) return 0
    const messages = data.session.message.list(props.sessionID)
    const last = messages[messages.length - 1]
    return last?.type === "assistant" ? (last.tokens?.output ?? 0) + (last.tokens?.reasoning ?? 0) : 0
  })
  const star = () => (animate() ? stars[tick() % stars.length]! : "✦")
  const color = () =>
    animate() ? gradient((Math.sin(tick() / 6) + 1) / 2, theme.background.base) : accent(theme.background.base)
  const details = createMemo(() => {
    const parts: string[] = []
    const start = started()
    if (start !== undefined && start > 1e12) parts.push(elapsed(Math.max(1000, now() - start)))
    if (tokens() > 0) parts.push(`↓ ${tokenCount(tokens())} tokens`)
    return parts
  })
  return (
    <Show when={props.running}>
      <box flexDirection="row" flexShrink={0} paddingBottom={1} paddingLeft={1}>
        <text fg={color()} selectable={false} wrapMode="none">
          {`${star()} `}
        </text>
        <text fg={color()} wrapMode="none">
          {`${verb()}…`}
        </text>
        <text fg={theme.text.muted} wrapMode="none" truncate>
          {" ("}
          {details()
            .map((part) => `${part} · `)
            .join("")}
          <Show when={props.armed} fallback={<span>esc to interrupt</span>}>
            <span style={{ fg: theme.text.feedback.warning.base }}>esc again to interrupt</span>
          </Show>
          {")"}
        </text>
      </box>
    </Show>
  )
}

/** How full the context is, once it is worth saying: from 75 % used. */
export function contextWarning(percent: number | undefined) {
  if (percent === undefined || percent < 75) return undefined
  return `${Math.max(0, 100 - percent)}% context left · /compact`
}

function Shortcuts() {
  const theme = useTheme()
  const key = shortcut
  const rows = createMemo(() => [
    [
      ["/", "for commands"],
      ["!", "for shell mode"],
      ["@", "for files"],
    ],
    [
      [key("command.palette.show", "ctrl+p"), "for the command palette"],
      [key("agent.cycle", "shift+tab"), "to switch agent"],
      [key("variant.cycle", "ctrl+t"), "to change effort"],
    ],
    [
      [key("session.interrupt", "esc"), "twice to interrupt"],
      ["/context", "for tokens and context"],
      ["/download", "for models"],
    ],
  ])
  return (
    <box flexDirection="row" gap={4} paddingLeft={2} flexShrink={0}>
      <For each={rows()}>
        {(column) => (
          <box flexDirection="column">
            <For each={column}>
              {([keys, what]) => (
                <text fg={theme.text.muted} wrapMode="none">
                  <span style={{ fg: theme.text.base }}>{keys}</span> {what}
                </text>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  )
}

/**
 * The line below the prompt: "? for shortcuts" (the shortcuts themselves while the prompt holds only "?"), and on the
 * right what needs attention — downloads, remote access, another agent or auto-accept, a context nearly full.
 */
export function Footer(props: { sessionID?: string; mode: Mode; running: boolean; text: string }) {
  const theme = useTheme()
  const data = useData()
  const local = useLocal()
  const dimensions = useTerminalDimensions()
  const agent = createMemo(() => {
    const current = local.agent.current()
    return current && current.id !== "build" ? current : undefined
  })
  const warning = createMemo(() => {
    if (!props.sessionID) return undefined
    const session = data.session.get(props.sessionID)
    if (!session) return undefined
    const usage = contextUsage(
      data.session.message.list(props.sessionID),
      data.location.model.list(session.location),
      session.revert?.messageID,
    )
    return contextWarning(usage?.percent)
  })
  const left = createMemo(() => {
    // In a narrow terminal the hint gives way to what the right side has to say, instead of being cut.
    if (dimensions().width < 64 && (warning() || agent() || local.permission.mode === "autoaccept")) return ""
    if (props.mode === "shell") return "esc to exit shell mode"
    if (props.running) return ""
    return "? for shortcuts"
  })
  return (
    <box flexDirection="column" flexShrink={0}>
      <Show
        when={props.mode === "normal" && props.text === "?"}
        fallback={
          <box flexDirection="row" justifyContent="space-between" gap={2} paddingLeft={2} flexShrink={0}>
            <text fg={theme.text.muted} wrapMode="none" flexShrink={1} minWidth={0}>
              {left()}
            </text>
            <box flexDirection="row" gap={2} flexShrink={0}>
              <Show when={host()}>{(context) => <Progress context={context()} />}</Show>
              <Show when={agent()}>
                {(value) => (
                  <text fg={local.agent.color(value().id)} wrapMode="none">
                    {`⏸ ${value().id} mode`}
                    <Show when={dimensions().width >= 70}>
                      <span style={{ fg: theme.text.muted }}>
                        {` (${shortcut("agent.cycle", "shift+tab")} to cycle)`}
                      </span>
                    </Show>
                  </text>
                )}
              </Show>
              <Show when={local.permission.mode === "autoaccept"}>
                <text fg={theme.text.feedback.warning.base} wrapMode="none">
                  ⏵⏵ auto-accept on
                </text>
              </Show>
              <Show when={warning()}>
                {(value) => (
                  <text fg={theme.text.feedback.warning.base} wrapMode="none">
                    {value()}
                  </text>
                )}
              </Show>
              <Show when={host()}>{(context) => <Indicator context={context()} />}</Show>
            </box>
          </box>
        }
      >
        <Shortcuts />
      </Show>
    </box>
  )
}
