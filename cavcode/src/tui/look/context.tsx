// /context (also /tokens and /cost, registered by plugin.tsx): the figures the footer no longer shows (FORK.md §5.1) — how full the model's
// context is, the session's tokens, the cache, the time spent and the speed of the last answer.
import type { ModelInfo, SessionMessageInfo } from "@opencode/client"
import { Plugin } from "@opencode/plugin/tui"
import { SessionTurn } from "@opencode/util/session-turn"
import { For, Show } from "solid-js"
import { gradient } from "./brand"
import { elapsed, tokenCount } from "./prompt"
import { contextUsage } from "./upstream"

export interface SessionStats {
  readonly model?: string
  /** The model's context window, in tokens. */
  readonly window?: number
  /** Tokens the last request used, and their share of the window. */
  readonly used?: number
  readonly percent?: number
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cacheHit?: number
  readonly turns: number
  /** Milliseconds the model spent answering, over the whole session. */
  readonly working: number
  /** Output tokens per second of the last answer. */
  readonly speed?: number
  readonly cost: number
}

/** Adds up a session's messages. */
export function sessionStats(
  messages: readonly SessionMessageInfo[],
  models: readonly ModelInfo[] | undefined,
  cost: number,
  boundary?: string,
): SessionStats {
  let input = 0
  let output = 0
  let reasoning = 0
  let cacheRead = 0
  let cacheWrite = 0
  let working = 0
  let turns = 0
  let last: Extract<SessionMessageInfo, { type: "assistant" }> | undefined
  for (const message of messages) {
    if (message.type === "user") turns++
    if (message.type !== "assistant") continue
    last = message
    const tokens = message.tokens
    if (tokens) {
      input += Math.max(0, tokens.input)
      output += Math.max(0, tokens.output)
      reasoning += Math.max(0, tokens.reasoning)
      cacheRead += Math.max(0, tokens.cache.read)
      cacheWrite += Math.max(0, tokens.cache.write)
    }
    if (message.time.completed !== undefined) working += Math.max(0, message.time.completed - message.time.created)
  }
  const usage = contextUsage(messages, models, boundary)
  const info = last && models?.find((model) => model.providerID === last.model.providerID && model.id === last.model.id)
  const prompt = input + cacheRead + cacheWrite
  return {
    model: info?.name ?? (last ? last.model.id : undefined),
    window: info?.limit.context || undefined,
    used: usage?.tokens,
    percent: usage?.percent,
    input,
    output,
    reasoning,
    cacheRead,
    cacheWrite,
    cacheHit: prompt > 0 && cacheRead + cacheWrite > 0 ? Math.round((cacheRead / prompt) * 100) : undefined,
    turns,
    working,
    speed: last ? SessionTurn.tokensPerSecond(messages, last) : undefined,
    cost,
  }
}

/** The rows of the table, label and value. */
export function statsRows(stats: SessionStats): [string, string][] {
  const rows: [string, string][] = []
  if (stats.used !== undefined)
    rows.push([
      "In context",
      `${tokenCount(stats.used)}${stats.window ? ` of ${tokenCount(stats.window)}` : ""} tokens`,
    ])
  rows.push(["Input", `${tokenCount(stats.input)} tokens`], ["Output", `${tokenCount(stats.output)} tokens`])
  if (stats.reasoning > 0) rows.push(["Reasoning", `${tokenCount(stats.reasoning)} tokens`])
  if (stats.cacheRead + stats.cacheWrite > 0)
    rows.push([
      "Cache",
      `${tokenCount(stats.cacheRead)} read${stats.cacheHit === undefined ? "" : ` (${stats.cacheHit}% of the prompt)`}`,
    ])
  rows.push(["Turns", `${stats.turns}`])
  if (stats.working > 0) rows.push(["Working time", elapsed(stats.working)])
  if (stats.speed !== undefined) rows.push(["Last answer", `${stats.speed.toFixed(1)} tokens/s`])
  rows.push(["Cost", stats.cost > 0 ? `$${stats.cost.toFixed(4)}` : "nothing: the model runs on this computer"])
  return rows
}

const BAR = 24

function ContextDialog(props: { context: Plugin.Context; sessionID?: string }) {
  const theme = props.context.theme
  const stats = () => {
    if (!props.sessionID) return undefined
    const session = props.context.data.session.get(props.sessionID)
    if (!session) return undefined
    return sessionStats(
      props.context.data.session.message.list(props.sessionID),
      props.context.data.location.model.list(session.location),
      props.context.data.session.cost(props.sessionID),
      session.revert?.messageID,
    )
  }
  const filled = (value: SessionStats) => Math.round(((value.percent ?? 0) / 100) * BAR)
  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text.base}>
          <b>Context and tokens</b>
        </text>
        <text fg={theme.text.muted}>esc</text>
      </box>
      <Show
        when={stats()}
        fallback={<text fg={theme.text.muted}>Nothing yet: the figures start with the first answer of a session.</text>}
      >
        {(value) => (
          <>
            <box flexDirection="column">
              <text fg={theme.text.muted} wrapMode="none" truncate>
                <span style={{ fg: theme.text.base }}>{value().model ?? "No model yet"}</span>
                <Show when={value().window}>{(window) => ` · ${tokenCount(window())} context window`}</Show>
              </text>
              <Show when={value().used !== undefined}>
                <box flexDirection="row" gap={1}>
                  <box flexDirection="row" flexShrink={0}>
                    <For each={Array.from({ length: BAR }, (_, index) => index)}>
                      {(index) => (
                        <text
                          fg={
                            index < filled(value())
                              ? gradient(index / (BAR - 1), theme.background.base)
                              : theme.border.base
                          }
                          selectable={false}
                        >
                          {index < filled(value()) ? "█" : "░"}
                        </text>
                      )}
                    </For>
                  </box>
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    {value().percent === undefined
                      ? `${tokenCount(value().used ?? 0)} tokens`
                      : `${value().percent}% used`}
                  </text>
                </box>
              </Show>
            </box>
            <box flexDirection="column">
              <For each={statsRows(value())}>
                {([label, text]) => (
                  <box flexDirection="row">
                    <text fg={theme.text.muted} width={16} flexShrink={0}>
                      {label}
                    </text>
                    <text fg={theme.text.base} wrapMode="word">
                      {text}
                    </text>
                  </box>
                )}
              </For>
            </box>
            <Show when={(value().percent ?? 0) >= 75}>
              <text fg={theme.text.feedback.warning.base}>
                The context is nearly full: /compact summarizes the session so far and frees it.
              </text>
            </Show>
          </>
        )}
      </Show>
    </box>
  )
}

export function showContext(context: Plugin.Context) {
  const route = context.ui.router.current()
  const sessionID = route.type === "session" ? route.sessionID : undefined
  context.ui.dialog.show(() => <ContextDialog context={context} sessionID={sessionID} />)
}
