// Sign-in through the device link, token refresh, heartbeat, sign-out, and the sign-out that follows a revocation.
import "./lib/home"
import { afterAll, expect, test } from "bun:test"
import fs from "fs"
import { startFakeCloud } from "./fake/cloud"

const cloud = startFakeCloud()
process.env.CAVCODE_API_URL = cloud.url
process.env.CAVCODE_IDENTITY_URL = cloud.url
process.env.CAVCODE_SECURETOKEN_URL = cloud.url

const { AccountLink } = await import("../src/account/link")
const { AccountSession } = await import("../src/account/session")
const { AccountStore } = await import("../src/account/store")
const { SignedOutError } = await import("../src/account/api")
const { Paths } = await import("../src/paths")

afterAll(() => cloud.stop())

test("the device link signs in once the browser approves", async () => {
  const link = await AccountLink.start()
  expect(link.user_code).toBe("WDJB-MJHT")
  setTimeout(() => cloud.approve(), 1_500)
  const account = await AccountLink.wait(link)
  expect(account).toMatchObject({
    uid: "uid-1",
    email: "ana@example.com",
    name: "Ana",
    sessionId: "ses_1",
    deviceId: "dev_1",
  })
  expect(AccountStore.read()?.refreshToken).toBe("refresh-1")
  if (process.platform !== "win32") expect(fs.statSync(Paths.account).mode & 0o777).toBe(0o600)
  const installation = JSON.parse(fs.readFileSync(Paths.device, "utf8")).installation_id
  expect(installation).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
})

test("an expiring token is refreshed before a call", async () => {
  const account = AccountStore.read()!
  AccountStore.write({ ...account, idTokenExpiresAt: Date.now() + 1_000 })
  const me = await AccountSession.me()
  expect(me.email).toBe("ana@example.com")
  expect(AccountStore.read()!.idToken).not.toBe(account.idToken)
  expect(cloud.calls).toContain("POST /v1/token")
})

test("heartbeats reach the session", async () => {
  await AccountSession.heartbeat("0.1.0")
  expect(cloud.sessions.get("ses_1")?.heartbeats).toBe(1)
})

test("a session ended from the account page signs CavCode out", async () => {
  cloud.revoke()
  await expect(AccountSession.me()).rejects.toBeInstanceOf(SignedOutError)
  expect(AccountStore.read()).toBeUndefined()
})

test("logout ends the session and forgets the account", async () => {
  const link = await AccountLink.start()
  cloud.approve()
  await AccountLink.wait(link)
  expect(cloud.sessions.get("ses_1")?.active).toBe(true)
  expect(await AccountSession.signOut()).toBe(true)
  expect(cloud.sessions.get("ses_1")?.active).toBe(false)
  expect(AccountStore.read()).toBeUndefined()
  expect(await AccountSession.signOut()).toBe(false)
})

test("a denied link fails with a clear message", async () => {
  const link = await AccountLink.start()
  cloud.deny()
  await expect(AccountLink.wait(link)).rejects.toThrow("denied")
})
