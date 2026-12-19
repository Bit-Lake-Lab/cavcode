// The upstream built-in server plugins CavCode keeps. Anything not listed is dropped, so a plugin that a new upstream
// release adds stays off until someone reviews it (cavcode/script/check-plugins.ts lists them on every sync).
export const kept = new Set([
  // Tools
  "opencode.tool.input.repair",
  "opencode.tool.patch",
  "opencode.tool.edit",
  "opencode.tool.env-secret",
  "opencode.tool.glob",
  "opencode.tool.grep",
  "opencode.tool.classify",
  "opencode.tools",
  "opencode.tools.mcp-events",
  "opencode.tools.mcp-resources",
  "opencode.tool.question",
  "opencode.tool.read",
  "opencode.tool.artifact",
  "opencode.tool.automation",
  "opencode.tool.cancel",
  "opencode.tool.wait",
  "opencode.tool.cd",
  "opencode.tool.cross-session",
  "opencode.tool.session-interrupt",
  "opencode.tool.session-search",
  "opencode.tool.shell",
  "opencode.tool.skill",
  "opencode.tool.subagent",
  "opencode.tool.codemode-agents",
  "opencode.tool.todo",
  "opencode.tool.webfetch",
  "opencode.tool.write",
  // Agents, prompts, commands and sessions
  "opencode.agent",
  "opencode.fork-notice",
  "opencode.home-memory",
  "opencode.plan",
  "opencode.command",
  "opencode.goal",
  "opencode.prompt.verbosity",
  "opencode.prompt.identity",
  "opencode.warming",
  // Version control
  "opencode.vcs.git",
  "opencode.vcs.hg",
  // MCP (the user's own servers)
  "opencode.config.mcp",
  "opencode.mcp.codemode.defaults",
  "opencode.mcp.skill",
  // Config observers
  "opencode.config.worktree",
  "opencode.config.instruction",
  "opencode.config.reference",
  "opencode.config.agent",
  "opencode.config.command",
  "opencode.config.compaction",
  "opencode.config.formatter",
  "opencode.config.image",
  "opencode.config.location-watcher",
  "opencode.config.shell",
  "opencode.config.session-search",
  "opencode.config.snapshot",
  "opencode.config.tool-output",
  "opencode.config.compatibility",
  "opencode.config.skill",
  "opencode.config.identity",
  // Policy enforcement: CavCode's lock is a policy document, so this one must stay.
  "opencode.config.policy",
])

/** Model-specific prompt tweaks (`OptimizePlugin`): they only match their own model families. */
const keptPrefixes = ["opencode.prompt."]

export function keep(id: string) {
  return kept.has(id) || keptPrefixes.some((prefix) => id.startsWith(prefix))
}

/**
 * Dropped on purpose, so check-plugins.ts can tell them from new ones: every other provider, model catalogs, web
 * search, image and video generation, machines, the desktop browser, the opencode skills and well-known origins.
 */
export const dropped = [
  /^opencode\.provider\./,
  /^opencode\.websearch\./,
  /^opencode\.models\.dev$/,
  /^opencode\.config\.(provider|websearch)$/,
  /^opencode\.tool\.(websearch|image-generate|video-generate|machine)$/,
  /^opencode\.(browser|skill|wellknown)$/,
]
