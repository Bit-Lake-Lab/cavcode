// The CavChat mark on the home screen (FORK.md §5, H16): its shape, when it shows, and its colours.
import "./lib/home"
import { expect, test } from "bun:test"
import { fits, mark, room, shade } from "../src/tui/mark"

test("the mark is a symmetric star of equal rows, centred on its middle column", () => {
  const width = mark[0]!.length
  expect(width % 2).toBe(1)
  expect(mark.length).toBeGreaterThanOrEqual(7)
  expect(mark.length).toBeLessThanOrEqual(9)
  const flip = (line: string) => Array.from(line).reverse().join("")
  const upside = (line: string) => line.replaceAll("▀", "x").replaceAll("▄", "▀").replaceAll("x", "▄")
  for (const [index, line] of mark.entries()) {
    expect(line.length).toBe(width)
    // Only half blocks, full blocks and spaces: they render in every terminal font.
    expect(line).toMatch(/^[ █▀▄]+$/)
    expect(flip(line)).toBe(line)
    expect(upside(mark[mark.length - 1 - index]!)).toBe(line)
  }
  expect(mark[0]![(width - 1) / 2]).not.toBe(" ")
})

test("the mark shows only when the terminal has room for it and the prompt", () => {
  expect(fits(120, 40)).toBe(true)
  expect(fits(room.width, room.height)).toBe(true)
  expect(fits(room.width - 1, 40)).toBe(false)
  expect(fits(120, room.height - 1)).toBe(false)
  expect(room.width).toBeGreaterThan(mark[0]!.length)
})

test("the colours run from violet to cyan, darker on a light background", () => {
  expect(shade(0, false)).toEqual([0x77, 0x08, 0xfc])
  expect(shade(1, false)).toEqual([0x05, 0xe9, 0xe3])
  expect(shade(0.5, false)).toEqual([0x05, 0x69, 0xff])
  expect(shade(1, true)[1]).toBeLessThan(shade(1, false)[1])
})
