import { effect as _$effect } from "@opentui/solid";
import { insert as _$insert } from "@opentui/solid";
import { memo as _$memo } from "@opentui/solid";
import { setProp as _$setProp } from "@opentui/solid";
import { createElement as _$createElement } from "@opentui/solid";
/** @jsxImportSource @opentui/solid */

import { createEffect, createSignal, onCleanup } from "solid-js";
import { MARQUEE_DELAY, MARQUEE_INTERVAL, marqueeFrame, marqueeOverflows } from "../lib/marquee.js";

/**
 * A label that scrolls through its text while hovered when it does not fit.
 * It renders the normal text (and the host's ellipsis) when idle, so nothing
 * changes until the pointer rests on the row.
 */
export function MarqueeText(props) {
  const [offset, setOffset] = createSignal(0);
  createEffect(() => {
    if (!props.active || !marqueeOverflows(props.text, props.width)) {
      setOffset(0);
      return;
    }
    setOffset(0);
    let interval;
    const delay = setTimeout(() => {
      setOffset(1);
      interval = setInterval(() => setOffset(value => value + 1), MARQUEE_INTERVAL);
    }, MARQUEE_DELAY);
    onCleanup(() => {
      clearTimeout(delay);
      if (interval) clearInterval(interval);
    });
  });
  return (() => {
    var _el$ = _$createElement("text");
    _$setProp(_el$, "wrapMode", "none");
    _$setProp(_el$, "truncate", true);
    _$setProp(_el$, "flexShrink", 0);
    _$insert(_el$, (() => {
      var _c$ = _$memo(() => offset() === 0);
      return () => _c$() ? props.text : marqueeFrame(props.text, props.width, offset());
    })());
    _$effect(_p$ => {
      var _v$ = props.fg,
        _v$2 = props.attributes;
      _v$ !== _p$.e && (_p$.e = _$setProp(_el$, "fg", _v$, _p$.e));
      _v$2 !== _p$.t && (_p$.t = _$setProp(_el$, "attributes", _v$2, _p$.t));
      return _p$;
    }, {
      e: undefined,
      t: undefined
    });
    return _el$;
  })();
}