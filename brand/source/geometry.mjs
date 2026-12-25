// The logo as geometry. Every letter is built from circles and straight stems on one grid:
// x-height 2–72, baseline 71 (round letters overshoot by 1), descender 102.
export const BASELINE = 71;
export const DESCENDER = 102;
export const DOT_R = 10.5; // the dot on the i and the bite in the p: always the same circle

const STEM = 18;
const f = (n) => +n.toFixed(3);
const polar = (x, y, r, deg) => {
  const a = (deg * Math.PI) / 180;
  return [x + r * Math.cos(a), y + r * Math.sin(a)];
};
const at = ([x, y]) => `${f(x)} ${f(y)}`;

export const rect = (x, y, w, h) =>
  `M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}Z`;

/** A circle; `hole` winds it the other way so it cuts out under the nonzero fill rule. */
export const circle = (x, y, r, hole = false) => {
  const s = hole ? 0 : 1;
  return `M${f(x - r)} ${f(y)}a${r} ${r} 0 1 ${s} ${2 * r} 0a${r} ${r} 0 1 ${s} ${-2 * r} 0Z`;
};

const P = { x: 16, cx: 51, cy: 37, r: 35, stem: 20 };
export const P_STEM = { x: P.x, width: P.stem };
export const P_BOX = {
  x: P.x,
  y: P.cy - P.r,
  width: P.r * 2,
  height: DESCENDER - (P.cy - P.r),
};

/** The p. `small` drops the two little pores, for anything under 32px. */
export function markPath({ small = false } = {}) {
  const { x, cx, cy, r, stem } = P;
  const half = (2 * Math.asin(DOT_R / (2 * r)) * 180) / Math.PI;
  const biteStart = polar(cx, cy, r, -45 - half);
  const biteEnd = polar(cx, cy, r, -45 + half);
  const joinX = x + stem;
  const joinY = cy + Math.sqrt(r * r - (joinX - cx) ** 2);
  const outline =
    `M${x} ${cy}A${r} ${r} 0 0 1 ${at(biteStart)}` +
    `A${DOT_R} ${DOT_R} 0 0 0 ${at(biteEnd)}` +
    `A${r} ${r} 0 0 1 ${f(joinX)} ${f(joinY)}V${DESCENDER}H${x}Z`;
  const pores = small
    ? [[51, 37, 15.5]]
    : [
        [50, 40, 14.5],
        [46.5, 14.2, 6],
        [28.8, 27.2, 3.8],
      ];
  return outline + pores.map((p) => circle(...p, true)).join("");
}

/** Closes the sliver between stem and bowl where the p meets the waterline. */
export const JOIN_FILL = `M36 60H51V${BASELINE}H36Z`;

/** The letters after the p. The dot is separate because it can take the accent colour. */
export function letters() {
  const top = 3;
  const { cy, r } = P;
  const inner = r - STEM;
  const out = {};
  let x = 96;

  {
    const w = 60;
    const ro = w / 2;
    const ri = ro - STEM;
    const y = BASELINE + 1 - ro;
    out.u =
      `M${x} ${top}h${STEM}V${y}a${ri} ${ri} 0 0 0 ${2 * ri} 0V${top}h${STEM}V${y}` +
      `a${ro} ${ro} 0 0 1 ${-w} 0Z`;
    x += w + 13;
  }
  {
    const gap = 19;
    const w = 2 * STEM + gap;
    const ro = w / 2;
    const ri = gap / 2;
    const y = top - 1 + ro;
    const arch = (ax) =>
      `M${ax} ${y}a${ro} ${ro} 0 0 1 ${w} 0V${BASELINE}h${-STEM}V${y}` +
      `a${ri} ${ri} 0 0 0 ${-gap} 0V${BASELINE}h${-STEM}Z`;
    out.m = arch(x) + arch(x + STEM + gap);
    x += 3 * STEM + 2 * gap + 13;
  }
  {
    out.i = rect(x, top, STEM, BASELINE - top);
    out.dot = circle(x + STEM / 2, -13, DOT_R);
    x += STEM + 10;
  }
  {
    const cx = x + r;
    out.c =
      `M${at(polar(cx, cy, r, 44))}A${r} ${r} 0 1 1 ${at(polar(cx, cy, r, -44))}` +
      `L${at(polar(cx, cy, inner, -44))}A${inner} ${inner} 0 1 0 ${at(polar(cx, cy, inner, 44))}Z`;
    x += 2 * r + 2;
  }
  {
    const cx = x + r;
    const barTop = cy - 4.5;
    const barBottom = cy + 6.5;
    const reach = (radius, y) => Math.sqrt(radius * radius - (y - cy) ** 2);
    out.e =
      `M${at(polar(cx, cy, r, 50))}A${r} ${r} 0 1 1 ${f(cx + reach(r, barBottom))} ${barBottom}` +
      `H${f(cx - reach(inner, barBottom))}A${inner} ${inner} 0 0 0 ${at(polar(cx, cy, inner, 50))}Z` +
      `M${f(cx - reach(inner, barTop))} ${barTop}H${f(cx + reach(inner, barTop))}` +
      `A${inner} ${inner} 0 0 0 ${f(cx - reach(inner, barTop))} ${barTop}Z`;
    x += 2 * r;
  }
  return {
    body: out.u + out.m + out.i + out.c + out.e,
    dot: out.dot,
    right: x,
  };
}

export const WORD_BOX = {
  x: 16,
  y: -23.5,
  width: letters().right - 16,
  height: DESCENDER + 23.5,
};
