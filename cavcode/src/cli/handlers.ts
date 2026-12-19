import { Runtime } from "../../../packages/cli/src/framework/runtime"
import { Ours } from "./commands"

export const Handlers = Runtime.handlers(Ours, {
  login: () => import("./handlers/login"),
  logout: () => import("./handlers/logout"),
  whoami: () => import("./handlers/whoami"),
  models: {
    $: () => import("./handlers/models-list"),
    list: () => import("./handlers/models-list"),
    pull: () => import("./handlers/models-pull"),
    rm: () => import("./handlers/models-rm"),
    use: () => import("./handlers/models-use"),
  },
  uninstall: () => import("./handlers/uninstall"),
})
