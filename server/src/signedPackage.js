// ============================================================
//   THE SIGNED DOCUMENT, WITH ITS SUPPORTING DOCUMENTS — one PDF.
//   ------------------------------------------------------------
//   A request may carry supporting documents (routes/attachments.js, HQHB).
//   The signed copy on record stays exactly the document that was signed — its
//   Sign Number fingerprint is of that file — but what a person TAKES AWAY
//   (the Download button, a signed copy emailed to them) is the whole package:
//   every supporting document in the order the requestor arranged them
//   (sort_order below zero before the signed document, above zero after), as
//   one PDF (owner, 2026-12-08).
//
//   Built on the way out, never stored: nothing about the signed record, its
//   fingerprint or its retention changes.
//
//   Only PDFs can go inside a PDF. A supporting spreadsheet is handed over
//   beside it (`others`); a PDF that cannot be read (damaged, password-locked)
//   is left out and named in `skipped`, so a bad attachment never costs the
//   person their signed document.
// ============================================================
import { PDFDocument } from "pdf-lib";
import { query } from "./db.js";
import { readStored } from "./filestore.js";
import { lockOrWarn, openOurLock } from "./sealPdf.js";
import { recordIssued } from "./signRegister.js";

const PDF = "application/pdf";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const baseName = (name) => String(name || "document").replace(/\.(pdf|xlsx?|xls)$/i, "");

/**
 * The package for a request whose signed copy is a PDF.
 *
 *   { bytes, filename, combined, included, others: [{ bytes, filename, type }], skipped: [name] }
 *
 * `combined` is false when there is nothing to add (no supporting PDFs), in
 * which case `bytes` is simply the signed copy. Returns null when the request
 * has no signed PDF to build on.
 */
export async function signedPackage(row) {
  if (!row?.signed_file_path || /\.json$/i.test(row.signed_file_path) || row.file_type !== "pdf") return null;
  const signed = await readStored("signed", row.signed_file_path);
  const filename = `${baseName(row.file_name)}.signed.pdf`;

  const atts = await query(
    "SELECT * FROM request_attachments WHERE request_id = ? ORDER BY sort_order ASC, uploaded_at ASC", [row.id]
  ).catch(() => []); // no table on a box that never had supporting documents
  if (!atts.length) return { bytes: signed, filename, combined: false, included: 0, others: [], skipped: [] };

  const out = await PDFDocument.create();
  const others = [], skipped = [];
  let included = 0;

  const append = async (bytes) => {
    const src = await PDFDocument.load(await openOurLock(bytes), { ignoreEncryption: false, updateMetadata: false });
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  };
  const addAttachment = async (a) => {
    // A supporting document that needed a signature is handed over signed.
    const signedCopy = !!a.signed_file_path;
    let bytes;
    try { bytes = await readStored(signedCopy ? "signed" : "documents", signedCopy ? a.signed_file_path : a.file_path); }
    catch (e) { console.warn(`[signed-package] ${row.id}: could not read ${a.id}: ${e.message}`); skipped.push(a.file_name); return; }
    if (a.file_type !== "pdf" && !signedCopy) {
      others.push({ bytes, filename: a.file_name, type: XLSX });
      return;
    }
    try { await append(bytes); included++; }
    catch (e) { console.warn(`[signed-package] ${row.id}: left out ${a.id}: ${e.message}`); skipped.push(a.file_name); }
  };

  for (const a of atts.filter((x) => Number(x.sort_order ?? 1) < 0)) await addAttachment(a);
  // The signed document itself must go in: if it cannot be read as a PDF the
  // package is abandoned and the signed copy is handed over on its own.
  try { await append(signed); }
  catch (e) {
    console.error(`[signed-package] ${row.id}: the signed copy would not open, handing it over alone: ${e.message}`);
    return { bytes: signed, filename, combined: false, included: 0, others: [], skipped: [] };
  }
  for (const a of atts.filter((x) => Number(x.sort_order ?? 1) >= 0)) await addAttachment(a);

  if (!included) return { bytes: signed, filename, combined: false, included: 0, others, skipped };
  out.setTitle(`${baseName(row.file_name)} (signed, with supporting documents)`);
  const bytes = await lockOrWarn(await out.save());
  await recordIssued(bytes, { requestId: row.id });
  return { bytes, filename, combined: true, included, others, skipped };
}

/**
 * The same package as email attachments, within `maxBytes` in total: the
 * combined PDF, then any supporting spreadsheets while they fit. When even the
 * combined PDF is too big, the signed copy alone (if that fits). [] when
 * nothing fits.
 */
export async function packageAttachments(row, maxBytes) {
  const pkg = await signedPackage(row);
  if (!pkg) return [];
  const list = [];
  let total = 0;
  if (pkg.bytes.length <= maxBytes) {
    list.push({ bytes: pkg.bytes, filename: pkg.filename, type: PDF });
    total = pkg.bytes.length;
  } else if (pkg.combined) {
    const alone = await readStored("signed", row.signed_file_path);
    if (alone.length > maxBytes) return [];
    list.push({ bytes: alone, filename: pkg.filename, type: PDF });
    return list; // the supporting documents did not fit; SignFlow still has them
  } else return [];
  for (const o of pkg.others) {
    if (total + o.bytes.length > maxBytes) continue;
    list.push(o); total += o.bytes.length;
  }
  return list;
}
