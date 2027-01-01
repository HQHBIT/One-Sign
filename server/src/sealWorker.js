// The heavy half of sealPdf.js, on its own thread: drawing a page or encrypting
// a large file must not hold up everyone else's requests.
import { parentPort } from "node:worker_threads";
import { webcrypto } from "node:crypto";
import zlib from "node:zlib";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream } from "pdf-lib";
import { PDFDocument as LockingPdf } from "@cantoo/pdf-lib";
import jpeg from "jpeg-js";

// The locking library looks for it here, and Node 18 does not put it there.
globalThis.crypto ??= webcrypto;

const DPI = 200;
const MAX_SIDE = 4200;      // px — an A0 plan must not exhaust a small server
const PHOTO_BYTES = 700_000; // above this the page is a scan or a photo: JPEG

let library = null;

// Lossless, with PNG's "up" filter, which suits pages that are mostly white.
function packLossless(rgba, w, h) {
  const row = w * 3, out = Buffer.alloc((row + 1) * h);
  let prev = Buffer.alloc(row), cur = Buffer.alloc(row), o = 0, i = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < row; x += 3, i += 4) { cur[x] = rgba[i]; cur[x + 1] = rgba[i + 1]; cur[x + 2] = rgba[i + 2]; }
    out[o++] = 2;
    for (let x = 0; x < row; x++) out[o++] = (cur[x] - prev[x]) & 255;
    [prev, cur] = [cur, prev];
  }
  return zlib.deflateSync(out, { level: 7 });
}

function pageImage(ctx, { data, width, height }) {
  const base = { Type: "XObject", Subtype: "Image", Width: width, Height: height, ColorSpace: "DeviceRGB", BitsPerComponent: 8 };
  const flat = packLossless(data, width, height);
  if (flat.length > PHOTO_BYTES) {
    const jpg = jpeg.encode({ data, width, height }, 90).data;
    if (jpg.length < flat.length) return ctx.register(ctx.stream(jpg, { ...base, Filter: "DCTDecode" }));
  }
  return ctx.register(ctx.stream(flat, {
    ...base, Filter: "FlateDecode", DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width },
  }));
}

// Links (the "Digitally verified" button among them) go on working.
function keepLinks(pdf, page, box, turn) {
  const annots = page.node.Annots();
  const kept = [];
  for (let i = 0; i < (annots?.size() || 0); i++) {
    const a = annots.lookupMaybe(i, PDFDict);
    if (a?.lookupMaybe(PDFName.of("Subtype"), PDFName) !== PDFName.of("Link")) continue;
    const r = a.lookupMaybe(PDFName.of("Rect"), PDFArray);
    if (!r || r.size() !== 4) continue;
    const n = r.asRectangle();
    const pts = [[n.x, n.y], [n.x + n.width, n.y + n.height]].map(([px, py]) => {
      const x = px - box.x, y = py - box.y;
      if (turn === 90) return [y, box.width - x];
      if (turn === 180) return [box.width - x, box.height - y];
      if (turn === 270) return [box.height - y, x];
      return [x, y];
    });
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    a.set(PDFName.of("Rect"), pdf.context.obj([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
    kept.push(annots.get(i));
  }
  return kept;
}

// pdf-lib writes every object it holds, used or not: without this the loose
// signature and the page's text would still be inside the file.
function dropUnreachable(pdf) {
  const ctx = pdf.context, seen = new Set(), queue = [ctx.trailerInfo.Root, ctx.trailerInfo.Info];
  while (queue.length) {
    const o = queue.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue;
      seen.add(o.tag); queue.push(ctx.lookup(o));
    } else if (o instanceof PDFArray) queue.push(...o.asArray());
    else if (o instanceof PDFStream) queue.push(...o.dict.values());
    else if (o instanceof PDFDict) queue.push(...o.values());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) ctx.delete(ref);
}

export async function mergePages(bytes, pages) {
  library ||= await PDFiumLibrary.init();
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const view = await library.loadDocument(bytes);
  try {
    const ctx = pdf.context;
    for (const idx of [...new Set(pages)].filter((i) => i >= 0 && i < pdf.getPageCount())) {
      const page = pdf.getPage(idx), crop = page.getCropBox();
      const turn = ((page.getRotation().angle % 360) + 360) % 360;
      const [w, h] = turn % 180 ? [crop.height, crop.width] : [crop.width, crop.height];
      const shown = view.getPage(idx);
      const scale = Math.min(DPI / 72, MAX_SIDE / Math.max(w, h));
      const pic = await shown.render({ scale, render: "bitmap", renderFormFields: true });
      shown.close?.();
      const links = keepLinks(pdf, page, crop, turn);
      const img = pageImage(ctx, pic);
      const n = page.node;
      for (const k of ["CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate", "Group", "StructParents", "Tabs", "B", "AA", "Metadata", "PieceInfo", "Thumb"]) n.delete(PDFName.of(k));
      n.set(PDFName.of("Rotate"), ctx.obj(0));
      n.set(PDFName.of("MediaBox"), ctx.obj([0, 0, w, h]));
      n.set(PDFName.of("CropBox"), ctx.obj([0, 0, w, h]));
      n.set(PDFName.of("Resources"), ctx.obj({ XObject: { Page: img } }));
      n.set(PDFName.of("Contents"), ctx.register(ctx.stream(`q ${w} 0 0 ${h} 0 0 cm /Page Do Q`)));
      n.set(PDFName.of("Annots"), ctx.obj(links));
    }
    // The tagged-text copy of a page, if the document carries one.
    pdf.catalog.delete(PDFName.of("StructTreeRoot"));
    pdf.catalog.delete(PDFName.of("MarkInfo"));
    dropUnreachable(pdf);
    return await pdf.save({ updateFieldAppearances: false });
  } finally { view.destroy(); }
}

async function lock(bytes, ownerPassword) {
  const pdf = await LockingPdf.load(bytes, { updateMetadata: false });
  pdf.encrypt({
    ownerPassword, userPassword: "",
    permissions: {
      printing: "highResolution", modifying: false, copying: false, annotating: false,
      fillingForms: false, documentAssembly: false,
      contentAccessibility: true, // screen readers
    },
  });
  return pdf.save({ updateFieldAppearances: false });
}

async function unlock(bytes, password) {
  const pdf = await LockingPdf.load(bytes, { password, updateMetadata: false });
  return pdf.save({ updateFieldAppearances: false });
}

const jobs = { merge: mergePages, lock, unlock };

// One at a time: the page renderer is a single instance, and so is the memory.
let last = Promise.resolve();
parentPort?.on("message", ({ id, job, bytes, arg }) => {
  last = last.then(() => run(id, job, bytes, arg));
});
async function run(id, job, bytes, arg) {
  try { parentPort.postMessage({ id, bytes: await jobs[job](bytes, arg) }); }
  catch (e) { parentPort.postMessage({ id, error: e.message }); }
}
