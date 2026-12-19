// Sign-in, the account dialog (/account) and the account in the home footer. CavCode needs a signed-in account once;
// until then the sign-in dialog comes back (FORK.md §7).
import { Plugin } from "@opencode/plugin/tui"
import { openUrl } from "@opencode/util/open"
import { createSignal, Show } from "solid-js"
import { AccountLink } from "../account/link"
import { AccountSession } from "../account/session"
import { Brand } from "../brand"
import { report } from "./issue"
import { account, refreshAccount } from "./state"

type Phase =
  | { readonly type: "starting" }
  | { readonly type: "waiting"; readonly code: string; readonly url: string }
  | { readonly type: "failed"; readonly message: string }

let signingIn: Promise<boolean> | undefined

function SignIn(props: { context: Plugin.Context; phase: () => Phase }) {
  const theme = props.context.theme
  return (
    <box flexDirection="column" gap={1} paddingLeft={2} paddingRight={2} paddingBottom={1}>
      <text fg={theme.text.base}>Sign in to CavCode</text>
      <Show when={props.phase().type === "starting"}>
        <text fg={theme.text.muted}>Contacting your account…</text>
      </Show>
      <Show when={props.phase().type === "waiting" && (props.phase() as Extract<Phase, { type: "waiting" }>)}>
        {(phase) => (
          <box flexDirection="column" gap={1}>
            <text fg={theme.text.muted}>
              Open this page and confirm the code (your browser should already be open):
            </text>
            <text fg={theme.text.base}>{phase().url}</text>
            <text fg={theme.text.feedback.success.base}>{phase().code}</text>
            <text fg={theme.text.muted}>Waiting for the approval… Esc cancels.</text>
          </box>
        )}
      </Show>
      <Show when={props.phase().type === "failed" && (props.phase() as Extract<Phase, { type: "failed" }>)}>
        {(phase) => (
          <box flexDirection="column" gap={1}>
            <text fg={theme.text.feedback.error.base}>{phase().message}</text>
            <text fg={theme.text.muted}>Esc closes; sign in again with /account.</text>
          </box>
        )}
      </Show>
    </box>
  )
}

/** Runs the device link in a dialog. Resolves true once signed in. */
export function signIn(context: Plugin.Context): Promise<boolean> {
  if (signingIn) return signingIn
  signingIn = new Promise<boolean>((resolve) => {
    const controller = new AbortController()
    const [phase, setPhase] = createSignal<Phase>({ type: "starting" })
    let finished = false
    const finish = (value: boolean) => {
      if (finished) return
      finished = true
      signingIn = undefined
      resolve(value)
    }
    context.ui.dialog.show(
      () => <SignIn context={context} phase={phase} />,
      () => {
        controller.abort()
        finish(false)
      },
    )
    void (async () => {
      try {
        const link = await AccountLink.start()
        setPhase({ type: "waiting", code: link.user_code, url: link.verification_url })
        openUrl(link.verification_url_complete).catch(() => {})
        const signed = await AccountLink.wait(link, { signal: controller.signal })
        refreshAccount()
        finish(true)
        context.ui.dialog.clear()
        context.ui.toast.show({
          variant: "success",
          message: `Signed in as ${signed.email ?? signed.name ?? signed.uid}`,
        })
      } catch (error) {
        if (controller.signal.aborted) return
        setPhase({ type: "failed", message: error instanceof Error ? error.message : String(error) })
      }
    })()
  })
  return signingIn
}

/** First run: sign-in is required, so the dialog comes back until it succeeds or CavCode is closed. */
export async function requireSignIn(context: Plugin.Context) {
  while (!account()) {
    if (await signIn(context)) return true
    if (account()) return true
    const choice = await context.ui.dialog.select({
      title: "CavCode needs your account",
      options: [
        { title: "Sign in", value: "signin", description: "Opens the sign-in page in your browser" },
        { title: "Report a problem", value: "issue", description: "Cannot sign in? Tell Bit Lake Lab Support" },
        { title: "Quit CavCode", value: "quit" },
      ],
    })
    if (choice === "quit") {
      context.keymap.dispatch("app.exit")
      return false
    }
    if (choice === "issue") await report(context)
  }
  return true
}

async function showAccount(context: Plugin.Context) {
  const profile = account()
  if (!profile) return void signIn(context)
  const choice = await context.ui.dialog.select({
    title: profile.email ?? profile.name ?? "Account",
    options: [
      { title: "Remote access", value: "remote", description: "Use this computer from the CavChat apps" },
      { title: "Download models", value: "download" },
      { title: "Account page", value: "web", description: Brand.web },
      { title: "Help", value: "help", description: Brand.docs },
      { title: "Report an issue", value: "issue", description: "To Bit Lake Lab Support" },
      { title: "Sign out", value: "signout" },
    ],
  })
  if (choice === "remote") context.keymap.dispatch("cavcode.remote")
  if (choice === "download") context.keymap.dispatch("cavcode.download")
  if (choice === "web") openUrl(`${Brand.web}/account`).catch(() => {})
  if (choice === "help") openUrl(Brand.docs).catch(() => {})
  if (choice === "issue") context.keymap.dispatch("cavcode.issue")
  if (choice === "signout") {
    const sure = await context.ui.dialog.confirm({
      title: "Sign out",
      message: "CavCode will need your account again before the next session.",
      label: { confirm: "Sign out" },
    })
    if (!sure) return
    await AccountSession.signOut().catch(() => false)
    refreshAccount()
    context.ui.toast.show({ message: "Signed out" })
    void requireSignIn(context)
  }
}

function Footer(props: { context: Plugin.Context }) {
  const theme = props.context.theme
  return (
    <box flexDirection="row" flexShrink={0} gap={1} onMouseUp={() => props.context.keymap.dispatch("cavcode.account")}>
      <Show when={account()} fallback={<text fg={theme.text.feedback.warning.base}>○ not signed in</text>}>
        {(profile) => (
          <text fg={theme.text.muted}>
            <span style={{ fg: theme.text.feedback.success.base }}>● </span>
            {profile().email ?? profile().name ?? "signed in"}
          </text>
        )}
      </Show>
    </box>
  )
}

export default Plugin.define({
  id: "cavcode.account",
  setup(context) {
    context.ui.slot({ append: "home.footer.status", render: () => <Footer context={context} /> })
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "cavcode.account",
              title: "Account",
              group: "CavCode",
              slash: { name: "account", aliases: ["login", "logout"] },
              palette: true,
              run: () => void showAccount(context),
            },
          ],
        }))
        return null
      },
    })
    if (!account())
      setTimeout(() => void requireSignIn(context).then((ok) => ok && context.keymap.dispatch("cavcode.firstrun")), 300)
    else setTimeout(() => context.keymap.dispatch("cavcode.firstrun"), 300)
  },
})
