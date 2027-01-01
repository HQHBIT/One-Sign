// Signed PDFs leave SignFlow locked (src/sealPdf.js); this opens one the way a
// reader does, with no password, so a test can look inside.
import { PDFDocument } from "pdf-lib";
import { PDFDocument as LockingPdf } from "@cantoo/pdf-lib";

export async function openSigned(bytes) {
  const locked = Buffer.from(bytes).includes("/Encrypt");
  return PDFDocument.load(locked ? await (await LockingPdf.load(bytes, { password: "" })).save() : bytes);
}
