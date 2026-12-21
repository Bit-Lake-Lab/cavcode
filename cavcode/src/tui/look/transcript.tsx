// The session transcript in CavCode's look (FORK.md §5.1), after Claude Code: the welcome header above the first
// message, the person's messages behind a chevron, each answer behind the brand's star, and each tool behind a dot
// coloured by how it went. The line under every turn (agent · model · time) is gone unless the turn was interrupted;
// /context has the figures.
import { type BoxRenderable, RGBA, ScrollBoxRenderable } from "@opentui/core"
import { Show } from "solid-js"
import { accent } from "./brand"
import { useData, useRoute, useTheme } from "./upstream"
import { Welcome } from "./welcome"

/** A transcript row, as far as the header needs it. */
export type Row = { type: string; messageID?: string }

/**
 * The welcome header, at the top of the session's first message. It lives inside that message's row: upstream reads
 * the transcript's rows as the scroll box's children, one for one, so nothing else may sit among them. It shows only
 * once the history is loaded from its beginning.
 */
export function SessionTop(props: { row: Row }) {
  const route = useRoute()
  const data = useData()
  const first = () => {
    const sessionID = route.data.type === "session" ? route.data.sessionID : undefined
    if (!sessionID || props.row.type !== "message" || data.session.message.more(sessionID)) return undefined
    return data.session.message.list(sessionID)[0]?.id === props.row.messageID ? sessionID : undefined
  }
  return (
    <Show when={first()} keyed>
      {(sessionID) => (
        <box flexShrink={0} paddingBottom={1}>
          <Welcome sessionID={sessionID} />
        </box>
      )}
    </Show>
  )
}

/** Props for the person's message: no coloured bar, the chevron takes its place. */
export const userOuter = { border: false }

/** Props for the box with the text: one line of padding less above and below. */
export const userInner = { paddingTop: 0, paddingBottom: 0, paddingLeft: 3 }

export function UserChevron() {
  const theme = useTheme()
  return (
    <box position="absolute" left={1} top={0} width={1} height={1} zIndex={1}>
      <text fg={theme.text.muted} selectable={false}>
        ❯
      </text>
    </box>
  )
}

/** The star before each answer. */
export function Bullet() {
  const theme = useTheme()
  return (
    <box position="absolute" left={1} top={0} width={1} height={1}>
      <text fg={accent(theme.background.base)} selectable={false}>
        ✦
      </text>
    </box>
  )
}

/** Props for an inline tool row: its dot in the same column as the answers' star. */
export const toolRow = { paddingLeft: 1 }

/** Rows that open and close (thoughts, summaries) keep a disclosure triangle instead of a dot. */
const disclosure: Record<string, string> = { "+": "▸", "-": "▾", "−": "▾" }

/** The dot of a tool row: green once it worked, red when it failed, the row's own colour while it runs. */
export function toolIcon(input: { icon: string; failed?: boolean; complete: unknown }) {
  const triangle = disclosure[input.icon]
  if (triangle) return triangle
  return input.failed || input.complete ? "●" : undefined
}

export function useToolIconColor() {
  const theme = useTheme()
  return (input: { icon: string; failed?: boolean; denied?: boolean; complete: unknown; color?: RGBA }) => {
    if (disclosure[input.icon]) return input.color
    if (input.denied) return theme.text.muted
    if (input.failed) return theme.text.feedback.error.base
    if (input.complete) return theme.text.feedback.success.base
    return input.color
  }
}

/** Props for a tool shown as a block (a command, an edit): no panel, the dot marks it. */
export const block = {
  border: false,
  paddingTop: 0,
  paddingBottom: 0,
  paddingLeft: 3,
  paddingRight: 0,
  gap: 0,
  backgroundColor: RGBA.fromInts(0, 0, 0, 0),
}

/** The dot before a block tool's title, coloured as an inline tool's. */
export function BlockMarks(props: { part?: { state: { status: string } }; error?: string }) {
  const theme = useTheme()
  const color = () => {
    const status = props.part?.state.status
    if (props.error || status === "error") return theme.text.feedback.error.base
    if (status === "completed") return theme.text.feedback.success.base
    return theme.text.muted
  }
  return (
    <>
      <box position="absolute" left={1} top={0} width={1} height={1}>
        <text fg={color()} selectable={false}>
          ●
        </text>
      </box>
    </>
  )
}

/**
 * Keeps the transcript as tall as its rows, so the prompt follows the last message until the screen is full: the
 * scroll box always takes all the room it is given, so its wrapper gets the content's height as its largest.
 */
function fit(wrapper: BoxRenderable, tries = 10) {
  if (wrapper.isDestroyed) return
  const scroll = wrapper.getChildren().find((child) => child instanceof ScrollBoxRenderable)
  if (!(scroll instanceof ScrollBoxRenderable)) {
    if (tries > 0) setTimeout(() => fit(wrapper, tries - 1), 16)
    return
  }
  const resize = () => {
    if (wrapper.isDestroyed || scroll.isDestroyed) return scroll.content.off("resize", resize)
    wrapper.maxHeight = Math.max(1, Math.ceil(scroll.content.height))
  }
  scroll.content.on("resize", resize)
  resize()
}

/** Props for the transcript's wrapper: no more room than its rows need (see `fit`). */
export const flow = {
  flexGrow: 0,
  flexShrink: 1,
  ref: (wrapper: BoxRenderable) => queueMicrotask(() => fit(wrapper)),
}

/** Below the prompt, the room the transcript does not fill yet. */
export function Spacer() {
  return <box flexGrow={1} minHeight={0} />
}

/** Props for the line under a turn: shown only when the turn was interrupted. */
export function turnFooter(interrupted: () => boolean) {
  return {
    get visible() {
      return interrupted()
    },
  }
}
