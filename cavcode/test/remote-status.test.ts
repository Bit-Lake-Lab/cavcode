// `cavcode remote status` reads files only: the settings, the account and the background service's status file.
// Signed out comes first, whatever an earlier run of the service left behind.
import "./lib/home"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "fs"
import path from "path"

const { AccountStore } = await import("../src/account/store")
const { Paths } = await import("../src/paths")
const { describe, printStatus, setEnabled } = await import("../src/cli/remote")

function printed() {
  const lines: string[] = []
  const write = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  try {
    printStatus()
  } finally {
    write.mockRestore()
  }
  return lines.join("")
}

function serviceSaid(state: "connected" | "signed_out") {
  fs.mkdirSync(path.dirname(Paths.remote), { recursive: true })
  fs.writeFileSync(
    Paths.remote,
    JSON.stringify({
      state,
      pid: process.pid,
      name: "Workstation",
      devices: [{ channel: "c1", name: "Pixel 9", platform: "android", since: Date.now(), path: "relay" }],
      advertised: true,
      updated: Date.now(),
    }),
  )
}

function signIn() {
  AccountStore.write({
    uid: "uid-1",
    email: "pat@example.com",
    idToken: "id-token",
    idTokenExpiresAt: Date.now() + 3_600_000,
    refreshToken: "refresh",
    sessionId: "session-1",
    apiKey: "api-key",
    signedInAt: Date.now(),
  })
}

afterEach(() => {
  AccountStore.clear()
  fs.rmSync(Paths.remote, { force: true })
  setEnabled(false)
})

test("remote access on but signed out says so, before the service has run", () => {
  setEnabled(true)
  const out = printed()
  expect(out).toContain("Remote access: on, but signed out: sign in with cavcode login")
  expect(out).not.toContain("waiting for the background service")
  expect(out).toContain("Direct connections: on")
})

test("signed out wins over a status file from an earlier session, whose devices are not listed", () => {
  setEnabled(true)
  serviceSaid("connected")
  const out = printed()
  expect(out).toContain("Remote access: on, but signed out")
  expect(out).not.toContain("Pixel 9")
  expect(out).toContain("Local sessions: on\n")
})

test("signed in, the service's status is shown as before", () => {
  setEnabled(true)
  signIn()
  expect(printed()).toContain("Remote access: on, waiting for the background service")
  serviceSaid("connected")
  const out = printed()
  expect(out).toContain("Remote access: on, connected · 1 device")
  expect(out).toContain("Pixel 9")
})

test("off stays off, signed in or not", () => {
  expect(printed()).toContain("Remote access: off")
  expect(describe(undefined, false, false)).toBe("off")
  expect(describe(undefined, true, false)).toBe("on, but signed out: sign in with cavcode login")
})
