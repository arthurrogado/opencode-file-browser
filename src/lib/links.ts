import path from "node:path"
import { fileURLToPath } from "node:url"
import { expandHome } from "./util.js"

export type FileLinkTarget = { readonly path: string }

export type LinkLookup = (x: number, y: number) => string | null | undefined

// Anything with a scheme belongs to the browser: http, https, mailto, vscode…
// Windows drives (C:\ or C:/) look like a scheme but are paths.
const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i

/**
 * Turns a Markdown/transcript link into a local file the browser can open.
 *
 * Accepts absolute paths, `~` paths, `file://` URLs and paths relative to the
 * project, optionally followed by `#fragment` or `?query` (both are dropped).
 * Returns undefined for web links and for paths that do not exist, so the host
 * keeps its normal behaviour (open in the system browser).
 */
export function fileLinkTarget(
  href: string,
  base: string,
  exists: (candidate: string) => boolean,
): FileLinkTarget | undefined {
  let value = href.trim()
  if (!value) return

  if (value.startsWith("file://")) {
    try {
      value = fileURLToPath(value)
    } catch {
      return
    }
  } else if (SCHEME.test(value) && !WINDOWS_DRIVE.test(value)) {
    return
  }

  const suffix = value.search(/[?#]/)
  if (suffix >= 0) value = value.slice(0, suffix)
  if (!value || value.startsWith("//")) return

  try {
    value = decodeURIComponent(value)
  } catch {
    // A stray % is a legal filename character; resolve it as written.
  }

  const target = path.resolve(base, expandHome(value))
  return exists(target) ? { path: target } : undefined
}

/**
 * Wraps the renderer's link lookup so local file links never reach the host's
 * "open in the system browser" handler. `open` returns true when it consumed
 * the href; consuming a link means the host gets no URL and shows no error.
 *
 * The wrapper is removed on cleanup. A hot-reloaded generation that installs
 * its own wrapper unwraps ours instead of chaining onto it, so cleaning up an
 * older generation can never restore a stale handler.
 */
const ORIGINAL = Symbol.for("opencode-file-browser.link.original")
const OWN = Symbol.for("opencode-file-browser.link.own")
type Tagged = LinkLookup & { [ORIGINAL]?: LinkLookup; [OWN]?: boolean }

export function installFileLinks(renderer: { getLinkAt: LinkLookup }, open: (href: string) => boolean): () => void {
  const current = renderer.getLinkAt as Tagged
  if (typeof current !== "function") return () => {}
  const base = current[ORIGINAL]
  const original = base ?? current
  const own = base ? current[OWN] === true : Object.prototype.hasOwnProperty.call(renderer, "getLinkAt")
  const patched: Tagged = function (this: unknown, x: number, y: number) {
    const href = original.call(this, x, y)
    if (!href) return href
    try {
      if (open(href)) return null
    } catch {
      // Never swallow a click because the handler failed; the host can still
      // report what it was going to do with the link.
    }
    return href
  }
  patched[ORIGINAL] = original
  patched[OWN] = own
  renderer.getLinkAt = patched
  return () => {
    if (renderer.getLinkAt !== patched) return
    if (own) renderer.getLinkAt = original
    else delete (renderer as { getLinkAt?: LinkLookup }).getLinkAt
  }
}
