// The home screen in CavCode's look (FORK.md §5.1): the welcome header at the top left and the prompt right below it,
// as Claude Code opens. The prompt, its binding and the forms come from upstream's home route (hook H18), which keeps
// its own behaviour: the startup prompt, the location and the global forms (drawn by upstream's `form`).
import type { JSX } from "solid-js"
import { Show } from "solid-js"
import { useTerminalDimensions } from "./upstream"
import { Welcome } from "./welcome"

export interface HomeProps<Form extends { readonly id: string }> {
  readonly prompt: JSX.Element
  readonly forms: readonly Form[]
  readonly form: (form: Form) => JSX.Element
}

export function Home<Form extends { readonly id: string }>(props: HomeProps<Form>) {
  const dimensions = useTerminalDimensions()
  const padding = () => (dimensions().width < 44 ? 1 : 2)
  return (
    <>
      <box flexGrow={1} paddingLeft={padding()} paddingRight={padding()} paddingTop={1}>
        <Welcome />
        <box height={1} flexShrink={0} />
        <box width="100%" zIndex={1000} flexShrink={0} position="relative">
          {props.prompt}
        </box>
        <box flexGrow={1} minHeight={0} />
      </box>
      <Show when={props.forms[0]?.id} keyed>
        {(_) => {
          const form = props.forms[0]
          return form ? (
            <box position="absolute" zIndex={2000} left={0} right={0} bottom={1} paddingLeft={2} paddingRight={2}>
              <box width="100%">{props.form(form)}</box>
            </box>
          ) : null
        }}
      </Show>
    </>
  )
}
