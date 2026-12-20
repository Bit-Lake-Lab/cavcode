// What `cavcode run` tells the model when it refuses a request nobody can answer (FORK.md §3.5). Hook:
// packages/cli/src/run/noninteractive.ts. Upstream's reply only says the run cannot ask; for a path outside the
// project the model then tries the same path again, so the reply names the working directory and says how to stay
// inside it. Qwen3.5 4B writes hello.py in the project after this reply, where it retried /hello.py after upstream's.

/** The directories a request's resources name: `/*`, `/a/b/*` and `/a/b/**` become `/`, `/a/b`. */
export function directories(resources: readonly string[]) {
  return [...new Set(resources.map((resource) => resource.replace(/[\\/]\*+$/, "") || "/"))]
}

export const CavcodeRun = {
  /** The reply to a refused request, or undefined to keep upstream's. */
  refusal(request: { readonly action: string; readonly resources: readonly string[] }, directory: string) {
    if (request.action !== "external_directory") return undefined
    const outside = directories(request.resources)
    const named = outside.length ? outside.join(", ") : "That path"
    return (
      `Refused: ${named} ${outside.length > 1 ? "are" : "is"} outside the working directory ${directory}, and this ` +
      "run may only use files inside it. Relative paths start in the working directory: give the path relative to it " +
      "(for a new file, just its name)."
    )
  },
}
