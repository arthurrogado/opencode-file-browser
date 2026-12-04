/**
 * Turns the raw failure from the host client into a compact message the
 * explorer can show above the (kept) listing. The common case by far is a lost
 * connection to the OpenCode server: the plugin only talks to it through
 * `context.client`, so a dropped server shows up as `Transport: ECONNREFUSED
 * ...` on the very first `file.list`.
 */

const TRANSPORT =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EPIPE|Unable to connect|fetch failed|Transport:|socket hang up|network/i

const CODES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ECONNREFUSED/, "ECONNREFUSED"],
  [/ECONNRESET/, "ECONNRESET"],
  [/ENOTFOUND/, "ENOTFOUND"],
  [/ETIMEDOUT/, "ETIMEDOUT"],
  [/EPIPE/, "EPIPE"],
  [/Unable to connect/i, "unable to connect"],
  [/fetch failed/i, "fetch failed"],
  [/socket hang up/i, "socket hang up"],
]

export function isTransportError(cause: unknown): boolean {
  const text = cause instanceof Error ? cause.message : String(cause ?? "")
  return TRANSPORT.test(text)
}

export function describeTreeError(cause: unknown): string {
  const text = (cause instanceof Error ? cause.message : String(cause ?? "")).trim()
  if (!text) return "Could not read the folder.\nF5 retries."
  if (isTransportError(text)) {
    const code = CODES.find(([pattern]) => pattern.test(text))?.[1] ?? "no connection"
    return ["Offline: cannot reach the OpenCode server.", `${code} · retrying`, "F5 retries now"].join("\n")
  }
  return `${text}\nF5 retries.`
}
