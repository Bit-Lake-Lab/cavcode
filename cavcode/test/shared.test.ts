// The runtime shared with CavChat (cavchat-cloud docs/MODELS.md §3, §4), against the fake runtime run as a program:
// the API-level rule when another app's runtime already runs, and the events that keep CavCode's model list in step
// with downloads and removals made by any client.
import "./lib/home"
import { afterAll, beforeEach, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { home } from "./lib/home"

const fake = path.join(import.meta.dir, "fake", "mesh.ts")
const wrapper = path.join(home, "cavs-mesh")
fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 })
process.env.CAVCODE_MESH_BIN = wrapper
process.env.FAKE_MESH_PULL_STEP_MS = "150"

const { Mesh, Tuning } = await import("../src/mesh/ensure")
const { MeshClient } = await import("../src/mesh/client")
const { MeshEvents, Tuning: EventTuning } = await import("../src/mesh/events")
const { Paths } = await import("../src/paths")
// The fake runtime CavCode starts here serves API level 1, the level the shared store needs, with model sources, and
// reports the pinned version.
Tuning.api = 1
Tuning.features = ["sources"]
Tuning.upgradeRetryMs = 1_500
EventTuning.stateCheckMs = 100

/** Another app's runtime on the shared folder (CavChat's, or an older CavCode's). */
async function other(env: Record<string, string>) {
  const child = Bun.spawn(
    [
      process.execPath,
      fake,
      "serve",
      "--state-file",
      Paths.runtimeState,
      "--data-dir",
      Paths.runtime,
      "--api-token",
      "other-token",
      "--idle-exit",
      "0",
    ],
    { env: { ...process.env, ...env }, stdout: "pipe", stderr: "inherit" },
  )
  const reader = child.stdout.getReader()
  const { value } = await reader.read()
  reader.releaseLock()
  const ready = JSON.parse(new TextDecoder().decode(value).split("\n")[0]!)
  return { pid: child.pid, url: ready.url as string, version: ready.version as string, kill: () => child.kill() }
}

const raw = async (method: string, route: string, body?: unknown) => {
  const endpoint = (await Mesh.current())!
  const response = await fetch(`${endpoint.url}${route}`, {
    method,
    headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return response.status === 204 ? null : response.text()
}

const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(50)
  }
  throw new Error(`timed out waiting for ${what}`)
}

beforeEach(async () => {
  await Mesh.stop()
  fs.rmSync(Paths.runtimeState, { force: true })
})
afterAll(async () => {
  await Mesh.stop()
})

test("idle means no download, no model loading and no work in progress", () => {
  expect(Mesh.isIdle({ pulls: [], loading: null, streams: 0 })).toBe(true)
  expect(Mesh.isIdle({ pulls: [], loading: null })).toBe(true)
  expect(Mesh.isIdle({ pulls: [{ model: "m" }], loading: null, streams: 0 })).toBe(false)
  expect(Mesh.isIdle({ pulls: [], loading: "qwen3.5-4b", streams: 0 })).toBe(false)
  expect(Mesh.isIdle({ pulls: [], loading: null, streams: 1 })).toBe(false)
})

test("versions compare as semver; one that does not parse is never older", () => {
  expect(Mesh.olderVersion("0.8.1", "0.9.0")).toBe(true)
  expect(Mesh.olderVersion("v0.8.1", "0.9.0")).toBe(true)
  expect(Mesh.olderVersion("0.9.0", "0.10.0")).toBe(true)
  expect(Mesh.olderVersion("0.9.0", "0.9.0")).toBe(false)
  expect(Mesh.olderVersion("0.10.0", "0.9.0")).toBe(false)
  expect(Mesh.olderVersion("0.9.0+build.7", "0.9.0")).toBe(false)
  // A pre-release comes before its release; numeric identifiers compare as numbers.
  expect(Mesh.olderVersion("0.9.0-rc.1", "0.9.0")).toBe(true)
  expect(Mesh.olderVersion("0.9.0", "0.9.0-rc.1")).toBe(false)
  expect(Mesh.olderVersion("0.9.0-rc.2", "0.9.0-rc.10")).toBe(true)
  for (const version of ["dev", "", "0.9", undefined]) expect(Mesh.olderVersion(version, "0.9.0")).toBe(false)
  expect(Mesh.olderVersion("0.8.1", "unknown")).toBe(false)
  // The rule: level first, then features, then the version, only at the pinned level with every feature.
  expect(Mesh.older({ api: 1, features: ["sources"], version: "0.0.1" })).toBe(true)
  expect(Mesh.older({ api: 1, features: ["sources"], version: Tuning.version })).toBe(false)
  expect(Mesh.older({ api: 2, features: [], version: "0.0.1" })).toBe(false)
})

test("a runtime with CavCode's level and features is used when its version is the same, newer or unreadable", async () => {
  for (const version of [Tuning.version, "99.0.0", "dev-build"]) {
    const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_VERSION: version })
    expect((await Mesh.ensure()).pid).toBe(runtime.pid)
    runtime.kill()
    await until(async () => !(await fetch(`${runtime.url}/health`).catch(() => undefined))?.ok, "it to stop")
    fs.rmSync(Paths.runtimeState, { force: true })
  }
})

test("an idle runtime with an older engine version is replaced by CavCode's own", async () => {
  const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_VERSION: "0.0.1" })
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).not.toBe(runtime.pid)
  expect(endpoint.version).toBe(Tuning.version)
  await until(async () => !(await fetch(`${runtime.url}/health`).catch(() => undefined))?.ok, "the old runtime to stop")
})

test("a busy runtime with an older engine version is used as it is, and replaced once it is idle", async () => {
  const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_VERSION: "0.0.1", FAKE_MESH_BUSY: "1" })
  expect((await Mesh.ensure()).pid).toBe(runtime.pid)
  await fetch(`${runtime.url}/_fake/busy`, { method: "POST", body: JSON.stringify({ busy: false }) })
  // Checked again on the next attach once the retry delay has passed.
  expect((await Mesh.ensure()).pid).toBe(runtime.pid)
  await Bun.sleep(Tuning.upgradeRetryMs + 50)
  const replaced = await Mesh.ensure()
  expect(replaced.pid).not.toBe(runtime.pid)
  expect(replaced.version).toBe(Tuning.version)
})

test("a newer runtime is never downgraded", async () => {
  const runtime = await other({ FAKE_MESH_API: "2", FAKE_MESH_VERSION: "9.9.9" })
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).toBe(runtime.pid)
  expect(endpoint.api).toBe(2)
  runtime.kill()
})

test("an older idle runtime is replaced by CavCode's own", async () => {
  const runtime = await other({ FAKE_MESH_API: "0", FAKE_MESH_VERSION: "0.5.0" })
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).not.toBe(runtime.pid)
  expect(endpoint.api).toBe(1)
  await until(async () => !(await fetch(`${runtime.url}/health`).catch(() => undefined))?.ok, "the old runtime to stop")
})

test("an older busy runtime is used as it is, and replaced once it is idle", async () => {
  const runtime = await other({ FAKE_MESH_API: "0", FAKE_MESH_VERSION: "0.5.0" })
  // api 0 has no `streams`; a download in progress is what makes it busy.
  const pull = fetch(`${runtime.url}/v1/models/pull`, {
    method: "POST",
    headers: { authorization: "Bearer other-token", "content-type": "application/json" },
    body: JSON.stringify({ model: "tiny-test" }),
  }).then((response) => response.text())
  await Bun.sleep(50)
  expect((await Mesh.ensure()).pid).toBe(runtime.pid)
  await pull
  expect((await Mesh.ensure()).pid).toBe(runtime.pid)
  await Bun.sleep(Tuning.upgradeRetryMs + 50)
  const replaced = await Mesh.ensure()
  expect(replaced.pid).not.toBe(runtime.pid)
  expect(replaced.api).toBe(1)
})

test("a runtime from before model sources is replaced when idle, like an older level", async () => {
  // CavChat's runtime of API level 1 without `sources`: it would serve a hub's catalog.
  const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_FEATURES: "" })
  expect(Mesh.older({ api: 1, features: [] })).toBe(true)
  expect(Mesh.older({ api: 1, features: ["sources"] })).toBe(false)
  expect(Mesh.older({ api: 2 })).toBe(false)
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).not.toBe(runtime.pid)
  expect(endpoint.features).toEqual(["sources"])
  expect(endpoint.importer).toBe(1)
})

test("a busy runtime from before model sources is used as it is: its catalog, phases and no licence route", async () => {
  const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_FEATURES: "", FAKE_MESH_BUSY: "1" })
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).toBe(runtime.pid)
  expect(endpoint.features).toEqual([])
  const info = await MeshClient.catalogInfo()
  expect(info.version).toBeUndefined()
  expect(info.models[0]).toMatchObject({ id: "tiny-test", installed_version: null })
  const seen: string[] = []
  await MeshClient.pull("tiny-test", { onProgress: (progress) => seen.push(MeshClient.phaseLabel(progress.phase)) })
  expect([...new Set(seen)]).toEqual(["preparing", "downloading", "verifying", "unpacking"])
  expect(await MeshClient.license("tiny-test")).toBeUndefined()
  await fetch(`${runtime.url}/_fake/busy`, { method: "POST", body: JSON.stringify({ busy: false }) })
  runtime.kill()
  // The next upgrade check waits this long after a busy runtime; the tests after this one need it now.
  await Bun.sleep(Tuning.upgradeRetryMs + 50)
})

test("an api 1 runtime with work in progress is not idle", async () => {
  const runtime = await other({ FAKE_MESH_API: "1", FAKE_MESH_BUSY: "1" })
  expect(await Mesh.idle((await Mesh.current())!)).toBe(false)
  expect(await Mesh.stopIfIdle()).toBe(false)
  expect((await Mesh.current())?.pid).toBe(runtime.pid)
  await fetch(`${runtime.url}/_fake/busy`, { method: "POST", body: JSON.stringify({ busy: false }) })
  expect(await Mesh.stopIfIdle()).toBe(true)
  expect(await Mesh.current()).toBeUndefined()
})

test("the API level decides, not the version: an older level with the same version is replaced when idle", async () => {
  const runtime = await other({ FAKE_MESH_API: "0" })
  const endpoint = await Mesh.ensure()
  expect(endpoint.pid).not.toBe(runtime.pid)
  expect(endpoint.api).toBe(1)
  expect(endpoint.version).toBe(runtime.version)
})

test("downloads and removals made by another client reach CavCode's list through the events", async () => {
  await Mesh.ensure()
  const pulls: string[] = []
  const done: string[] = []
  let connections = 0
  const stop = new AbortController()
  const following = MeshEvents.follow(
    {
      pull: (event) => pulls.push(`${event.name}:${event.phase}`),
      pullDone: (event) => done.push(event.model),
      connected: (connected) => {
        if (connected) connections++
      },
    },
    stop.signal,
  )
  await until(() => connections === 1, "the events stream")

  // CavChat downloads a model both apps list.
  await raw("POST", "/v1/models/pull", { model: "tiny-test" })
  await until(() => MeshClient.cached().models.some((model) => model.id === "tiny-test"), "the installed event")
  expect(pulls).toContain("Tiny Test:download")
  expect(done).toEqual(["tiny-test"])

  // CavChat downloads models of its own: same store, listed apart, and offered only when they call tools.
  await raw("POST", "/v1/models/pull", { model: "chat-only-test" })
  await until(() => MeshClient.cached().others?.some((model) => model.id === "chat-only-test") ?? false, "the other")
  expect(pulls.some((item) => item.startsWith("Chat Only"))).toBe(false)
  expect(MeshClient.cached().models.map((model) => model.id)).toEqual(["tiny-test"])
  await raw("POST", "/v1/models/pull", { model: "chat-tools-test" })
  await until(() => MeshClient.cached().models.some((model) => model.id === "chat-tools-test"), "the chat model")
  expect(MeshClient.cached().models.map((model) => [model.id, model.chat ?? false])).toEqual([
    ["tiny-test", false],
    ["chat-tools-test", true],
  ])
  await raw("DELETE", "/v1/models/chat-tools-test")
  await raw("DELETE", "/v1/models/chat-only-test")
  await until(() => !MeshClient.cached().others?.length, "the removal of CavChat's models")
  expect(MeshClient.cached().models.map((model) => model.id)).toEqual(["tiny-test"])

  // CavChat removes the shared model.
  await raw("DELETE", "/v1/models/tiny-test")
  await until(() => MeshClient.cached().models.length === 0, "the removal")

  // The runtime stops; the next one (started by anyone) is followed, and its snapshot refreshes the list.
  await Mesh.stop()
  process.env.FAKE_MESH_INSTALLED = "tiny-test"
  const runtime = await other({})
  delete process.env.FAKE_MESH_INSTALLED
  await until(() => connections === 2, "the reconnection")
  await until(() => MeshClient.cached().models.some((model) => model.id === "tiny-test"), "the snapshot")
  stop.abort()
  await following
  runtime.kill()
})

test("a runtime without events is read once and followed again when another starts", async () => {
  process.env.FAKE_MESH_INSTALLED = "tiny-test"
  // Following never starts or replaces a runtime: it reads the one that runs.
  const runtime = await other({ FAKE_MESH_API: "0" })
  delete process.env.FAKE_MESH_INSTALLED
  fs.writeFileSync(Paths.models, JSON.stringify({ updated: 0, models: [] }))
  const stop = new AbortController()
  const following = MeshEvents.follow({}, stop.signal)
  await until(() => MeshClient.cached().models.some((model) => model.id === "tiny-test"), "the one-time read")
  stop.abort()
  await following
  runtime.kill()
})

test("removing a model CavChat lists too says so", () => {
  const shared = { id: "tiny-test", products: ["chat", "code"], size_bytes: 3_000_000 }
  expect(MeshClient.sharedWithChat(shared)).toBe(true)
  expect(MeshClient.removalMessage(shared)).toContain("CavChat uses it too")
  expect(MeshClient.removalMessage({ id: "old", size_bytes: 3_000_000 })).not.toContain("CavChat")
})

// Last: it leaves this process knowing its pinned runtime is short of the level.
test("a pinned runtime below the level mesh.json gives is started once, not restarted on every request", async () => {
  process.env.FAKE_MESH_API = "0"
  const first = await Mesh.ensure()
  expect(first.api).toBe(0)
  expect((await Mesh.ensure()).pid).toBe(first.pid)
  delete process.env.FAKE_MESH_API
})
