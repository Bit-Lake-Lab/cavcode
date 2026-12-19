// The routes a remote client may call, and what the host checks on top (cavcode/docs/remote-api.md §5).
export interface Incoming {
  readonly method: string
  readonly path: string
  readonly query: Record<string, string | string[]>
  readonly body: unknown
}

export interface Checks {
  /** The canonical directories of the host's projects. */
  readonly projects: () => Promise<readonly string[]>
}

type Rule = {
  readonly method: string
  readonly pattern: RegExp
  readonly check?: (request: Incoming, checks: Checks) => Promise<string | undefined> | string | undefined
}

const id = "[A-Za-z0-9_-]+"
const route = (path: string) => new RegExp(`^${path.replaceAll("{id}", id)}$`)

function refuse(body: unknown, fields: readonly string[]) {
  if (!body || typeof body !== "object") return undefined
  const present = fields.filter((field) => (body as Record<string, unknown>)[field] !== undefined)
  return present.length ? `${present.join(", ")} cannot be set remotely` : undefined
}

export function inside(directory: string, projects: readonly string[]) {
  const normalized = directory.replace(/[\\/]+$/, "")
  return projects.some((project) => {
    const root = project.replace(/[\\/]+$/, "")
    return normalized === root || normalized.startsWith(root + "/") || normalized.startsWith(root + "\\")
  })
}

const promptFilesLimit = 10 * 1024 * 1024

export const requests: readonly Rule[] = [
  { method: "GET", pattern: route("/api/info") },
  { method: "GET", pattern: route("/api/project") },
  { method: "GET", pattern: route("/api/location") },
  { method: "GET", pattern: route("/api/session") },
  { method: "GET", pattern: route("/api/session/active") },
  {
    method: "POST",
    pattern: route("/api/session"),
    check: async (request, checks) => {
      const refused = refuse(request.body, ["parentID", "permissions", "metadata"])
      if (refused) return refused
      const directory = (request.body as { location?: { directory?: unknown } } | null)?.location?.directory
      if (typeof directory !== "string" || !directory) return "location.directory is required"
      if (!inside(directory, await checks.projects()))
        return "Sessions can only be created in a project already opened in CavCode on this computer"
      return undefined
    },
  },
  { method: "GET", pattern: route("/api/session/{id}") },
  {
    method: "PATCH",
    pattern: route("/api/session/{id}"),
    check: (request) => refuse(request.body, ["permissions", "metadata"]),
  },
  { method: "POST", pattern: route("/api/session/{id}/agent") },
  { method: "POST", pattern: route("/api/session/{id}/model") },
  { method: "GET", pattern: route("/api/session/{id}/diff") },
  { method: "GET", pattern: route("/api/session/{id}/message") },
  { method: "GET", pattern: route("/api/session/{id}/message/{id}") },
  { method: "GET", pattern: route("/api/session/{id}/inbox") },
  { method: "DELETE", pattern: route("/api/session/{id}/inbox/{id}") },
  {
    method: "POST",
    pattern: route("/api/session/{id}/prompt"),
    check: (request) => {
      const refused = refuse(request.body, ["skills", "metadata", "resume"])
      if (refused) return refused
      const files = (request.body as { files?: unknown } | null)?.files
      if (files === undefined) return undefined
      if (!Array.isArray(files)) return "files must be a list"
      let total = 0
      for (const file of files) {
        const uri = (file as { uri?: unknown })?.uri
        if (typeof uri !== "string" || !uri.startsWith("data:")) return "Remote prompts can only attach data: URIs"
        total += uri.length
      }
      if (total > promptFilesLimit * 1.4) return "PayloadTooLarge"
      return undefined
    },
  },
  { method: "POST", pattern: route("/api/session/{id}/interrupt") },
  { method: "GET", pattern: route("/api/session/{id}/permission") },
  { method: "GET", pattern: route("/api/permission/request") },
  { method: "POST", pattern: route("/api/session/{id}/permission/{id}/reply") },
  { method: "GET", pattern: route("/api/session/{id}/form") },
  { method: "GET", pattern: route("/api/form") },
  { method: "GET", pattern: route("/api/session/{id}/form/{id}") },
  { method: "POST", pattern: route("/api/session/{id}/form/{id}/reply") },
  { method: "DELETE", pattern: route("/api/session/{id}/form/{id}") },
  { method: "GET", pattern: route("/api/agent") },
  { method: "GET", pattern: route("/api/model") },
  { method: "GET", pattern: route("/api/model/default") },
]

export const streams: readonly RegExp[] = [route("/api/event"), route("/api/experimental/session/{id}/log")]

export type Decision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly status: 403 | 413; readonly message: string }

export async function decide(request: Incoming, checks: Checks): Promise<Decision> {
  const rule = requests.find((item) => item.method === request.method && item.pattern.test(request.path))
  if (!rule)
    return { allowed: false, status: 403, message: `${request.method} ${request.path} is not available remotely` }
  const problem = await rule.check?.(request, checks)
  if (problem === "PayloadTooLarge") return { allowed: false, status: 413, message: "Prompt files are over 10 MiB" }
  if (problem) return { allowed: false, status: 403, message: problem }
  return { allowed: true }
}

export function streamAllowed(path: string) {
  return streams.some((pattern) => pattern.test(path))
}
