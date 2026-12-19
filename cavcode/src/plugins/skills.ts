// The `cavcode` skill: what the agent knows about CavCode itself. It replaces upstream's `opencode` and `report`
// skills, which point at opencode's docs and issue tracker.
import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { Skill } from "@opencode/core/skill"
import { AbsolutePath } from "@opencode/core/schema"
import type { PluginInternal } from "@opencode/core/plugin/internal"
import { Brand } from "../brand"

const content = `# CavCode

CavCode is the coding agent of the CavChat ecosystem, made by BitLake Lab. It is built on opencode
(https://opencode.ai), the open source coding agent by the opencode team (MIT License): the terminal interface,
agents, tools and sessions are opencode's work.

What is different from opencode:

- Models run on this computer. \`cavcode models\` lists them, \`cavcode models pull <id>\` downloads one,
  \`cavcode models use <id>\` makes it the default. In the interface, /download gets models and /models switches.
- Sign-in is with a CavChat account: \`cavcode login\`, \`cavcode logout\`, \`cavcode whoami\`, or /account.
- Remote access lets the CavChat apps of the same account follow and drive sessions on this computer:
  \`cavcode remote on|off|status\`, or /remote. It is off until turned on.
- Updates: \`cavcode upgrade\`.
- Project configuration is read like opencode's: opencode.json, .opencode/ and AGENTS.md. Claude Code's files
  (CLAUDE.md, .claude/) are not read.
- A path outside the project always needs the user's approval, even in auto mode.
- Other model providers, web search and external plugins are not available. MCP servers are.

Documentation: ${Brand.docs}
Help and bug reports: ${Brand.support}
`

export const SkillsPlugin = define({
  id: "cavcode.skills",
  effect: Effect.fn(function* () {
    const skills = yield* Skill.Service
    yield* skills.transform((editor) => {
      editor.add(
        Skill.Info.make({
          id: Skill.ID.make("cavcode"),
          name: Skill.Name.make("CavCode"),
          description:
            "Use this skill for any question about CavCode itself: how it works, its commands, models, account, remote access, configuration, updates, and where to get help.",
          path: AbsolutePath.make("skill://cavcode/SKILL.md"),
          content,
        }),
      )
    })
  }),
} satisfies PluginInternal.InternalPlugin)
