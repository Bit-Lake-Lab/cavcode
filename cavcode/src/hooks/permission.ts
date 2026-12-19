// Permission requests CavCode never lets an automatic reply settle (FORK.md §3.5). Hook: packages/core/src/permission.ts.
import { locked } from "../lock/switch"

export const CavcodePermission = {
  /**
   * True when a request must wait for a person. A path outside the project (read, write, edit or shell) that no rule
   * allows is marked required, so `cavcode run --auto` refuses it and the interface asks even in auto-accept mode. A
   * directory the user allows in config, or approved before with "always", never reaches this.
   */
  needsPerson: (action: string, effect: string) => locked && effect === "ask" && action === "external_directory",
}
