// The CavChat mark on the home screen (FORK.md §5, H16): its shape, when it shows, and its colours.
import "./lib/home"
import { expect, test } from "bun:test"
import { fits, mark, room, shade } from "../src/tui/mark"
import { expectStar } from "./lib/mark"

test("the mark is the focus star: symmetric both ways, the frame around its centre", () => {
  expect(mark.length).toBeGreaterThanOrEqual(7)
  expect(mark.length).toBeLessThanOrEqual(9)
  expectStar(mark)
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
