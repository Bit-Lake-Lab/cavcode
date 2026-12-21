// The checks both CavChat marks share (the large one of src/tui/mark.tsx and the welcome header's of
// src/tui/look/brand.tsx): the same characters, the same symmetry, the focus frame around the centre row.
import { expect } from "bun:test"

const sideways: Record<string, string> = {
  "▘": "▝",
  "▝": "▘",
  "▖": "▗",
  "▗": "▖",
  "▌": "▐",
  "▐": "▌",
  "▛": "▜",
  "▜": "▛",
  "▙": "▟",
  "▟": "▙",
  "┏": "┓",
  "┓": "┏",
  "┗": "┛",
  "┛": "┗",
}
const upsideDown: Record<string, string> = {
  "▘": "▖",
  "▖": "▘",
  "▝": "▗",
  "▗": "▝",
  "▀": "▄",
  "▄": "▀",
  "▛": "▙",
  "▙": "▛",
  "▜": "▟",
  "▟": "▜",
  "┏": "┗",
  "┗": "┏",
  "┓": "┛",
  "┛": "┓",
}

/** The line seen in a mirror. */
export function mirrored(line: string) {
  return Array.from(line)
    .reverse()
    .map((cell) => sideways[cell] ?? cell)
    .join("")
}

/** The line upside down. */
export function flipped(line: string) {
  return Array.from(line)
    .map((cell) => upsideDown[cell] ?? cell)
    .join("")
}

/**
 * A star of equal odd-width rows, symmetric left to right and top to bottom, with a tip on the middle column and the
 * frame around the centre. The centre row alone is not symmetric top to bottom: in half-row blocks a sharp side point
 * cannot sit on the centre line, so both side points are drawn in the row's lower half.
 */
export function expectStar(mark: readonly string[]) {
  const width = mark[0]!.length
  expect(width % 2).toBe(1)
  expect(mark.length % 2).toBe(1)
  const middle = (mark.length - 1) / 2
  for (const [index, line] of mark.entries()) {
    expect(line.length).toBe(width)
    // Block elements and heavy box corners only: one column each, never an emoji or a wide character.
    expect(line).toMatch(/^[ █▀▄▌▐▖▗▘▝▙▛▜▟━┏┓┗┛]+$/)
    expect(mirrored(line)).toBe(line)
    if (index !== middle) expect(flipped(mark[mark.length - 1 - index]!)).toBe(line)
  }
  expect(mark[0]![(width - 1) / 2]).not.toBe(" ")
  expect(mark[middle]![0]).not.toBe(" ")
  expect(mark[middle - 1]).toContain("┏")
  expect(mark[middle + 1]).toContain("┛")
  // The frame is open in the middle of each side, like the brand's focus frame.
  expect(mark[middle - 1]![(width - 1) / 2]).toBe(" ")
}
