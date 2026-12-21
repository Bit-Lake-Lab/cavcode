// Session tabs are off unless the person turns them on (`tabs.mode` in cli.json): CavCode's look has none (FORK.md
// §5.1). Hook: packages/tui/src/config/index.tsx (H22). A module of its own, so the config needs nothing of the look.
import { locked } from "../lock/switch"

export const cavcodeTabs: "off" | undefined = locked ? "off" : undefined
