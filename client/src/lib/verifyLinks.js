// The "Digitally verified" buttons on a page, as places to click, in % of the
// page as shown. Only a link to a sign number counts, and only the NUMBER is
// kept: a document somebody uploads can carry a link to anywhere, and it must
// not become a button inside SignFlow.
const NUMBER = /\/verify\/(SF-\d{4}-\d{6}(?:-[0-9A-F]{4})?)$/i;

export function verifyLinksOf(annotations, viewport) {
  const out = [];
  for (const a of annotations || []) {
    const m = a.subtype === "Link" && NUMBER.exec(a.url || a.unsafeUrl || "");
    if (!m) continue;
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
    out.push({
      no: m[1].toUpperCase(),
      x: (Math.min(x1, x2) / viewport.width) * 100, y: (Math.min(y1, y2) / viewport.height) * 100,
      w: (Math.abs(x2 - x1) / viewport.width) * 100, h: (Math.abs(y2 - y1) / viewport.height) * 100,
    });
  }
  return out;
}
