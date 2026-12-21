// CavCode's look in the whole interface (FORK.md §5.1), rendered without a terminal: the welcome header, the prompt
// between two rules with its footer, a session transcript, the shortcuts, /context and the working line.
import "./lib/home"
import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { AccountStore } from "../src/account/store"
import { Brand } from "../src/brand"
import { Paths } from "../src/paths"
import { writeJson } from "../src/util/json-file"

// Upstream's app fixture, loaded by path: imported by name it would bring upstream's whole interface into this
// package's type check, where one of its files does not check (packages/tui's own check passes).
interface AppFixture extends AsyncDisposable {
  readonly ready: Promise<void>
  readonly mockInput: { typeText(text: string): Promise<void>; pressEnter(): void }
  waitForFrame(predicate: (frame: string) => boolean): Promise<string>
  renderOnce(): Promise<void>
  captureCharFrame(): string
}
const fixture = "../../packages/tui/test/fixture/"
const { createAppFixture } = (await import(fixture + "app")) as {
  createAppFixture(input: object): Promise<AppFixture>
}
const { json } = (await import(fixture + "tui-client")) as { json(body: unknown, init?: ResponseInit): Response }

// Signed in and with a model installed, so the first run asks nothing: no sign-in (that would start a real one and
// open the browser), no model runtime to start. And no call can reach our cloud.
process.env.CAVCODE_API_URL = "http://127.0.0.1:9"
writeJson(Paths.models, { updated: Date.now(), models: [{ id: "qwen3.5-9b" }] })
AccountStore.write({
  uid: "uid-look",
  email: "ana@example.com",
  idToken: "id-token",
  idTokenExpiresAt: Date.now() + 3_600_000,
  refreshToken: "refresh-token",
  sessionId: "session-look",
  apiKey: "test-key",
  signedInAt: Date.now(),
})

const width = 110
const height = 36
const directory = "/tmp/cavcode-look/app"
const location = { directory, project: { id: "proj_look", directory, canonical: directory } }
const model = { providerID: "cavs", id: "qwen3.5-9b" }
const tokens = { input: 18234, output: 1421, reasoning: 233, cache: { read: 12000, write: 0 } }
const session = {
  id: "ses_look",
  title: "Add a health check",
  projectID: "proj_look",
  location: { directory },
  agent: "build",
  model,
  cost: 0,
  tokens,
  time: { created: 1, updated: 2 },
}
const done: SessionMessageInfo[] = [
  { type: "user", id: "user-1", text: "Add a /health route to the server and a test for it", time: { created: 10 } },
  {
    type: "assistant",
    id: "a-1",
    agent: "build",
    model,
    finish: "stop",
    tokens,
    cost: 0,
    time: { created: 11, completed: 30 },
    content: [
      { type: "reasoning", text: "**Planning**\n\nFind the router first.", time: { created: 11, completed: 12 } },
      {
        type: "tool",
        id: "tool-1",
        name: "shell",
        time: { created: 13, completed: 14 },
        state: {
          status: "completed",
          input: { command: "bun test test/server.test.ts" },
          content: [{ type: "text", text: "3 pass\n0 fail" }],
          metadata: {},
        },
      },
      { type: "text", text: "I added `GET /health` in `src/server.ts`.\n\nAll 3 tests pass." },
    ],
  } as SessionMessageInfo,
]
const working = (now: number): SessionMessageInfo[] => [
  { type: "user", id: "user-2", text: "Refactor the router into modules", time: { created: now - 12_000 } },
  {
    type: "assistant",
    id: "a-2",
    agent: "build",
    model,
    tokens: { input: 1000, output: 1234, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0,
    time: { created: now - 11_000 },
    content: [{ type: "text", text: "Looking at the router first." }],
  } as SessionMessageInfo,
]

function server(messages?: SessionMessageInfo[], running = false) {
  return async (url: URL) => {
    if (url.pathname === "/api/agent")
      return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
    if (url.pathname === "/api/provider") return json({ location, data: [{ id: "cavs", name: "CAVS Mesh" }] })
    if (url.pathname === "/api/model")
      return json({
        location,
        data: [
          {
            ...model,
            name: "Qwen 3.5 9B",
            variants: [],
            cost: [],
            limit: { context: 32768, output: 8192 },
            time: { released: 0 },
          },
        ],
      })
    // CavCode's own calls (catalog, account, remote): nothing to say in these tests.
    if (url.pathname.startsWith("/api/rpc/")) return json({ output: null })
    if (!messages) return undefined
    if (url.pathname === "/api/session/active") return json({ data: running ? { [session.id]: {} } : {} })
    if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
    if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
    if (url.pathname === `/api/session/${session.id}/message`) return json({ data: messages.toReversed(), cursor: {} })
    if (/^\/api\/session\/[^/]+\/(inbox|permission)$/.test(url.pathname)) return json({ data: [] })
    return undefined
  }
}

const config = { animations: false, experimental: { "new-designs": true } } as never
const detailed = { animations: false, experimental: { "new-designs": true }, session: { verbosity: "high" } } as never
const rows = (frame: string) => frame.split("\n")
const row = (frame: string, text: string) => rows(frame).findIndex((line) => line.includes(text))

test("the home screen: the welcome header, the prompt between rules and a short footer", async () => {
  await using setup = await createAppFixture({ width, height, config, fetch: server() })
  await setup.ready
  const frame = await setup.waitForFrame((frame) => frame.includes("? for shortcuts") && frame.includes("Qwen 3.5 9B"))
  expect(frame).toContain(`CavCode v${Brand.version}`)
  expect(frame).toContain("Qwen 3.5 9B · ana@example.com")
  expect(rows(frame)[row(frame, "ana@example.com") + 1]).toContain("/tmp/")
  expect(frame).toContain("❯")
  // The rules above and below the prompt, and nothing of upstream's status bar.
  expect(rows(frame).filter((line) => line.includes("─".repeat(40))).length).toBe(2)
  expect(frame).not.toContain("ctrl+p")
  expect(frame).not.toContain("tab agents")

  // "?" in an empty prompt lists the shortcuts in place of the footer.
  await setup.mockInput.typeText("?")
  const shortcuts = await setup.waitForFrame(
    (frame) => frame.includes("for commands") && frame.includes("/context for tokens and context"),
  )
  expect(shortcuts).toContain("! for shell mode")
  expect(shortcuts).toContain("esc twice to interrupt")
  expect(shortcuts).toContain("/context for tokens and context")
  expect(shortcuts).not.toContain("? for shortcuts")
}, 60000)

test("a session: the header on top, marked messages and tools, the prompt right below the last answer", async () => {
  await using setup = await createAppFixture({
    width,
    height,
    config: detailed,
    args: { sessionID: session.id },
    fetch: server(done),
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("All 3 tests pass"))
  for (let i = 0; i < 10; i++) await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(row(frame, `CavCode v${Brand.version}`)).toBeLessThan(row(frame, "❯ Add a /health route"))
  expect(frame).toContain("▸ Thought: Planning")
  expect(frame).toContain("● $ bun test test/server.test.ts")
  expect(frame).toContain("✦ I added GET /health")
  expect(frame).toContain("Qwen 3.5 9B · ana@example.com")
  expect(frame).toContain(directory)
  // No per-turn footer (agent · model · time), no tabs, and the context warning in the footer instead of the tokens.
  expect(frame).not.toContain("Build · Qwen")
  expect(frame).not.toContain("Add a health check")
  expect(frame).toContain("3% context left · /compact")
  expect(frame).not.toContain("31.9K")
  // The prompt follows the transcript instead of waiting at the bottom of the screen.
  const answer = row(frame, "All 3 tests pass")
  const prompt = rows(frame).findIndex((line, index) => index > answer && line.trimStart().startsWith("❯"))
  expect(prompt - answer).toBeLessThanOrEqual(4)
  expect(prompt).toBeLessThan(height - 8)

  // /context shows the figures the footer leaves out.
  await setup.mockInput.typeText("/context")
  await setup.renderOnce()
  setup.mockInput.pressEnter()
  const context = await setup.waitForFrame((frame) => frame.includes("Context and tokens"))
  expect(context).toContain("Qwen 3.5 9B · 32.8k context window")
  expect(context).toContain("░ 97% used")
  expect(context).toContain("31.9k of 32.8k tokens")
  expect(context).toContain("12k read (40% of the prompt)")
  expect(context).toContain("nothing: the model runs on this computer")
  expect(context).toContain("/compact summarizes")
}, 60000)

test("a session at the default verbosity folds the tools into one row", async () => {
  await using setup = await createAppFixture({
    width,
    height,
    config,
    args: { sessionID: session.id },
    fetch: server(done),
  })
  await setup.ready
  const frame = await setup.waitForFrame((frame) => frame.includes("All 3 tests pass"))
  expect(frame).toContain("▸ 1 command, 1 thought")
  expect(frame).toContain("✦ I added GET /health")
}, 60000)

test("while the model works, the line above the prompt says for how long and how to stop it", async () => {
  await using setup = await createAppFixture({
    width,
    height,
    config,
    args: { sessionID: session.id },
    fetch: server(working(Date.now()), true),
  })
  await setup.ready
  const frame = await setup.waitForFrame((frame) => frame.includes("esc to interrupt"))
  expect(frame).toMatch(/[·✧✦✶] \w+… \(\d+s · ↓ 1\.2k tokens · esc to interrupt\)/)
  expect(row(frame, "esc to interrupt")).toBeLessThan(row(frame, "❯ Refactor") + 6)
}, 60000)
