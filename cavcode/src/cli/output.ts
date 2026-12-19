// Plain terminal output for CavCode's own commands.
import { Effect } from "effect"

const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: string) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text)

export const style = {
  bold: paint("1"),
  dim: paint("2"),
  green: paint("32"),
  yellow: paint("33"),
  red: paint("31"),
  cyan: paint("36"),
}

export function line(text = "") {
  process.stdout.write(text + "\n")
}

export function problem(text: string) {
  process.stderr.write(`${color ? "\x1b[31mError:\x1b[0m" : "Error:"} ${text}\n`)
  process.exitCode = 1
}

/** Runs an async command body; a thrown error becomes a message and exit code 1, as upstream commands do. */
export function command<A>(body: (input: A) => Promise<void>) {
  return (input: A) =>
    Effect.promise(async () => {
      try {
        await body(input)
      } catch (error) {
        problem(error instanceof Error ? error.message : String(error))
      }
    })
}

/** Prints aligned columns; `headings` prints a line before the row at that index (sections sharing the columns). */
export function table(rows: readonly (readonly string[])[], headings: Readonly<Record<number, string>> = {}) {
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => stripAnsi(row[column] ?? "").length))) ?? []
  for (const [index, row] of rows.entries()) {
    if (headings[index] !== undefined) line(headings[index])
    line(
      row
        .map((cell, column) =>
          column === row.length - 1 ? cell : cell + " ".repeat(widths[column]! - stripAnsi(cell).length),
        )
        .join("  ")
        .trimEnd(),
    )
  }
}

function stripAnsi(text: string) {
  return text.replace(/\x1b\[[0-9;]*m/g, "")
}
