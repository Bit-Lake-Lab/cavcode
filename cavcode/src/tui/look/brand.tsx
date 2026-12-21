// The pieces of CavCode's look that carry the brand (FORK.md §5.1): the small CavChat mark of the welcome header, its
// violet → blue → cyan gradient, and the accent taken from it for the prompt's chevron, the answers' star and the
// working line.
import { RGBA } from "@opentui/core"
import { For } from "solid-js"
import { shade } from "../mark"

/**
 * The CavChat mark in seven rows, the shape of `../mark.tsx` drawn smaller: four curved blades, steep beside the
 * vertical axis and sweeping out to sharp side points, in quadrant blocks, and the focus frame in heavy box corners.
 */
export const miniMark = [
  "        ▗█▖        ",
  "       ▟▘ ▝▙       ",
  "   ▄▄▛▘┏━ ━┓▝▜▄▄   ",
  "▗▄█▀▀         ▀▀█▄▖",
  "   ▀▀▙▖┗━ ━┛▗▟▀▀   ",
  "       ▜▖ ▗▛       ",
  "        ▝█▘        ",
]

/** True on a light background, where the gradient is drawn darker. */
export function isLight(background: RGBA) {
  return 0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b > 0.5
}

/** The gradient at `t` (0 = violet, 1 = cyan) as a colour. */
export function gradient(t: number, background: RGBA) {
  return RGBA.fromInts(...shade(Math.min(1, Math.max(0, t)), isLight(background)))
}

/** The accent: the blue in the middle of the gradient, a little toward cyan so it reads on dark backgrounds. */
export function accent(background: RGBA) {
  return gradient(0.62, background)
}

export function MiniMark(props: { background: RGBA }) {
  const last = miniMark[0]!.length - 1
  return (
    <box flexDirection="column" flexShrink={0}>
      <For each={miniMark}>
        {(line) => (
          <box flexDirection="row">
            {Array.from(line).map((char, column) => (
              <text fg={gradient(column / last, props.background)} selectable={false}>
                {char}
              </text>
            ))}
          </box>
        )}
      </For>
    </box>
  )
}

/** A text drawn across the gradient, one colour per character. */
export function GradientText(props: { text: string; background: RGBA; from?: number; to?: number; bold?: boolean }) {
  const from = () => props.from ?? 0
  const to = () => props.to ?? 1
  return (
    <box flexDirection="row" flexShrink={0}>
      {Array.from(props.text).map((char, index, all) => (
        <text
          fg={gradient(from() + ((to() - from()) * index) / Math.max(1, all.length - 1), props.background)}
          attributes={props.bold ? 1 : undefined}
          selectable={false}
        >
          {char}
        </text>
      ))}
    </box>
  )
}
