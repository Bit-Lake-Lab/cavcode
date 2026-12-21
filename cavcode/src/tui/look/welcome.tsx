// The welcome header (FORK.md §5.1): the CavChat mark and three lines beside it, the way Claude Code opens.
//
//          ▗█▖
//         ▟▘ ▝▙
//     ▄▄▛▘┏━ ━┓▝▜▄▄     CavCode v0.2.15
//  ▗▄█▀▀         ▀▀█▄▖  Qwen 3.5 9B with high effort · ada@example.com
//     ▀▀▙▖┗━ ━┛▗▟▀▀     ~/code/project
//         ▜▖ ▗▛
//          ▝█▘
//
// It opens the home screen and stays at the top of every session's transcript.
import { createMemo, Show } from "solid-js"
import { Brand } from "../../brand"
import { account } from "../state"
import { MiniMark } from "./brand"
import { useData, useLocal, useLocation, useTerminalDimensions, useTheme, useTuiPaths } from "./upstream"

/** `~` for the home folder, as a shell prints it. */
export function homePath(directory: string, home: string) {
  if (!home) return directory
  if (directory === home) return "~"
  const prefix = home.endsWith("/") || home.endsWith("\\") ? home : `${home}${home.includes("\\") ? "\\" : "/"}`
  return directory.startsWith(prefix) ? `~${directory.slice(home.length)}` : directory
}

/** "Qwen 3.5 9B with high effort": the model and, when one is picked, its effort. */
export function modelLine(model: string | undefined, variant: string | undefined) {
  if (!model) return undefined
  return variant ? `${model} with ${variant} effort` : model
}

export function Welcome(props: { sessionID?: string }) {
  const theme = useTheme()
  const local = useLocal()
  const data = useData()
  const location = useLocation()
  const paths = useTuiPaths()
  const dimensions = useTerminalDimensions()
  const directory = createMemo(() => {
    const session = props.sessionID ? data.session.get(props.sessionID) : undefined
    return session?.location.directory ?? location.current?.directory ?? paths.cwd
  })
  // No model yet reads as such, never as upstream's "Connect a provider" (CavCode has one provider). Until the model
  // list is in, the line waits rather than calling the model unavailable.
  const model = createMemo(() => {
    if (!local.model.catalogReady) return undefined
    return local.model.current() ? local.model.parsed().model : null
  })
  const variant = createMemo(() => local.model.variant.current())
  const who = createMemo(() => account()?.email ?? account()?.name)
  // The mark needs 19 columns and a gap, and seven rows; a narrow or short terminal keeps only the text.
  const showMark = () => dimensions().width >= 50 && dimensions().height >= 20
  // Recreated whenever a line changes: the transcript lays out a row again only when it is new.
  const lines = createMemo(
    () => ({
      model: model(),
      variant: variant(),
      who: who() ?? "not signed in",
      directory: homePath(directory(), paths.home),
    }),
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  )
  return (
    <Show when={lines()} keyed>
      {(line) => (
        <box flexDirection="row" gap={2} flexShrink={0} paddingLeft={1}>
          <Show when={showMark()}>
            <MiniMark background={theme.background.base} />
          </Show>
          <box flexDirection="column" flexShrink={1} minWidth={0} justifyContent="center">
            <text fg={theme.text.base} wrapMode="none" truncate>
              <b>{Brand.name}</b>
              <span style={{ fg: theme.text.muted }}> v{Brand.version}</span>
            </text>
            <text fg={theme.text.muted} wrapMode="none" truncate>
              <Show when={line.model === null}>
                <span style={{ fg: theme.text.feedback.warning.base }}>No model yet · /download · </span>
              </Show>
              <Show when={modelLine(line.model ?? undefined, line.variant)}>{(text) => `${text()} · `}</Show>
              {line.who}
            </text>
            <text fg={theme.text.muted} wrapMode="none" truncate>
              {line.directory}
            </text>
          </box>
        </box>
      )}
    </Show>
  )
}
