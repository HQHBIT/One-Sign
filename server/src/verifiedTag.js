// ============================================================
//   THE "DIGITALLY VERIFIED" BUTTON UNDER A SIGNATURE (HQHB)
//   ------------------------------------------------------------
//   Owner, 2027-01-01: a button like Adobe's rather than a grey number, and
//   "dynamic as per the size of the signatures — it cannot be the same for each
//   and every document, it will disrupt the document."
//
//   So the signature and its button SHARE the box the requestor drew: both are
//   always inside it and nothing around the box is ever covered. The button
//   follows the signature's size, and says less as it gets smaller:
//
//     two    "Digitally verified" over the sign number
//     one    "Digitally verified"
//     short  "Verified"
//     tick   the tick alone
//
//   It links to the public check page (routes/verify.js), which answers from the
//   register. The ink itself proves nothing — anyone can draw a green button —
//   and that page is where the reader finds out.
// ============================================================
import { PDFString, PDFHexString, rgb, degrees } from "pdf-lib";

const GREEN = rgb(0.122, 0.42, 0.227), WHITE = rgb(1, 1, 1), PALE = rgb(0.89, 0.95, 0.91);

/**
 * Where the signature and its button go in a box `w` × `h` points, measured from
 * the box's own bottom-left corner. `aspect` is the signature's width ÷ height.
 * `bold` / `font` are pdf-lib fonts (only widthOfTextAtSize is used).
 */
export function layoutVerified({ w, h: full, aspect, signNo, bold, font }) {
  const a = aspect > 0 ? aspect : 1;
  const edge = Math.min(1.5, full * 0.05);          // clear of a form's own lines
  const h = full - 2 * edge;
  const gap = Math.min(3, h * 0.045);
  const most = Math.max(Math.min(7.5, h * 0.4), Math.min(22, h * 0.27));
  const inkH = Math.min(h - most - gap, w / a);
  const inkW = inkH * a;
  // A long flat signature is not as tall as its box: its button is slimmer too.
  const H = Math.min(most, Math.max(9, inkH * 0.62), w);

  const make = (kind, lines) => {
    const r = H * (kind === "two" ? 0.3 : 0.32), pad = H * 0.24, space = H * 0.2;
    const text = Math.max(...lines.map((l) => l.f.widthOfTextAtSize(l.text, l.size)));
    return { kind, h: H, w: pad + 2 * r + space + text + pad * 1.15, r, pad, space, lines };
  };
  const words = [];
  if (H >= 13) words.push(make("two", [{ text: "Digitally verified", f: bold, size: H * 0.385 }, { text: String(signNo), f: font, size: H * 0.295 }]));
  // Smaller than this and the words are a smudge, so fewer words, larger.
  if (H >= 8.5) words.push(make("one", [{ text: "Digitally verified", f: bold, size: H * 0.58 }]));
  if (H >= 6.8) words.push(make("short", [{ text: "Verified", f: bold, size: H * (H < 8.5 ? 0.68 : 0.58) }]));
  const tag = words.find((t) => t.w <= w * 0.96) || { kind: "tick", h: H, w: H, r: H / 2, pad: 0, space: 0, lines: [] };

  const base = edge + (h - (inkH + gap + tag.h)) / 2;
  return {
    ink: { x: (w - inkW) / 2, y: base + tag.h + gap, w: inkW, h: inkH },
    tag: { ...tag, x: (w - tag.w) / 2, y: base },
  };
}

/**
 * A date the requestor placed across the lower part of the signature's box would
 * land on the button, so the pair is laid out in the part above it. Works on the
 * app's %-coordinates (y from the top).
 */
export function clearOfDates(s, stamps = []) {
  let h = Number(s.h);
  for (const d of stamps) {
    if (d.type !== "date" || (d.page || 1) !== (s.page || 1)) continue;
    const across = d.x < s.x + s.w && d.x + d.w > s.x;
    const into = d.y - s.y;
    if (across && into >= s.h * 0.5 && into < h) h = into;
  }
  return h === Number(s.h) ? s : { ...s, h };
}

/** Draws the signature and its button in `place` (pdf.js placeInRotatedPage). */
export function drawVerified(pdf, page, img, place, { signNo, bold, font, url = null }) {
  const L = layoutVerified({ w: place.width, h: place.height, aspect: img.width / img.height, signNo, bold, font });
  const angle = (typeof place.rotate === "object" ? place.rotate.angle : place.rotate) || 0;
  const rad = (angle * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad), rotate = degrees(angle);
  // From the box's own frame into the page, so a turned page gets it upright.
  const at = (x, y) => ({ x: place.x + x * cos - y * sin, y: place.y + x * sin + y * cos });

  page.drawImage(img, { ...at(L.ink.x, L.ink.y), width: L.ink.w, height: L.ink.h, rotate });

  const t = L.tag, tick = t.kind === "tick", R = tick ? t.h / 2 : t.h * 0.2;
  page.drawSvgPath(
    `M${R} 0H${t.w - R}Q${t.w} 0 ${t.w} ${R}V${t.h - R}Q${t.w} ${t.h} ${t.w - R} ${t.h}H${R}Q0 ${t.h} 0 ${t.h - R}V${R}Q0 0 ${R} 0Z`,
    { ...at(t.x, t.y + t.h), color: GREEN, rotate });
  const c = at(t.x + t.pad + t.r, t.y + t.h / 2), r = t.r;
  if (!tick) page.drawCircle({ ...c, size: r, color: WHITE });
  page.drawSvgPath(`M${-r * 0.45} ${r * 0.03}l${r * 0.32} ${r * 0.32} ${r * 0.6} ${-r * 0.64}`,
    { ...c, borderColor: tick ? WHITE : GREEN, borderWidth: r * 0.26, rotate });

  const tx = t.x + t.pad + 2 * t.r + t.space;
  const write = (l, y, color) => page.drawText(l.text, { ...at(tx, t.y + y), size: l.size, font: l.f, color, rotate });
  if (t.kind === "two") { write(t.lines[0], t.h * 0.53, WHITE); write(t.lines[1], t.h * 0.17, PALE); }
  else if (t.lines.length) write(t.lines[0], t.h * 0.5 - t.lines[0].size * 0.35, WHITE);

  if (url) {
    const xy = [[t.x, t.y], [t.x + t.w, t.y], [t.x, t.y + t.h], [t.x + t.w, t.y + t.h]].map(([x, y]) => at(x, y));
    const xs = xy.map((p) => p.x), ys = xy.map((p) => p.y);
    page.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: "Annot", Subtype: "Link", F: 4, Border: [0, 0, 0],
      Rect: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      Contents: PDFHexString.fromText(`Check signature ${signNo}`),
      A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
    })));
  }
  return L;
}
