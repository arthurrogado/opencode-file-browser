/** @jsxImportSource @opentui/solid */
import type { RGBA } from "@opentui/core"
import { createEffect, createSignal, onCleanup } from "solid-js"
import { MARQUEE_DELAY, MARQUEE_INTERVAL, marqueeFrame, marqueeOverflows } from "../lib/marquee.js"

/**
 * A label that scrolls through its text while hovered when it does not fit.
 * It renders the normal text (and the host's ellipsis) when idle, so nothing
 * changes until the pointer rests on the row.
 */
export function MarqueeText(props: {
  text: string
  width: number
  active: boolean
  fg?: RGBA
  attributes?: number
}) {
  const [offset, setOffset] = createSignal(0)

  createEffect(() => {
    if (!props.active || !marqueeOverflows(props.text, props.width)) {
      setOffset(0)
      return
    }
    setOffset(0)
    let interval: ReturnType<typeof setInterval> | undefined
    const delay = setTimeout(() => {
      setOffset(1)
      interval = setInterval(() => setOffset((value) => value + 1), MARQUEE_INTERVAL)
    }, MARQUEE_DELAY)
    onCleanup(() => {
      clearTimeout(delay)
      if (interval) clearInterval(interval)
    })
  })

  return (
    <text fg={props.fg} attributes={props.attributes} wrapMode="none" truncate flexShrink={0}>
      {offset() === 0 ? props.text : marqueeFrame(props.text, props.width, offset())}
    </text>
  )
}
