// Text that is too long for its column scrolls on hover, like the session tab
// labels in the OpenCode TUI: hold the pointer over an item and the name walks
// through the available width so the whole thing can be read.

export const MARQUEE_DELAY = 600;
export const MARQUEE_INTERVAL = 80;
const GAP = " · ";
const segmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme"
});

// Full-width blocks and the emoji planes. Good enough for file names: without
// it, a CJK name would be cut in half by the marquee window.
const WIDE = [[0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd]];
const isWide = codePoint => WIDE.some(([from, to]) => codePoint >= from && codePoint <= to);
const graphemeWidth = value => {
  const codePoint = value.codePointAt(0) ?? 0;
  if (!codePoint) return 0;
  // Controls and combining marks take no cell of their own.
  if (codePoint < 0x20 || codePoint >= 0x7f && codePoint < 0xa0) return 0;
  if (codePoint >= 0x300 && codePoint <= 0x36f || codePoint >= 0x200b && codePoint <= 0x200f) return 0;
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return 0;
  return isWide(codePoint) ? 2 : 1;
};
const cellsOf = value => Array.from(segmenter.segment(value), part => ({
  value: part.segment,
  width: graphemeWidth(part.segment)
}));
const widthOf = cells => cells.reduce((total, cell) => total + cell.width, 0);

/** Width in terminal cells, counting wide characters as two. */
export const textWidth = value => widthOf(cellsOf(value));
const prefix = (cells, width) => {
  let used = 0;
  let out = "";
  for (const cell of cells) {
    if (used + cell.width > width) break;
    used += cell.width;
    out += cell.value;
  }
  return out;
};

/** True when the text does not fit in `width` cells and should scroll. */
export const marqueeOverflows = (value, width) => width > 0 && textWidth(value) > width;

/**
 * The visible slice at `offset` cells. Past the end of the text the window
 * wraps through " · " so the loop reads as one continuous line.
 */
export function marqueeFrame(value, width, offset) {
  if (width <= 0) return "";
  const text = cellsOf(value);
  if (widthOf(text) <= width || offset <= 0) return prefix(text, width);
  const loop = [...text, ...cellsOf(GAP)];
  const cycle = widthOf(loop);
  let start = offset % cycle;
  let index = 0;
  while (index < loop.length && start >= loop[index].width) {
    start -= loop[index].width;
    index += 1;
  }
  let used = 0;
  let out = "";
  for (let step = 0; step < loop.length; step += 1) {
    const cell = loop[(index + step) % loop.length];
    if (used + cell.width > width) break;
    used += cell.width;
    out += cell.value;
  }
  return out;
}