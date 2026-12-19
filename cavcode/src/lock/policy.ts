// The policy document CavCode always injects. It travels the way the opencode Console delivers organization policy
// (`Config.integration`): its policies outrank global, project and environment config, so no opencode.json can bring
// back another provider, an integration, web search, pairing or an external plugin.
import { Config as ConfigSchema } from "@opencode/schema/config"
import { ConfigPolicy } from "@opencode/schema/config/policy"
import type { Permission } from "@opencode/schema/permission"
import { IntegrationID } from "@opencode/schema/integration-id"
import { ConfigIntegration } from "@opencode/core/config/integration"

export const integrationID = IntegrationID.make("cavchat")
export const providerID = "cavs"

export const policies: readonly ConfigPolicy.Info[] = [
  { action: "provider.use", resource: "*", effect: "deny" },
  { action: "provider.use", resource: providerID, effect: "allow" },
  { action: "integration.connect", resource: "*", effect: "deny" },
  { action: "integration.use", resource: "*", effect: "deny" },
  { action: "integration.use", resource: "cavchat", effect: "allow" },
  { action: "integration.use", resource: "cavchat#*", effect: "allow" },
  // A provider with no integration is decided by its own ID as the integration resource.
  { action: "integration.use", resource: providerID, effect: "allow" },
  { action: "websearch.use", resource: "*", effect: "deny" },
  { action: "experimental.server.pair", resource: "*", effect: "deny" },
  { action: "plugin.use", resource: "*", effect: "deny" },
]

/**
 * Settings, not policies: they sit below global and project config, so a user's own rule wins. Upstream's agents allow
 * everything; a path outside the project asks instead, and the permission hook makes that ask wait for a person
 * (FORK.md §3.5). A user allows a directory with `{"action": "external_directory", "resource": "<dir>/*", "effect":
 * "allow"}` in `permissions`.
 */
export const permissions: Permission.Ruleset = [{ action: "external_directory", resource: "*", effect: "ask" }]

export function document(model?: string) {
  return new ConfigIntegration.Document({
    type: "document",
    integrationID,
    connection: { type: "env", name: "CAVCODE" },
    organization: "CavCode",
    info: new ConfigSchema.Info({
      policies,
      permissions,
      ...(model ? { model: { providerID, model: model } as never } : {}),
    }),
  })
}
