// Runs the fake cloud on its own for manual checks: prints its URL and the credentials of a signed-in session.
import { startFakeCloud } from "./cloud"

const cloud = startFakeCloud()
console.log(JSON.stringify({ url: cloud.url, ...cloud.session() }))
setInterval(() => {
  for (const host of cloud.hosts.values())
    console.log(JSON.stringify({ host: host.id, name: host.name, public_key: host.public_key }))
}, 5_000)
