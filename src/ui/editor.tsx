import { Show, createMemo, createSignal, createEffect, onCleanup } from "solid-js"
import { TextAttributes, type ScrollBoxRenderable, type TextareaRenderable } from "@opentui/core"
import type { ResolvedTheme } from "@opencode/theme/tui"
import type { Settings } from "../lib/settings.js"
import { textWidth } from "../lib/marquee.js"

export type Doc = {
  readonly path: string
  readonly external: boolean
  readonly text: string
  readonly original: string
  readonly type: string
  readonly markdown: boolean
  readonly truncated: boolean
  readonly readOnly: boolean
  /** A unified diff (git output) instead of a file buffer. */
  readonly diff?: boolean
  /** File behind a diff tab, for the "open the real file" toggle. */
  readonly rawPath?: string
  /** Too large to render; only metadata is shown. */
  readonly oversize?: boolean
  readonly lines?: number
}

export const isDirty = (doc: Doc) => (doc.diff ? false : doc.text !== doc.original)

const gutterWidth = (lines: number) => Math.max(4, String(lines).length + 2)

const KEYWORDS = new Set(
  "abstract as async await break case catch class const continue debugger default delete do else enum export extends false finally for from function get if implements import in instanceof interface let new null of private protected public readonly return set static super switch this throw true try type typeof undefined var void while yield".split(
    " ",
  ),
)

type Token = readonly [number, number, string]

/**
 * Cheap per-line tokenizer. The host textarea has no tree-sitter integration,
 * so edit mode keeps colours through extmarks instead of the renderer's
 * highlighter. Only the common languages get real rules; everything else gets
 * comments/strings/numbers.
 */
function tokenize(line: string, type: string): Token[] {
  const tokens: Token[] = []
  const push = (start: number, end: number, kind: string) => {
    if (end > start) tokens.push([start, end, kind])
  }
  const markdown = type === "markdown"
  const python = type === "python" || type === "bash"
  const hashComments = python || type === "yaml" || type === "toml" || type === "ruby"

  if (markdown) {
    const heading = /^(#{1,6})\s+.*$/.exec(line)
    if (heading) {
      push(0, line.length, "keyword")
      return tokens
    }
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      push(fence.index, fence.index + fence[0].trim().length, "type")
      return tokens
    }
    for (const match of line.matchAll(/(`[^`]+`)|(\[[^\]]*\]\([^)]*\))|(\*\*[^*]+\*\*)|(\*[^*]+\*)/g)) {
      const kind = match[1] ? "string" : match[2] ? "function" : "keyword"
      push(match.index!, match.index! + match[0].length, kind)
    }
    return tokens
  }

  const pattern =
    /(\/\/.*$|#.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)|([{}()[\];,.:=+\-*/<>!&|?]+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(line))) {
    const [text, , stringValue, number, word, punct] = match
    const start = match.index
    if (match[1] && (match[1].startsWith("//") || match[1].startsWith("#") || match[1].startsWith("/*"))) {
      // `#` is only a comment when the language says so; otherwise it is a
      // private field or a CSS colour and must be left alone.
      if (hashComments || match[1].startsWith("//") || match[1].startsWith("/*")) {
        push(start, start + text.length, "comment")
        break
      }
    }
    if (stringValue) push(start, start + text.length, "string")
    else if (number) push(start, start + text.length, "number")
    else if (word) {
      if (KEYWORDS.has(word)) push(start, start + text.length, "keyword")
      else if (/^[A-Z]/.test(word)) push(start, start + text.length, "type")
      else if (line[pattern.lastIndex] === "(") push(start, start + text.length, "function")
    } else if (punct) push(start, start + text.length, "punctuation")
  }
  return tokens
}

function Gutter(props: { theme: ResolvedTheme; lines: number; start: number; height: number }) {
  const text = () => {
    const first = Math.max(0, props.start)
    const total = Math.max(1, props.height)
    const last = Math.min(props.lines, first + total)
    const values: string[] = []
    for (let line = first + 1; line <= last; line++) values.push(String(line).padStart(gutterWidth(props.lines) - 1, " ") + " ")
    return values.join("\n") || " "
  }
  return (
    <box width={gutterWidth(props.lines)} flexShrink={0} flexDirection="column">
      <text fg={props.theme.text.muted} wrapMode="none" selectable={false}>
        {text()}
      </text>
    </box>
  )
}

/** One-column scroll indicator drawn from the absolute scroll position. */
function ScrollBar(props: { theme: ResolvedTheme; start: number; total: number; viewport: number; height: number }) {
  const S = "\u2588"
  const text = () => {
    const height = Math.max(1, props.height)
    if (props.total <= props.viewport || props.viewport <= 0) return "░".repeat(height)
    const thumb = Math.max(1, Math.round((props.viewport / props.total) * height))
    const max = props.total - props.viewport
    const at = Math.round((Math.max(0, Math.min(max, props.start)) / max) * (height - thumb))
    return "░".repeat(at) + S.repeat(thumb) + "░".repeat(Math.max(0, height - at - thumb))
  }
  return (
    <box width={1} flexShrink={0} flexDirection="column">
      <text fg={props.theme.text.feedback.info.base} wrapMode="none" selectable={false}>
        {text()}
      </text>
    </box>
  )
}

export function EditorView(props: {
  doc: Doc
  theme: ResolvedTheme
  syntax: any
  settings: Settings
  editing: boolean
  markdownPreview: boolean
  focused: boolean
  line?: number
  initialScroll?: number
  initialLine?: number
  initialColumn?: number
  onPosition?: (position: { scroll?: number; line?: number; column?: number }) => void
  onText: (text: string) => void
  onSave: () => void
  onToggleWrap?: () => void
  onCursor: (line: number, column: number) => void
  onLeave: () => void
  onKey?: (event: any) => boolean
  onToggleMode?: () => void
  onReady?: (api: { newline: () => void }) => void
}) {
  let contentScroll: ScrollBoxRenderable | undefined
  let textarea: TextareaRenderable | undefined
  let findInput: any
  let highlightTypeId: number | undefined
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  let mounted = true
  const mountedAt = Date.now()

  const [cursor, setCursor] = createSignal({ line: 1, column: 1 })
  const [scrollLine, setScrollLine] = createSignal(0)
  const [viewport, setViewport] = createSignal(24)
  const [contentWidth, setContentWidth] = createSignal(0)
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findStatus, setFindStatus] = createSignal("")
  const [previewLine, setPreviewLine] = createSignal(1)
  const [hOffset, setHOffset] = createSignal(0)
  const [hWidth, setHWidth] = createSignal(0)
  let hbar: any
  let codeEl: any
  let readBar: any
  const [readRows, setReadRows] = createSignal("")
  const [readMax, setReadMax] = createSignal(0)
  const [readHOffset, setReadHOffset] = createSignal(0)
  const [readBarWidth, setReadBarWidth] = createSignal(0)
  const longest = createMemo(() => {
    let max = 0
    for (const line of props.doc.text.split("\n", 5000)) max = Math.max(max, textWidth(line))
    return max
  })

  onCleanup(() => {
    mounted = false
    clearInterval(timer)
    clearTimeout(highlightTimer)
    if (textarea && !textarea.isDestroyed) {
      try {
        const cursor = textarea.logicalCursor
        props.onPosition?.({ line: cursor.row + 1, column: cursor.col + 1 })
      } catch {}
    } else if (contentScroll && !contentScroll.isDestroyed) {
      props.onPosition?.({ scroll: contentScroll.scrollTop })
    }
  })

  const lineCount = () => (props.doc.text.match(/\n/g)?.length ?? 0) + 1

  const syncViewport = () => {
    const scroll = contentScroll
    if (scroll && !scroll.isDestroyed) {
      setViewport(scroll.viewport.height)
      setContentWidth(scroll.viewport.width)
    }
    if (textarea && !textarea.isDestroyed) {
      setScrollLine(textarea.scrollY)
      setViewport(textarea.height)
      try {
        const viewport = textarea.editorView.getViewport()
        setHOffset(viewport.offsetX)
        setHWidth(viewport.width)
      } catch {}
    }
    if (scroll && !scroll.isDestroyed) {
      const total = Math.max(1, lineCount())
      const max = Math.max(1, scroll.scrollHeight - scroll.viewport.height)
      const line = Math.min(total, Math.max(1, Math.round((scroll.scrollTop / max) * (total - 1)) + 1))
      setPreviewLine(line)
      props.onPosition?.({ scroll: scroll.scrollTop, line })
      syncReadGutter()
    }
    if (codeEl && !codeEl.isDestroyed) {
      setReadMax(Math.max(0, codeEl.maxScrollX ?? 0))
      setReadHOffset(codeEl.scrollX ?? 0)
    }
    if (readBar && !readBar.isDestroyed) setReadBarWidth(readBar.width)
  }

  const codeLines = () => (codeEl && !codeEl.isDestroyed ? codeEl.lineCount : lineCount())

  // The gutter is a sibling of the scrollbox, so it stays pinned while the
  // text scrolls in either direction. getLineSources maps a visual (wrapped)
  // row back to its source line, which is what the number must show.
  const syncReadGutter = () => {
    if (!props.settings.lineNumbers) {
      setReadRows("")
      return
    }
    const scroll = contentScroll
    const code = codeEl
    if (!scroll || scroll.isDestroyed || !code || code.isDestroyed) {
      setReadRows("")
      return
    }
    const height = Math.max(1, scroll.viewport.height)
    const start = Math.max(0, Math.floor(scroll.scrollTop))
    const total = Math.max(1, code.virtualLineCount ?? code.lineCount ?? 1)
    const width = gutterWidth(codeLines())
    let sources: number[] = []
    try {
      sources = code.getLineSources?.(start, height) ?? []
    } catch {}
    const rows: string[] = []
    let previous: number | undefined
    for (let index = 0; index < height; index++) {
      const source = sources[index]
      if (start + index >= total || source === undefined) {
        rows.push(" ".repeat(width))
        previous = undefined
        continue
      }
      rows.push(source !== previous ? String(source + 1).padStart(width - 1) + " " : " ".repeat(width))
      previous = source
    }
    setReadRows(rows.join("\n"))
  }
  const timer = setInterval(syncViewport, 100)


  const focusNow = () => {
    const element = textarea
    if (!element || element.isDestroyed || !mounted) return
    try {
      element.focus()
    } catch {}
  }

  // The host reconciles focus one frame after a pane switch, so a single
  // focus() call can be undone. Retry briefly until the textarea really owns
  // the keyboard; this is what made editing "lock up" after tab navigation.
  const focusEditor = () => {
    for (const delay of [0, 24, 60, 120, 220]) setTimeout(() => {
      if (!mounted) return
      if (!props.focused || !props.editing || props.markdownPreview) return
      if (textarea && !textarea.isDestroyed && !textarea.focused) focusNow()
    }, delay)
  }

  createEffect(() => {
    // Read the reactive props *before* the ref check: reading only the plain
    // `textarea` variable would leave the effect with no dependencies and it
    // would never run again after the first (ref-less) run.
    const want = props.focused && props.editing && !props.markdownPreview
    const element = textarea
    if (want) focusEditor()
    else if (element && !element.isDestroyed) {
      try {
        element.blur()
      } catch {}
    }
  })

  // Pick up a buffer replaced from disk (F5, the context menu refresh). The
  // text compare makes this a no-op while typing, when props.doc.text already
  // matches what the textarea holds.
  createEffect(() => {
    const text = props.doc.text
    const element = textarea
    if (!element || element.isDestroyed) return
    try {
      if (element.plainText === text) return
      element.editBuffer.setText(text)
      setCursor({ line: 1, column: 1 })
      scheduleHighlight()
      syncViewport()
    } catch {}
  })

  createEffect(() => {
    props.doc.path
    setCursor({ line: 1, column: 1 })
    setScrollLine(0)
    setFindOpen(false)
    setFindQuery("")
    setTimeout(() => {
      syncViewport()
      scheduleHighlight()
    }, 40)
  })

  // Turning wrapping on and off reflows the buffer; reset the horizontal
  // offset so the text never ends up scrolled past the visible area.
  let lastWrap = props.settings.wrap
  createEffect(() => {
    const wrap = props.settings.wrap
    if (wrap === lastWrap) return
    lastWrap = wrap
    const element = textarea
    if (!element || element.isDestroyed) return
    setTimeout(() => {
      try {
        // Some hosts rebuild the buffer when the wrap mode changes; restore it
        // from the document if that left the editor blank.
        if (props.doc.text && !element.plainText) element.editBuffer.setText(props.doc.text)
        const viewport = element.editorView.getViewport()
        if (viewport.width > 0 && viewport.height > 0) {
          element.editorView.setViewport(0, viewport.offsetY, viewport.width, viewport.height, false)
        }
        syncViewport()
      } catch {}
    }, 40)
  })

  // ---------------------------------------------------------------- highlight
  function ensureType() {
    if (highlightTypeId !== undefined) return highlightTypeId
    const element = textarea
    if (!element || element.isDestroyed) return undefined
    highlightTypeId = element.extmarks.registerType("ofb-highlight")
    return highlightTypeId
  }

  function applyHighlights() {
    const element = textarea
    if (!element || element.isDestroyed) return
    if (props.settings.simple || props.markdownPreview || props.doc.diff) return
    const text = props.doc.text
    if (text.length > 200_000 || lineCount() > 3_000) return
    const typeId = ensureType()
    if (typeId === undefined) return
    try {
      for (const mark of element.extmarks.getAllForTypeId(typeId)) element.extmarks.delete(mark.id)
    } catch {}
    const style = (name: string) => {
      const id = props.syntax.getStyleId(name)
      return id === undefined ? null : id
    }
    const ids: Record<string, number | null> = {
      comment: style("comment"),
      string: style("string"),
      number: style("number"),
      keyword: style("keyword"),
      function: style("function"),
      type: style("type"),
      punctuation: style("punctuation"),
    }
    let lineStart = 0
    const lines = text.split("\n")
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!
      if (line.length <= 400) {
        for (const [start, end, kind] of tokenize(line, props.doc.type)) {
          const styleId = ids[kind]
          if (!styleId) continue
          try {
            element.extmarks.create({ start: lineStart + start, end: lineStart + end, styleId, priority: 10, typeId })
          } catch {}
        }
      }
      lineStart += line.length + 1
    }
  }

  function scheduleHighlight() {
    clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      try {
        applyHighlights()
      } catch {}
    }, 180)
  }

  // -------------------------------------------------------------- find in file
  function runFind(from = textarea?.cursorOffset ?? 0) {
    const query = findQuery()
    if (!query || !textarea) return
    const text = props.doc.text.toLowerCase()
    const needle = query.toLowerCase()
    const at = text.indexOf(needle, from)
    const found = at >= 0 ? at : text.indexOf(needle, 0)
    if (found < 0) {
      setFindStatus("not found")
      return
    }
    try {
      textarea.editBuffer.setCursorByOffset(found)
      setFindStatus(`match at ${found + 1}`)
    } catch {}
  }

  function leaveFind() {
    setFindOpen(false)
    setFindQuery("")
    setFindStatus("")
    focusEditor()
  }

  const gutter = () => props.settings.lineNumbers && !props.settings.wrap

  if (props.doc.oversize) {
    return (
      <box flexDirection="column" flexGrow={1} minHeight={0} alignItems="center" justifyContent="center" gap={1}>
        <text fg={props.theme.text.feedback.warning.base} attributes={TextAttributes.BOLD}>
          file too large to render
        </text>
        <text fg={props.theme.text.base} wrapMode="none">
          {props.doc.lines ?? "many"} lines · {props.doc.type}
        </text>
        <text fg={props.theme.text.muted} wrapMode="word">
          The TUI stays responsive by not loading it. Open it in an external editor,
          or raise the limits in src/lib/util.ts if you really need it here.
        </text>
      </box>
    )
  }

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <Show when={findOpen()}>
        <box height={1} flexShrink={0} flexDirection="row" gap={1} paddingLeft={1} paddingRight={1}>
          <text fg={props.theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none">
            find
          </text>
          <box flexGrow={1} minWidth={0}>
            <input
              ref={(element: any) => {
                findInput = element
                setTimeout(() => {
                  try {
                    element.focus()
                  } catch {}
                }, 20)
              }}
              value={findQuery()}
              placeholder="text in this file"
              backgroundColor={props.theme.background.raised.base}
              textColor={props.theme.text.base}
              onInput={(value: string) => {
                setFindQuery(value)
                setFindStatus("")
              }}
              onKeyDown={(event: any) => {
                const key = String(event.name ?? event.key ?? "").toLowerCase()
                if (key === "escape") {
                  event.preventDefault?.()
                  leaveFind()
                  return
                }
                if (key === "return") {
                  event.preventDefault?.()
                  runFind((textarea?.cursorOffset ?? 0) + 1)
                }
              }}
            />
          </box>
          <text fg={props.theme.text.muted} wrapMode="none">
            {findStatus() || "enter next · esc close"}
          </text>
        </box>
      </Show>

      <Show when={props.editing && !props.markdownPreview}>
        <box height={1} flexShrink={0} flexDirection="row" gap={2} paddingLeft={2} paddingRight={2}>
          <text fg={props.theme.text.feedback.warning.base} wrapMode="none" flexShrink={0}>
            editing
          </text>
          <text fg={props.theme.text.muted} wrapMode="none" truncate flexGrow={1}>
            ctrl+s save · ctrl+f find · esc leaves · F4 preview
          </text>
        </box>
      </Show>

      <box flexDirection="column" flexGrow={1} minHeight={0}>
        <Show when={props.editing && !props.markdownPreview}>
          <box flexDirection="row" flexGrow={1} minHeight={0}>
          <Show when={gutter()}>
            <Gutter theme={props.theme} lines={lineCount()} start={scrollLine()} height={viewport()} />
          </Show>
          <box flexGrow={1} minWidth={0} minHeight={0}>
            <textarea
              ref={(element: TextareaRenderable) => {
                textarea = element
                props.onReady?.({
                  newline: () => {
                    if (!element || element.isDestroyed) return
                    try {
                      element.editBuffer.newLine()
                      props.onText(element.plainText)
                      scheduleHighlight()
                      syncViewport()
                    } catch {}
                  },
                })
                setTimeout(() => {
                  if (element && !element.isDestroyed) {
                    try {
                      if (props.initialLine) {
                        element.editBuffer.setCursor((props.initialLine ?? 1) - 1, (props.initialColumn ?? 1) - 1)
                      }
                    } catch {}
                    if (props.focused) focusEditor()
                  }
                  scheduleHighlight()
                  syncViewport()
                }, 30)
              }}
              initialValue={props.doc.text}
              syntaxStyle={props.syntax}
              wrapMode={props.settings.wrap ? "word" : "none"}
              backgroundColor={props.theme.background.base}
              textColor={props.theme.text.base}
              focusedTextColor={props.theme.text.base}
              focusedBackgroundColor={props.theme.background.base}
              onContentChange={() => {
                if (!textarea || textarea.isDestroyed) return
                const next = textarea.plainText
                if (next === "" && props.doc.text !== "") return
                props.onText(next)
                scheduleHighlight()
                syncViewport()
              }}
              onCursorChange={(event: { line: number; visualColumn: number }) => {
                setCursor({ line: event.line + 1, column: event.visualColumn + 1 })
                props.onCursor(event.line + 1, event.visualColumn + 1)
                props.onPosition?.({ line: event.line + 1, column: event.visualColumn + 1 })
                syncViewport()
              }}
              onKeyDown={(event: any) => {
                // A key that opened this document can still be dispatched after
                // the textarea mounts; don't let it land in the buffer.
                if (Date.now() - mountedAt < 120) {
                  event.preventDefault?.()
                  event.stopPropagation?.()
                  return
                }
                const key = String(event.name ?? event.key ?? "").toLowerCase()
                const ctrl = !!(event.ctrl || event.meta)
                if (key === "return") {
                  event.preventDefault?.()
                  event.stopPropagation?.()
                  try {
                    textarea?.editBuffer.newLine()
                    props.onText(textarea?.plainText ?? props.doc.text)
                    scheduleHighlight()
                  } catch {}
                  return
                }
                if (ctrl && key === "f") {
                  event.preventDefault?.()
                  event.stopPropagation?.()
                  setFindOpen(true)
                  return
                }
                if (!props.onKey) return
                if (!props.onKey(event)) return
                event.preventDefault?.()
                event.stopPropagation?.()
                if (key === "escape" || key === "tab") textarea?.blur()
              }}
              onMouseDown={(event: any) => {
                if (event.button !== 0) return
                event.stopPropagation?.()
                const element = textarea
                if (!element || element.isDestroyed) return
                focusNow()
                try {
                  const row = Math.floor(event.y - element.screenY) + element.scrollY
                  const col = Math.max(0, Math.floor(event.x - element.screenX))
                  element.editBuffer.setCursor(Math.max(0, row), col)
                  syncViewport()
                } catch {}
              }}
              onMouseScroll={() => setTimeout(syncViewport, 0)}
            />
          </box>
          <ScrollBar theme={props.theme} start={scrollLine()} total={lineCount()} viewport={viewport()} height={viewport()} />
          </box>
          <Show when={!props.settings.wrap && longest() > hWidth() && hWidth() > 0}>
            <box height={1} flexShrink={0} flexDirection="row">
              <box width={gutter() ? gutterWidth(lineCount()) : 0} flexShrink={0} />
              <box
                ref={(element: any) => (hbar = element)}
                flexGrow={1}
                onMouseUp={(event: any) => {
                  if (event.button !== 0 || !hbar || !textarea || textarea.isDestroyed) return
                  event.stopPropagation?.()
                  const width = Math.max(1, hbar.width)
                  const x = Math.max(0, Math.min(width, event.x - hbar.screenX))
                  const requested = Math.round((x / width) * Math.max(1, longest()))
                  try {
                    const row = textarea.logicalCursor.row
                    const line = props.doc.text.split("\n")[row] ?? ""
                    // The last cell means the real end, not 97% of it.
                    const target = x / width > 0.97 ? textWidth(line) : Math.min(requested, textWidth(line))
                    textarea.editBuffer.setCursor(row, target)
                    syncViewport()
                  } catch {}
                  focusNow()
                }}
              >
                <text fg={props.theme.text.feedback.info.base} wrapMode="none" selectable={false}>
                  {(() => {
                    const width = Math.max(1, hbar?.width ?? hWidth())
                    const total = Math.max(1, longest())
                    const visible = Math.max(1, hWidth())
                    const thumb = Math.max(1, Math.round((visible / total) * width))
                    const span = Math.max(1, total - visible)
                    const at = Math.round((Math.min(span, hOffset()) / span) * (width - thumb))
                    return "░".repeat(Math.max(0, at)) + "█".repeat(thumb) + "░".repeat(Math.max(0, width - at - thumb))
                  })()}
                </text>
              </box>
            </box>
          </Show>
        </Show>

        <Show when={!props.editing || props.markdownPreview}>
          <Show
            when={props.doc.markdown && props.markdownPreview}
            fallback={
              <Show
                when={props.doc.diff}
                fallback={
                  <box flexDirection="column" flexGrow={1} minHeight={0}>
                    <box flexDirection="row" flexGrow={1} minHeight={0}>
                      <Show when={props.settings.lineNumbers}>
                        <box width={gutterWidth(codeLines())} flexShrink={0} flexDirection="column">
                          <text fg={props.theme.text.muted} wrapMode="none" selectable={false}>
                            {readRows()}
                          </text>
                        </box>
                      </Show>
                      <scrollbox
                        ref={(element: ScrollBoxRenderable) => {
                          contentScroll = element
                          setTimeout(() => {
                            if (element && !element.isDestroyed) {
                              const target = props.initialScroll ?? (props.initialLine ? Math.max(0, props.initialLine - 1) : 0)
                              if (target) element.scrollTo(target)
                            }
                            syncViewport()
                          }, 40)
                        }}
                        flexGrow={1}
                        minHeight={0}
                        scrollX={false}
                        horizontalScrollbarOptions={{ visible: false }}
                        verticalScrollbarOptions={{ visible: true }}
                        onMouseScroll={() => setTimeout(syncViewport, 0)}
                      >
                        <code
                          ref={(element: any) => {
                            codeEl = element
                            setTimeout(syncViewport, 0)
                          }}
                          content={props.doc.text}
                          filetype={props.doc.type}
                          syntaxStyle={props.syntax}
                          wrapMode={props.settings.wrap ? "word" : "none"}
                          width={Math.max(1, contentWidth() - 2)}
                        />
                      </scrollbox>
                    </box>
                    <Show when={!props.settings.wrap && readMax() > 0 && contentWidth() > 0}>
                      <box height={1} flexShrink={0} flexDirection="row">
                        <box width={props.settings.lineNumbers ? gutterWidth(codeLines()) : 0} flexShrink={0} />
                        <box
                          ref={(element: any) => (readBar = element)}
                          flexGrow={1}
                          onMouseUp={(event: any) => {
                            if (event.button !== 0 || !codeEl || codeEl.isDestroyed) return
                            event.stopPropagation?.()
                            const width = Math.max(1, readBar?.width ?? contentWidth())
                            const x = Math.max(0, Math.min(width, event.x - readBar.screenX))
                            // The last cell of the track means the real end; the
                            // host clips two cells before the scrollbar.
                            const target = x / width > 0.97 ? readMax() + 2 : Math.round((x / width) * readMax())
                            codeEl.scrollX = target
                            syncViewport()
                          }}
                        >
                          <text fg={props.theme.text.feedback.info.base} wrapMode="none" selectable={false}>
                            {(() => {
                              const width = Math.max(1, readBarWidth() || contentWidth())
                              const total = readMax() + Math.max(1, contentWidth())
                              const visible = Math.max(1, contentWidth())
                              const thumb = Math.max(1, Math.round((visible / total) * width))
                              const span = Math.max(1, readMax())
                              const at = Math.round((Math.min(span, readHOffset()) / span) * (width - thumb))
                              return "░".repeat(Math.max(0, at)) + "█".repeat(thumb) + "░".repeat(Math.max(0, width - at - thumb))
                            })()}
                          </text>
                        </box>
                      </box>
                    </Show>
                  </box>
                }
              >
                <scrollbox flexGrow={1} minHeight={0} verticalScrollbarOptions={{ visible: true }}>
                  <diff diff={props.doc.text} view="unified" filetype={props.doc.type} syntaxStyle={props.syntax} wrapMode="none" />
                </scrollbox>
              </Show>
            }
          >
            <scrollbox
              ref={(element: ScrollBoxRenderable) => {
                contentScroll = element
                setTimeout(() => {
                  if (element && !element.isDestroyed) {
                    const target = props.initialScroll ?? (props.initialLine ? Math.max(0, props.initialLine - 1) : 0)
                    if (target) element.scrollTo(target)
                  }
                  syncViewport()
                }, 40)
              }}
              flexGrow={1}
              minHeight={0}
              verticalScrollbarOptions={{ visible: true }}
            >
              <box paddingLeft={1} paddingRight={1} flexShrink={0}>
                <markdown content={props.doc.text} syntaxStyle={props.syntax} conceal fg={props.theme.markdown.text} bg={props.theme.background.base} />
              </box>
            </scrollbox>
          </Show>
        </Show>
      </box>

      <Show when={props.doc.truncated}>
        <box height={1} flexShrink={0} paddingLeft={2}>
          <text fg={props.theme.text.feedback.warning.base} wrapMode="none">
            truncated for display · open with an external editor for the full file
          </text>
        </box>
      </Show>

      <box height={1} flexShrink={0} flexDirection="row" gap={2} paddingLeft={2} paddingRight={2}>
        <text
          fg={props.theme.text.action.primary.selected}
          wrapMode="none"
          flexShrink={0}
          onMouseUp={(event: any) => {
            if (event.button !== 0) return
            event.stopPropagation?.()
            props.onToggleMode?.()
          }}
        >
          {props.editing ? "edit" : props.doc.diff ? "diff" : props.markdownPreview && props.doc.markdown ? "preview" : "read"}
        </text>
        <text fg={props.theme.text.muted} wrapMode="none" flexShrink={0}>
          {props.doc.type}
        </text>
        <text fg={props.theme.text.muted} wrapMode="none" flexShrink={0}>
          {props.editing ? `Ln ${cursor().line}, Col ${cursor().column}` : `Ln ${previewLine()}/${lineCount()}`}
        </text>
        <text fg={isDirty(props.doc) ? props.theme.text.feedback.warning.base : props.theme.text.muted} wrapMode="none" flexShrink={0}>
          {isDirty(props.doc) ? "unsaved" : "saved"}
        </text>
        <text fg={props.theme.text.muted} wrapMode="none" truncate flexGrow={1} minWidth={0}>
          {props.doc.external ? "external" : ""}
        </text>
        <Show when={props.editing || !props.doc.markdown || !props.markdownPreview}>
          <text
            fg={props.settings.wrap ? props.theme.text.action.primary.selected : props.theme.text.muted}
            wrapMode="none"
            flexShrink={0}
            onMouseUp={(event: any) => {
              if (event.button !== 0) return
              event.stopPropagation?.()
              props.onToggleWrap?.()
            }}
          >
            {props.settings.wrap ? "wrap" : "nowrap"}
          </text>
        </Show>
      </box>
    </box>
  )
}
