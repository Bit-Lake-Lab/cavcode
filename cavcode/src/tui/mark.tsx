// The CavChat mark above the CavCode wordmark (FORK.md §5, hook H16), the brand's "focus star" (cavchat-cloud
// brand/): four curved blades, steep beside the vertical axis and sweeping out to sharp side points, drawn in quadrant
// blocks, around the focus frame, drawn in heavy box corners, and coloured across with the mark's violet → blue → cyan
// gradient. The welcome header draws the same shape smaller (`look/brand.tsx`). It is left out when the terminal is too
// small to show it whole.
import { RGBA } from "@opentui/core"
import { For, Show } from "solid-js"

export const mark = [
  "           ▗█▖           ",
  "          ▟▘ ▝▙          ",
  "        ▗▟▘   ▝▙▖        ",
  "   ▄▄▄▛▀ ┏━━ ━━┓ ▀▜▄▄▄   ",
  "▗▄▄█▀▀             ▀▀█▄▄▖",
  "   ▀▀▀▙▄ ┗━━ ━━┛ ▄▟▀▀▀   ",
  "        ▝▜▖   ▗▛▘        ",
  "          ▜▖ ▗▛          ",
  "           ▝█▘           ",
]

/** The smallest terminal that shows the mark, the wordmark and the prompt without squeezing them. */
export const room = { width: mark[0]!.length + 6, height: 32 }

export function fits(width: number, height: number) {
  return width >= room.width && height >= room.height
}

// The colours of the mark from left to right (cavchat/media/logo-mark.png).
const stops: readonly (readonly [number, number, number, number])[] = [
  [0, 0x77, 0x08, 0xfc],
  [0.3, 0x24, 0x2c, 0xfd],
  [0.5, 0x05, 0x69, 0xff],
  [0.7, 0x05, 0xac, 0xf9],
  [1, 0x05, 0xe9, 0xe3],
]

/** The gradient at `t` (0 = left, 1 = right); darker on a light background, where the cyan end would fade. */
export function shade(t: number, light: boolean): [number, number, number] {
  const right = stops.findIndex(([at]) => at >= t)
  const [a, b] = right <= 0 ? [stops[0]!, stops[0]!] : [stops[right - 1]!, stops[right]!]
  const mix = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0])
  const channel = (index: 1 | 2 | 3) => Math.round((a[index] + (b[index] - a[index]) * mix) * (light ? 0.75 : 1))
  return [channel(1), channel(2), channel(3)]
}

export function Mark(props: { width: number; height: number; background: RGBA }) {
  const light = () => {
    const { r, g, b } = props.background
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5
  }
  const last = mark[0]!.length - 1
  return (
    <Show when={fits(props.width, props.height)}>
      <box flexDirection="column" alignItems="center" paddingBottom={1}>
        <For each={mark}>
          {(line) => (
            <box flexDirection="row">
              {Array.from(line).map((char, column) => (
                <text fg={RGBA.fromInts(...shade(column / last, light()))} selectable={false}>
                  {char}
                </text>
              ))}
            </box>
          )}
        </For>
      </box>
    </Show>
  )
}
