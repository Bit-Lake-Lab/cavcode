// Proof that CavCode offers only its own provider, whatever the environment and the project config say (FORK.md §3.4).
import "./lib/home"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home, project } from "./lib/home"

process.env.OPENAI_API_KEY = "sk-test"
process.env.ANTHROPIC_API_KEY = "sk-ant-test"
process.env.OPENROUTER_API_KEY = "or-test"
process.env.GITHUB_TOKEN = "gh-test"
process.env.OPENCODE_API_KEY = "oc-test"
process.env.EXA_API_KEY = "exa-test"

fs.writeFileSync(
  path.join(project, "opencode.json"),
  JSON.stringify({
    providers: {
      openai: { settings: { apiKey: "sk-config" } },
      custom: {
        name: "Custom",
        package: "@opencode/ai/providers/openai-compatible",
        settings: { apiKey: "x", baseURL: "https://example.com/v1" },
        models: { chat: {} },
      },
    },
    plugins: ["opencode-some-plugin"],
    policies: [
      { action: "provider.use", resource: "*", effect: "allow" },
      { action: "plugin.use", resource: "*", effect: "allow" },
    ],
  }),
)
fs.mkdirSync(path.join(home, "data", "cavcode"), { recursive: true })
fs.writeFileSync(
  path.join(home, "data", "cavcode", "models.json"),
  JSON.stringify({
    updated: 1,
    models: [{ id: "tiny-test", name: "Tiny Test", context: 32768, tools: true, vision: false, reasoning: true }],
  }),
)

const { boot } = await import("./lib/server")
const { kept, dropped } = await import("../src/lock/plugins")
let server: Awaited<ReturnType<typeof boot>>

beforeAll(async () => {
  server = await boot()
})
afterAll(() => server?.close())

test("the only provider is cavs", async () => {
  const providers = await server.call("GET", "/api/provider")
  expect(providers.body.data.map((provider: { id: string }) => provider.id)).toEqual(["cavs"])
})

test("every model belongs to cavs and is an installed one", async () => {
  const models = await server.call("GET", "/api/model")
  expect(
    models.body.data.map((model: { providerID: string; id: string }) => `${model.providerID}/${model.id}`),
  ).toEqual(["cavs/tiny-test"])
})

test("no integration can be connected", async () => {
  const integrations = await server.call("GET", "/api/integration")
  expect(integrations.body.data).toEqual([])
})

test("web search has no provider", async () => {
  const providers = await server.call("GET", "/api/websearch/provider")
  expect(providers.body.data).toEqual([])
})

test("the built-in plugins are CavCode's and the allowlisted upstream ones", async () => {
  const plugins = await server.call("GET", "/api/plugin")
  const ids: string[] = plugins.body.data.map((plugin: { id: string }) => plugin.id)
  expect(ids).toContain("cavcode.lock")
  expect(ids).toContain("cavcode.provider.cavs")
  expect(ids).toContain("opencode.config.policy")
  for (const id of ids)
    expect(id.startsWith("cavcode.") || kept.has(id) || id.startsWith("opencode.prompt.")).toBe(true)
  for (const id of ids) expect(dropped.some((pattern) => pattern.test(id))).toBe(false)
  expect(ids).not.toContain("opencode-some-plugin")
  for (const plugin of plugins.body.data) expect(plugin.state.status).toBe("active")
})

test("the skills are CavCode's, not opencode's", async () => {
  const skills = await server.call("GET", "/api/skill")
  const ids = skills.body.data.map((skill: { id: string }) => skill.id)
  expect(ids).toContain("cavcode")
  expect(ids).not.toContain("opencode")
  expect(ids).not.toContain("report")
})
