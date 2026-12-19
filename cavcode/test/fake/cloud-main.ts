// Runs the fake cloud on its own for manual checks: prints its URL and the credentials of a signed-in session, and
// approves device links after FAKE_APPROVE_AFTER seconds (default 4).
import { startFakeCloud } from "./cloud"

const cloud = startFakeCloud()
console.log(JSON.stringify({ url: cloud.url, ...cloud.session() }))
const after = Number(process.env.FAKE_APPROVE_AFTER ?? 4) * 1000
let started = 0
setInterval(() => {
  if (cloud.calls.includes("POST /v1/link/start") && !started) started = Date.now()
  if (started && Date.now() - started > after) {
    cloud.approve()
    started = -1
  }
}, 500)
setInterval(() => {
  for (const host of cloud.hosts.values())
    console.log(JSON.stringify({ host: host.id, name: host.name, public_key: host.public_key }))
}, 5_000)
