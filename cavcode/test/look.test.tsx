// CavCode's look (FORK.md §5.1): the helpers behind the welcome header, the working line, the footer, /context and
// the transcript's marks, and the switch that leaves upstream's interface untouched with CAVCODE_LOCK=off.
import "./lib/home"
import { expect, test } from "bun:test"
import type { ModelInfo, SessionMessageInfo } from "@opencode/client"
import { resolve } from "../../packages/tui/src/config"
import { cavcodeLook } from "../src/hooks/look"
import { cavcodeTabs } from "../src/hooks/tabs"
import { miniMark } from "../src/tui/look/brand"
import { sessionStats, statsRows } from "../src/tui/look/context"
import { off, on } from "../src/tui/look"
import { contextWarning, elapsed, tokenCount } from "../src/tui/look/prompt"
import { toolIcon } from "../src/tui/look/transcript"
import { homePath, modelLine } from "../src/tui/look/welcome"

test("the look is on in CavCode, and off changes nothing in upstream's interface", () => {
  expect(cavcodeLook).toBe(on)
  expect(on.Home).toBeDefined()
  expect(off.Home).toBeUndefined()
  expect(off.hidden).toEqual({})
  expect(off.prompt.inner).toEqual({})
  expect(off.prompt.frame({ mode: () => "normal" })).toEqual({})
  expect(off.session.block).toEqual({})
  expect(off.session.flow).toEqual({})
  expect(off.session.turnFooter(() => false)).toEqual({})
  expect(off.session.toolIcon({ icon: "✓", complete: true })).toBeUndefined()
  for (const part of [off.prompt.Chevron, off.prompt.Working, off.prompt.Footer, off.session.Top, off.session.Bullet])
    expect((part as (props: never) => unknown)({} as never)).toBeNull()
})

test("session tabs are off unless the person turns them on", () => {
  const options = { terminalSuspend: true, environment: {} }
  expect(cavcodeTabs).toBe("off")
  expect(resolve({}, options).tabs.mode).toBe("off")
  expect(resolve({}, options).tabs.enabled).toBe(false)
  expect(resolve({ tabs: { enabled: true } }, options).tabs.mode).toBe("on")
  expect(resolve({ tabs: { mode: "auto" } }, options).tabs.mode).toBe("auto")
})

test("the small mark is three rows of the same width, symmetric left to right", () => {
  const width = miniMark[0]!.length
  for (const line of miniMark) {
    expect(line.length).toBe(width)
    expect(line).toMatch(/^[ █▀▄▌▐]+$/)
  }
  const flip = (line: string) =>
    Array.from(line)
      .reverse()
      .map((cell) => (cell === "▌" ? "▐" : cell === "▐" ? "▌" : cell))
      .join("")
  for (const line of miniMark) expect(flip(line)).toBe(line)
})

test("the welcome header shortens the home folder and names the effort", () => {
  expect(homePath("/Users/ana/work/app", "/Users/ana")).toBe("~/work/app")
  expect(homePath("/Users/ana", "/Users/ana")).toBe("~")
  expect(homePath("/Users/anabel/app", "/Users/ana")).toBe("/Users/anabel/app")
  expect(homePath("/srv/app", "")).toBe("/srv/app")
  expect(homePath("C:\\Users\\ana\\app", "C:\\Users\\ana")).toBe("~\\app")
  expect(modelLine("Qwen 3.5 9B", undefined)).toBe("Qwen 3.5 9B")
  expect(modelLine("Qwen 3.5 9B", "high")).toBe("Qwen 3.5 9B with high effort")
  expect(modelLine(undefined, "high")).toBeUndefined()
})

test("times and token counts read as in the working line", () => {
  expect(elapsed(400)).toBe("<1s")
  expect(elapsed(13_400)).toBe("13s")
  expect(elapsed(125_000)).toBe("2m 5s")
  expect(elapsed(3_725_000)).toBe("1h 2m")
  expect(tokenCount(950)).toBe("950")
  expect(tokenCount(1000)).toBe("1k")
  expect(tokenCount(1234)).toBe("1.2k")
  expect(tokenCount(31_900)).toBe("31.9k")
  expect(tokenCount(128_400)).toBe("128k")
  expect(tokenCount(1_250_000)).toBe("1.3M")
})

test("the footer warns only when the context is nearly full", () => {
  expect(contextWarning(undefined)).toBeUndefined()
  expect(contextWarning(74)).toBeUndefined()
  expect(contextWarning(75)).toBe("25% context left · /compact")
  expect(contextWarning(97)).toBe("3% context left · /compact")
  expect(contextWarning(104)).toBe("0% context left · /compact")
})

test("tool rows: a dot once done, the disclosure triangles of thoughts kept", () => {
  expect(toolIcon({ icon: "✓", complete: true })).toBe("●")
  expect(toolIcon({ icon: "✗", failed: true, complete: undefined })).toBe("●")
  expect(toolIcon({ icon: "→", complete: undefined })).toBeUndefined()
  expect(toolIcon({ icon: "+", complete: true })).toBe("▸")
  expect(toolIcon({ icon: "-", complete: true })).toBe("▾")
  expect(toolIcon({ icon: "−", complete: undefined })).toBe("▾")
})

const model = { providerID: "cavs", id: "qwen3.5-9b" }
const models = [
  { id: "qwen3.5-9b", providerID: "cavs", name: "Qwen 3.5 9B", limit: { context: 32768, output: 8192 } },
] as unknown as ModelInfo[]
const assistant = (id: string, created: number, completed: number, tokens: object) =>
  ({
    type: "assistant",
    id,
    agent: "build",
    model,
    finish: "stop",
    cost: 0,
    tokens: { reasoning: 0, cache: { read: 0, write: 0 }, ...tokens },
    time: { created, completed },
    content: [{ type: "text", text: "Done." }],
  }) as unknown as SessionMessageInfo

test("/context adds up the session and says what the model's context holds", () => {
  const messages = [
    { type: "user", id: "u1", text: "one", time: { created: 1_000 } },
    assistant("a1", 1_000, 4_000, { input: 8_000, output: 600, cache: { read: 0, write: 0 } }),
    { type: "user", id: "u2", text: "two", time: { created: 5_000 } },
    assistant("a2", 5_000, 15_000, { input: 2_000, output: 400, reasoning: 120, cache: { read: 8_000, write: 0 } }),
  ] as SessionMessageInfo[]
  const stats = sessionStats(messages, models, 0)
  expect(stats).toMatchObject({
    model: "Qwen 3.5 9B",
    window: 32768,
    input: 10_000,
    output: 1_000,
    reasoning: 120,
    cacheRead: 8_000,
    cacheHit: 44,
    turns: 2,
    working: 13_000,
    cost: 0,
  })
  expect(stats.used).toBeGreaterThan(0)
  expect(stats.percent).toBeGreaterThan(0)
  const rows = Object.fromEntries(statsRows(stats))
  expect(rows).toMatchObject({
    "In context": `${tokenCount(stats.used!)} of 32.8k tokens`,
    Input: "10k tokens",
    Output: "1k tokens",
    Reasoning: "120 tokens",
    Cache: "8k read (44% of the prompt)",
    Turns: "2",
    "Working time": "13s",
    Cost: "nothing: the model runs on this computer",
  })
})

test("/context of a session with no answer yet", () => {
  const stats = sessionStats(
    [{ type: "user", id: "u1", text: "hi", time: { created: 1 } }] as SessionMessageInfo[],
    [],
    0,
  )
  expect(stats).toMatchObject({ model: undefined, input: 0, output: 0, turns: 1, working: 0 })
  expect(statsRows(stats).map(([name]) => name)).toEqual(["Input", "Output", "Turns", "Cost"])
})
