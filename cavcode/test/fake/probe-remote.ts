// Manual check: connects to the first host of the fake cloud as an app would, lists projects and sessions, and
// follows the global event stream for a few seconds. Usage: bun test/fake/probe-remote.ts '<cloud-main first line>'
import { connect } from "./relay-client"

const { url, idToken, sessionId } = JSON.parse(process.argv[2]!)
const headers = { authorization: `Bearer ${idToken}`, "x-cavchat-session": sessionId }
const { hosts } = (await (await fetch(`${url}/v1/remote/hosts`, { headers })).json()) as any
const host = hosts[0]
console.log("host", host.id, host.name)
const app = await connect({ api: url, hostID: host.id, hostPublicKey: host.public_key, idToken, sessionId })
const info = await app.request("GET", "/api/info")
console.log("info", info.status, JSON.stringify(info.body).slice(0, 120))
const projects = await app.request("GET", "/api/project")
console.log(
  "projects",
  projects.status,
  Array.isArray(projects.body) ? projects.body.map((p: any) => p.canonical) : projects.body,
)
const sessions = await app.request("GET", "/api/session", { limit: "5" })
console.log("sessions", sessions.status, JSON.stringify(sessions.body).slice(0, 160))
const models = await app.request("GET", "/api/model", { "location[directory]": process.cwd() })
console.log("models", models.status, JSON.stringify(models.body).slice(0, 200))
const forbidden = await app.request("GET", "/api/config")
console.log("config", forbidden.status, JSON.stringify(forbidden.body))
const stream = await app.subscribe("/api/event", undefined, (event) => console.log("event", event.type))
await Bun.sleep(1500)
app.unsubscribe(stream.id)
console.log("ended", await stream.ended)
app.close()
process.exit(0)
