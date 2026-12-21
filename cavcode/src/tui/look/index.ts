// CavCode's look (FORK.md §5.1), as the hooks in upstream's interface use it. `on` is the look; `off` changes nothing,
// so upstream's own tests run against an untouched interface (CAVCODE_LOCK=off).
import type { RGBA } from "@opentui/core"
import type { JSX } from "solid-js"
import { Home } from "./home"
import { Chevron, Footer, frame, inner, Working } from "./prompt"
import {
  block,
  BlockMarks,
  Bullet,
  flow,
  SessionTop,
  Spacer,
  toolIcon,
  toolRow,
  turnFooter,
  type Row,
  useToolIconColor,
  UserChevron,
  userInner,
  userOuter,
} from "./transcript"

type Mode = "normal" | "shell"
type ToolIconInput = { icon: string; failed?: boolean; denied?: boolean; complete: unknown; color?: RGBA }

export interface Look {
  /** The home screen; undefined keeps upstream's. */
  readonly Home?: typeof Home
  readonly prompt: {
    readonly frame: (input: { mode: () => Mode }) => object
    readonly inner: object
    readonly Chevron: (props: { mode: Mode }) => JSX.Element
    readonly Working: (props: { sessionID?: string; running: boolean; armed: boolean }) => JSX.Element
    readonly Footer: (props: { sessionID?: string; mode: Mode; running: boolean; text: string }) => JSX.Element
  }
  /** Props that hide an upstream element the look replaces. */
  readonly hidden: object
  readonly session: {
    readonly Top: (props: { row: Row }) => JSX.Element
    readonly userOuter: object
    readonly userInner: object
    readonly UserChevron: () => JSX.Element
    readonly turnFooter: (interrupted: () => boolean) => object
    readonly Bullet: () => JSX.Element
    readonly toolRow: object
    readonly toolIcon: (input: ToolIconInput) => string | undefined
    readonly useToolIconColor: () => (input: ToolIconInput) => RGBA | undefined
    readonly block: object
    readonly BlockMarks: (props: { part?: { state: { status: string } }; error?: string }) => JSX.Element
    readonly flow: object
    readonly Spacer: () => JSX.Element
  }
}

const none = () => null

export const on: Look = {
  Home,
  prompt: { frame, inner, Chevron, Working, Footer },
  hidden: { visible: false },
  session: {
    Top: SessionTop,
    userOuter,
    userInner,
    UserChevron,
    turnFooter,
    Bullet,
    toolRow,
    toolIcon,
    useToolIconColor,
    block,
    BlockMarks,
    flow,
    Spacer,
  },
}

export const off: Look = {
  prompt: { frame: () => ({}), inner: {}, Chevron: none, Working: none, Footer: none },
  hidden: {},
  session: {
    Top: none,
    userOuter: {},
    userInner: {},
    UserChevron: none,
    turnFooter: () => ({}),
    Bullet: none,
    toolRow: {},
    toolIcon: () => undefined,
    useToolIconColor: () => () => undefined,
    block: {},
    BlockMarks: none,
    flow: {},
    Spacer: none,
  },
}
