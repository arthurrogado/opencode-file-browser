// Unit tests for the navigation rules that caused the "stuck in navigate mode"
// bug: a parent row when inside a folder, go-up targets, and collapse meaning
// "back to the project root" in navigate mode. They run against the built
// modules, so they cover exactly what ships.
import test from "node:test"
import assert from "node:assert/strict"
import { homedir } from "node:os"

const { navigateRows, upTarget, collapseTarget, isNavigate } = await import("../dist/lib/navigation.js")
const { fileLinkTarget, installFileLinks } = await import("../dist/lib/links.js")
const { textWidth, marqueeOverflows, marqueeFrame } = await import("../dist/lib/marquee.js")
const { isTransportError, describeTreeError } = await import("../dist/lib/errors.js")

const entries = [
  { path: "src/app.ts", type: "file" },
  { path: "src/lib", type: "directory" },
]

test("navigateRows at the project root has no parent row", () => {
  const rows = navigateRows("", entries)
  assert.equal(rows.length, 2)
  assert.equal(rows.some((row) => row.parent), false)
  assert.deepEqual(
    rows.map((row) => row.path),
    ["src/app.ts", "src/lib"],
  )
})

test("navigateRows inside a folder prepends a '..' parent row", () => {
  const rows = navigateRows("src", entries)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], { path: "..", type: "directory", depth: 0, parent: true })
  assert.deepEqual(
    rows.slice(1).map((row) => row.path),
    ["src/app.ts", "src/lib"],
  )
})

test("navigateRows never mutates the caller's entries", () => {
  navigateRows("src", entries)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].path, "src/app.ts")
})

test("upTarget walks one level and stops at the root", () => {
  assert.equal(upTarget("src/lib"), "src")
  assert.equal(upTarget("src"), "")
  assert.equal(upTarget(""), "")
})

test("upTarget with all=true always lands on the project root", () => {
  assert.equal(upTarget("src/lib", true), "")
  assert.equal(upTarget("src", true), "")
  assert.equal(upTarget("", true), "")
})

test("collapse in navigate mode targets the project root", () => {
  assert.equal(collapseTarget("navigate", "src/lib"), "")
  assert.equal(collapseTarget("navigate", ""), "")
})

test("collapse in expand mode leaves the tree to the caller", () => {
  assert.equal(collapseTarget("expand", "src/lib"), null)
  assert.equal(collapseTarget("expand", ""), null)
})

test("only the navigate value enables navigation mode", () => {
  assert.equal(isNavigate("navigate"), true)
  assert.equal(isNavigate("expand"), false)
  assert.equal(isNavigate("collapsed"), false)
  assert.equal(isNavigate("all"), false)
})

// --- file links from Markdown/transcripts ----------------------------------

const base = "/work/project"
const files = new Set([
  "/work/project/wiki/pages/a.md",
  "/work/project/space name.md",
  "/work/outside.md",
  `${homedir()}/notes.md`,
])
const exists = (candidate) => files.has(candidate)

test("fileLinkTarget resolves a project-relative link", () => {
  assert.deepEqual(fileLinkTarget("wiki/pages/a.md", base, exists), { path: "/work/project/wiki/pages/a.md" })
})

test("fileLinkTarget resolves ./ and ../ and absolute paths", () => {
  assert.deepEqual(fileLinkTarget("./space name.md", base, exists), { path: "/work/project/space name.md" })
  assert.deepEqual(fileLinkTarget("../outside.md", base, exists), { path: "/work/outside.md" })
  assert.deepEqual(fileLinkTarget("/work/project/wiki/pages/a.md", base, exists), { path: "/work/project/wiki/pages/a.md" })
})

test("fileLinkTarget decodes URL escapes and drops fragments and queries", () => {
  assert.deepEqual(fileLinkTarget("space%20name.md", base, exists), { path: "/work/project/space name.md" })
  assert.deepEqual(fileLinkTarget("wiki/pages/a.md#usage", base, exists), { path: "/work/project/wiki/pages/a.md" })
  assert.deepEqual(fileLinkTarget("wiki/pages/a.md?plain=1", base, exists), { path: "/work/project/wiki/pages/a.md" })
})

test("fileLinkTarget expands the home directory", () => {
  const target = fileLinkTarget("~/notes.md", base, exists)
  assert.deepEqual(target, { path: `${homedir()}/notes.md` })
})

test("fileLinkTarget accepts file:// URLs", () => {
  assert.deepEqual(fileLinkTarget("file:///work/project/wiki/pages/a.md", base, exists), {
    path: "/work/project/wiki/pages/a.md",
  })
})

test("fileLinkTarget leaves web and unknown links alone", () => {
  assert.equal(fileLinkTarget("https://example.com/a.md", base, exists), undefined)
  assert.equal(fileLinkTarget("mailto:someone@example.com", base, exists), undefined)
  assert.equal(fileLinkTarget("missing.md", base, exists), undefined)
  assert.equal(fileLinkTarget("#section", base, exists), undefined)
  assert.equal(fileLinkTarget("   ", base, exists), undefined)
})

test("installFileLinks consumes only links the handler accepts", () => {
  const seen = []
  const renderer = { getLinkAt: () => "wiki/pages/a.md" }
  const stop = installFileLinks(renderer, (href) => {
    seen.push(href)
    return href === "wiki/pages/a.md"
  })
  assert.equal(renderer.getLinkAt(1, 2), null)
  assert.deepEqual(seen, ["wiki/pages/a.md"])
  stop()
  assert.equal(renderer.getLinkAt(1, 2), "wiki/pages/a.md")
})

test("installFileLinks passes through links the handler rejects or throws on", () => {
  const renderer = { getLinkAt: () => "https://example.com" }
  const stop = installFileLinks(renderer, () => {
    throw new Error("boom")
  })
  assert.equal(renderer.getLinkAt(0, 0), "https://example.com")
  stop()
})

test("installFileLinks lets a newer wrapper win when an older one is cleaned up", () => {
  const renderer = { getLinkAt: () => "a.md" }
  const stopOld = installFileLinks(renderer, () => true)
  const stopNew = installFileLinks(renderer, () => true)
  stopOld()
  assert.equal(renderer.getLinkAt(0, 0), null)
  stopNew()
  assert.equal(renderer.getLinkAt(0, 0), "a.md")
})

// --- marquee label on hover ------------------------------------------------

test("textWidth counts wide characters and emoji as two cells", () => {
  assert.equal(textWidth("pasta/"), 6)
  assert.equal(textWidth("名前"), 4)
  assert.equal(textWidth("🎉"), 2)
})

test("marqueeOverflows compares the text width with the column", () => {
  assert.equal(marqueeOverflows("abcdef", 6), false)
  assert.equal(marqueeOverflows("abcdef", 5), true)
  assert.equal(marqueeOverflows("名前", 3), true)
  assert.equal(marqueeOverflows("abcdef", 0), false)
})

test("marqueeFrame returns the prefix before it starts moving", () => {
  assert.equal(marqueeFrame("abcdef", 4, 0), "abcd")
  assert.equal(marqueeFrame("abcdef", 0, 0), "")
})

test("marqueeFrame walks the text by cells", () => {
  assert.equal(marqueeFrame("abcdef", 4, 2), "cdef")
  assert.equal(marqueeFrame("abcdef", 4, 4), "ef ·")
})

test("marqueeFrame never splits a wide character", () => {
  assert.equal(marqueeFrame("名前", 3, 0), "名")
  assert.equal(marqueeFrame("名前", 3, 2), "前 ")
})

// --- explorer errors -------------------------------------------------------

test("transport failures are recognised from the host client", () => {
  assert.equal(isTransportError(new Error("Transport: ECONNREFUSED: Unable to connect. Is the computer able to access the url?")), true)
  assert.equal(isTransportError(new Error("fetch failed")), true)
  assert.equal(isTransportError(new Error("ECONNRESET")), true)
  assert.equal(isTransportError(new Error("EACCES: permission denied, scandir '/root'")), false)
  assert.equal(isTransportError(undefined), false)
})

test("a lost server reads as a connection problem, not an empty folder", () => {
  const text = describeTreeError(new Error("Transport: ECONNREFUSED: Unable to connect. Is the computer able to access the url?"))
  assert.match(text, /Offline: cannot reach the OpenCode server/)
  assert.match(text, /ECONNREFUSED/)
  assert.match(text, /F5/)
  assert.doesNotMatch(text, /Transport:/)
})

test("the transport message stays short enough for the tree column", () => {
  const text = describeTreeError(new Error("Transport: ECONNREFUSED: Unable to connect. Is the computer able to access the url?"))
  assert.ok(text.split("\n").length <= 3)
  assert.ok(text.length < 90)
})

test("other failures keep the original message and the retry hint", () => {
  const text = describeTreeError(new Error("EACCES: permission denied"))
  assert.match(text, /permission denied/)
  assert.match(text, /F5 retries/)
})

test("an empty failure still says something useful", () => {
  assert.match(describeTreeError(new Error("")), /F5 retries/)
  assert.match(describeTreeError(undefined), /F5 retries/)
})
