import { Runtime } from "../../../../packages/cli/src/framework/runtime"
import { Firewall } from "../../remote/firewall"
import { Remote } from "../commands"
import { command, line, style } from "../output"

export default Runtime.handler(
  Remote.commands.firewall,
  command(async (input: { readonly public: boolean; readonly remove: boolean }) => {
    if (process.platform !== "win32") {
      line("Only Windows needs firewall rules for CavCode: nothing to do on this computer.")
      return
    }
    if (input.remove) {
      line("Removing CavCode's Windows Firewall rules; Windows may ask for administrator rights.")
      await Firewall.remove()
      line(style.green("CavCode's firewall rules are gone."))
      line(style.dim("The apps can still use this computer through the relay."))
      return
    }
    const programs = Firewall.currentPrograms()
    line(
      `Letting the apps on ${input.public ? "every network, Public ones included," : "your Private and work (Domain) networks"} through Windows Firewall; Windows may ask for administrator rights.`,
    )
    const rules = await Firewall.allow({ includePublic: input.public, programs })
    for (const rule of rules)
      line(`  ${rule.displayName}: ${rule.program}, inbound ${rule.protocol} from the local subnet only`)
    if (!programs.engine)
      line(style.yellow("The connection engine is not installed next to CavCode, so local sessions stay off."))
    // Rules for Private networks do nothing on a network Windows calls Public: say so rather than "done".
    const state = input.public ? undefined : await Firewall.check({ maxAge: 0 })
    const open = state?.networks.filter((network) => network.category === "Public") ?? []
    if (open.length)
      line(
        style.yellow(
          `Done for Private and work networks. Windows calls this network (${open.map((network) => network.name || network.interface).join(", ")}) Public, where these rules do not apply: make it a Private network in Windows settings, or run: cavcode remote firewall --public`,
        ),
      )
    else line(style.green("Done: the apps on this network can now connect directly and use local sessions."))
    if (input.public)
      line(
        style.dim(
          "On Public networks other people on the same Wi-Fi can now reach these ports too. Everything on them is authenticated and they are open only while CavCode needs them; `cavcode remote firewall` without --public goes back to Private networks only.",
        ),
      )
  }),
)
