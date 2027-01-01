// A signed PDF is merged and locked (src/sealPdf.js): no separate signature to
// move, nothing of it left inside the file, and the page looks the same.
//   node server/test/sealPdf.integration.mjs      (repo root, MySQL running)
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { PDFDocument, StandardFonts, degrees, PDFName, PDFRawStream, rgb } from "pdf-lib";
import { PDFDocument as LockingPdf } from "@cantoo/pdf-lib";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import ExcelJS from "exceljs";

config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env") });
const { initDb } = await import("../src/db.js");
const { stampPdfMultiBytes } = await import("../src/pdf.js");
const { sealSignedPdf, mergeSignedPages, openOurLock, lockPdf } = await import("../src/sealPdf.js");
const { signXlsxBuffer } = await import("../src/xlsx-sign.js");
await initDb();

let failed = 0;
const ck = (ok, t) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${t}`); };
const lib = await PDFiumLibrary.init();

// A blue 300x100 block stands in for the signature.
const crcPart = (t, b) => { const o = Buffer.alloc(12 + b.length); o.writeUInt32BE(b.length); o.write(t, 4); b.copy(o, 8); o.writeUInt32BE(zlib.crc32(o.subarray(4, 8 + b.length)) >>> 0, 8 + b.length); return o; };
const SW = 300, SH = 100;
const PNG = (() => { const h = Buffer.alloc(13); h.writeUInt32BE(SW); h.writeUInt32BE(SH, 4); h.set([8, 2, 0, 0, 0], 8); const raw = Buffer.alloc((SW * 3 + 1) * SH); for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) raw.set([20, 40, 200], y * (SW * 3 + 1) + 1 + x * 3); return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), crcPart("IHDR", h), crcPart("IDAT", zlib.deflateSync(raw)), crcPart("IEND", Buffer.alloc(0))]); })();

async function letter({ turn = 0, crop = false } = {}) {
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= 2; n++) {
    const p = d.addPage([595, 842]);
    p.drawText(`Page ${n}: pay Rs. 45,000 to the vendor`, { x: 90, y: 700, size: 16, font: f });
    p.drawRectangle({ x: 90, y: 300, width: 60, height: 40, color: rgb(0.8, 0.1, 0.1) });
    if (crop) p.setCropBox(40, 60, 500, 720);
    p.setRotation(degrees(turn));
  }
  return Buffer.from(await d.save());
}
const inspect = async (bytes, i) => {
  const doc = await lib.loadDocument(bytes), pg = doc.getPage(i), kinds = {};
  for (const o of pg.objects()) kinds[o.type] = (kinds[o.type] || 0) + 1;
  const pic = await pg.render({ scale: 1, render: "bitmap" });
  const out = { kinds, text: pg.getText(), pic: { w: pic.width, h: pic.height, d: Buffer.from(pic.data) } };
  doc.destroy(); return out;
};
const difference = (a, b) => { if (a.w !== b.w || a.h !== b.h) return 999; let t = 0; for (let i = 0; i < a.d.length; i++) t += Math.abs(a.d[i] - b.d[i]); return t / a.d.length; };
const stamps = [{ signaturePath: "x.png", signatureBytes: PNG, signNo: "SF-2027-000001-A1B2", page: 2, x: 15, y: 60, w: 34, h: 12 }];
const url = (n) => `https://example.test/verify/${n}`;

for (const [name, opts] of [["upright", {}], ["turned 90", { turn: 90 }], ["turned 180", { turn: 180 }], ["turned 270", { turn: 270 }], ["cropped and turned 90", { crop: true, turn: 90 }]]) {
  const stamped = Buffer.from(await stampPdfMultiBytes({ srcBytes: await letter(opts), stamps, verifyUrl: url }));
  const sealed = await sealSignedPdf(stamped, [1]);
  const [b, a, other] = [await inspect(stamped, 1), await inspect(sealed, 1), await inspect(sealed, 0)];
  ck(b.kinds.image === 1 && JSON.stringify(a.kinds) === '{"image":1}' && a.text.trim() === "", `${name}: the signed page is one picture, no loose signature or text`);
  const diff = difference(b.pic, a.pic);
  ck(diff < 2, `${name}: it looks the same (average difference ${diff.toFixed(2)} of 255)`);
  ck(/45,000/.test(other.text), `${name}: the unsigned page is untouched`);

  // The button must still be under the link, wherever the page was turned.
  const plain = await PDFDocument.load(await openOurLock(sealed)), page = plain.getPage(1);
  const annots = page.node.Annots(), link = annots?.size() === 1 ? annots.lookup(0) : null;
  const r = link?.lookup(PDFName.of("Rect")).asRectangle();
  let green = 0, all = 0;
  if (r) for (let y = Math.ceil(r.y) + 1; y < r.y + r.height - 1; y++) for (let x = Math.ceil(r.x) + 1; x < r.x + r.width - 1; x++) { const o = ((a.pic.h - 1 - y) * a.pic.w + x) * 4, [R, G, B] = a.pic.d.subarray(o, o + 3); all++; if (G > R + 20 && G > B) green++; }
  ck(all > 50 && green / all > 0.5, `${name}: the button's link still sits on the button (${Math.round((100 * green) / (all || 1))}% green)`);

  if (!opts.turn) {
    // Nothing of the original signature or wording may be left inside the file.
    let leftovers = 0;
    for (const [, o] of plain.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream) {
      if (Number(o.dict.get(PDFName.of("Width"))?.toString()) === SW) leftovers++;
      try { const t = zlib.inflateSync(o.contents).toString("latin1"); if (t.includes(Buffer.from("Page 2: pay").toString("hex").toUpperCase())) leftovers++; } catch { /* not deflated */ }
    }
    ck(leftovers === 0, "the original signature picture and the page's wording are gone from the file");

    let refused = false; try { await PDFDocument.load(sealed); } catch { refused = true; }
    ck(refused, "the file is locked");
    const P = Number(/\/P (-?\d+)/.exec(sealed.toString("latin1"))?.[1]);
    ck((P & 8) === 0 && (P & 16) === 0 && (P & 4) !== 0, "editing and copying refused, printing allowed");

    // The signed copy uploaded again for somebody else's signature.
    const again = await sealSignedPdf(await stampPdfMultiBytes({ srcBytes: sealed, stamps: [{ ...stamps[0], page: 1, signNo: "SF-2027-000002-C3D4" }, { ...stamps[0], x: 55 }], verifyUrl: url }), [0, 1]);
    const [p1, p2] = [await inspect(again, 0), await inspect(again, 1)];
    ck(p1.kinds.image === 1 && p2.kinds.image === 1 && !p1.text.trim(), "a signed copy can be uploaded and signed again");
  }
}

// Somebody else's protected file is not ours to open.
const theirs = await LockingPdf.load(await letter());
theirs.encrypt({ ownerPassword: "theirs", userPassword: "", permissions: { modifying: false } });
const foreign = Buffer.from(await theirs.save());
ck((await openOurLock(foreign)).equals?.(foreign), "another organisation's locked PDF is left locked");

// A scanned page is kept as a photo, at a sensible size.
const noise = Buffer.alloc((1240 * 3 + 1) * 1754); for (let i = 0; i < noise.length; i++) noise[i] = i % (1240 * 3 + 1) ? (128 + 60 * Math.sin(i / 900) + Math.random() * 30) & 255 : 0;
const ih = Buffer.alloc(13); ih.writeUInt32BE(1240); ih.writeUInt32BE(1754, 4); ih.set([8, 2, 0, 0, 0], 8);
const scan = await PDFDocument.create(), sp = scan.addPage([595, 842]);
sp.drawImage(await scan.embedPng(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), crcPart("IHDR", ih), crcPart("IDAT", zlib.deflateSync(noise)), crcPart("IEND", Buffer.alloc(0))])), { x: 0, y: 0, width: 595, height: 842 });
const scanBytes = Buffer.from(await scan.save()); const t0 = Date.now(); const mergedScan = await mergeSignedPages(scanBytes, [0]); const ms = Date.now() - t0;
ck(mergedScan.length < 3_000_000, `a scanned page stays small (${Math.round(mergedScan.length / 1024)} KB from ${Math.round(scanBytes.length / 1024)} KB, ${ms} ms)`);
const t1 = Date.now(); await lockPdf(scanBytes); console.log(`     locking ${Math.round(scanBytes.length / 1024)} KB took ${Date.now() - t1} ms`);

// Excel: the picture is pinned.
const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("Claim"); ws.getCell("A1").value = "Total"; ws.getCell("F20").value = 45000;
const signedX = await signXlsxBuffer({ buffer: Buffer.from(await wb.xlsx.writeBuffer()), stamps: [{ signaturePath: "x.png", signatureBytes: PNG, x: 10, y: 50, w: 40, h: 20 }] });
const back = new ExcelJS.Workbook(); await back.xlsx.load(signedX);
const prot = back.worksheets[0].sheetProtection;
ck(prot?.sheet === true && prot?.objects === false && !!prot?.hashValue, "Excel: the sheet and its signature are protected with a password");
const twice = await signXlsxBuffer({ buffer: signedX, stamps: [{ signaturePath: "x.png", signatureBytes: PNG, x: 55, y: 50, w: 30, h: 20 }] });
await back.xlsx.load(twice); ck(back.worksheets[0].getImages().length === 2, "Excel: a second signature can still be added by SignFlow");

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
