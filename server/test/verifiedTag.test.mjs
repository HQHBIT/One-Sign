// The "Digitally verified" button under a signature: it follows the size of the
// signature and never leaves the box the requestor drew (owner, 2027-01-01).
//
//   node --test test/verifiedTag.test.mjs      (from server/, no database)
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts, PDFName, degrees } from "pdf-lib";
import { layoutVerified, clearOfDates } from "../src/verifiedTag.js";
import { stampPdfMultiBytes } from "../src/pdf.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
const NO = "SF-2027-000123-A7F3";
const doc = await PDFDocument.create();
const bold = await doc.embedFont(StandardFonts.HelveticaBold), font = await doc.embedFont(StandardFonts.Helvetica);
const lay = (w, h, aspect = 2.5) => layoutVerified({ w, h, aspect, signNo: NO, bold, font });

test("the signature and its button stay inside the box, apart, at every size and shape", () => {
  let n = 0;
  for (let w = 12; w <= 400; w += 7) for (let h = 8; h <= 200; h += 5) for (const a of [0.4, 0.7, 1, 1.6, 2.3, 3.2, 5, 9, 14]) {
    const { ink, tag } = lay(w, h, a), at = `${w}x${h} aspect ${a}`, e = 1e-6;
    assert.ok(tag.x >= -e && tag.y >= -e && tag.x + tag.w <= w + e, "button inside " + at);
    assert.ok(ink.x >= -e && ink.x + ink.w <= w + e && ink.y + ink.h <= h + e, "signature inside " + at);
    assert.ok(ink.y >= tag.y + tag.h - e, "no overlap " + at);
    assert.ok(ink.w > 0 && ink.h > 0, "the signature is there " + at);
    assert.ok(Math.abs(ink.w / ink.h - a) < 1e-6, "never stretched " + at);
    for (const l of tag.lines) assert.ok(l.size >= (tag.kind === "two" ? 3.8 : 4.6), `readable ${at} (${l.size})`);
    n++;
  }
  assert.ok(n > 15000);
});

test("a smaller box gets a smaller button that says less", () => {
  const kinds = [lay(200, 90), lay(110, 40), lay(60, 22), lay(18, 14)].map((l) => l.tag);
  assert.deepEqual(kinds.map((t) => t.kind), ["two", "one", "short", "tick"]);
  for (let i = 1; i < kinds.length; i++) assert.ok(kinds[i].h < kinds[i - 1].h && kinds[i].w < kinds[i - 1].w);
});

test("a long flat signature gets a slimmer button than a tall one in the same box", () => {
  assert.ok(lay(165, 65, 10).tag.h < lay(165, 65, 3).tag.h);
});

test("a date placed over the lower part of the box pushes the pair above it", () => {
  const s = { page: 1, x: 10, y: 50, w: 20, h: 10 };
  assert.equal(clearOfDates(s, [{ type: "date", page: 1, x: 12, y: 57, w: 10, h: 3 }]).h, 7);
  assert.equal(clearOfDates(s, [{ type: "date", page: 1, x: 12, y: 60.5, w: 10, h: 3 }]), s);   // below the box
  assert.equal(clearOfDates(s, [{ type: "date", page: 2, x: 12, y: 57, w: 10, h: 3 }]), s);     // another page
  assert.equal(clearOfDates(s, [{ type: "date", page: 1, x: 60, y: 57, w: 10, h: 3 }]), s);     // beside it
});

const stampOne = async (rot, signNo = NO) => {
  const d = await PDFDocument.create(), p = d.addPage([600, 800]); p.setRotation(degrees(rot));
  const box = { page: 1, x: 20, y: 30, w: 30, h: 12 };
  const out = await PDFDocument.load(await stampPdfMultiBytes({ srcBytes: await d.save(), verifyUrl: (n) => "https://sign.test/verify/" + n,
    stamps: [{ signaturePath: "a.png", signatureBytes: PNG, signNo, ...box }] }));
  return { box, annots: out.getPage(0).node.Annots(), out };
};

test("the button opens the check page for its own number, on upright and turned pages", async () => {
  for (const rot of [0, 90, 180, 270]) {
    const { annots, box, out } = await stampOne(rot);
    assert.equal(annots?.size(), 1, `one link at ${rot}`);
    const a = annots.lookup(0);
    assert.equal(a.lookup(PDFName.of("A")).lookup(PDFName.of("URI")).decodeText(), "https://sign.test/verify/" + NO);
    const [x1, y1, x2, y2] = a.lookup(PDFName.of("Rect")).asArray().map((n) => n.asNumber());
    const L = box.x * 6, R = L + box.w * 6, T = 800 - box.y * 8, B = T - box.h * 8;
    assert.ok(x1 >= L - 0.01 && x2 <= R + 0.01 && y1 >= B - 0.01 && y2 <= T + 0.01, `inside the box at ${rot}`);
    assert.equal(out.getPageCount(), 1);
  }
});

test("a signature with no sign number (WAQF) is stamped with no button", async () => {
  assert.equal((await stampOne(0, null)).annots?.size() ?? 0, 0);
});
