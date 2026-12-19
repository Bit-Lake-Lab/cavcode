// The policy document CavCode always injects. It travels the way the opencode Console delivers organization policy
// (`Config.integration`): its policies outrank global, project and environment config, so no opencode.json can bring
// back another provider, an integration, web search, pairing or an external plugin.
import { Config as ConfigSchema } from "@opencode/schema/config"
import { ConfigPolicy } from "@opencode/schema/config/policy"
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

export function document(model?: string) {
  return new ConfigIntegration.Document({
    type: "document",
    integrationID,
    connection: { type: "env", name: "CAVCODE" },
    organization: "CavCode",
    info: new ConfigSchema.Info({
      policies,
      ...(model ? { model: { providerID, model: model } as never } : {}),
    }),
  })
}
