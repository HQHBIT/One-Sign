// ============================================================
//   MAKING A SIGNED PDF HARD TO TAMPER WITH
//   ------------------------------------------------------------
//   A signature drawn onto a page is a picture of its own: any PDF editor can
//   pick it up, move it, or paste it into another document. Three things are
//   done about that, and it is worth being exact about what each achieves.
//
//   1. mergeSignedPages() — every page carrying a signature becomes ONE picture
//      of itself. There is no separate signature left to move, and no text
//      beside it left to retype.
//   2. lockPdf() — the file opens and prints normally but refuses editing and
//      copying in Acrobat and every other program that honours the setting.
//      Some do not, which is why this is never relied on alone.
//   3. The file's fingerprint is kept (signRegister.js recordIssued), so the
//      check page can say whether a file is EXACTLY one SignFlow issued. This is
//      the part no program defeats: change anything and it stops matching.
//
//   Nothing can stop a photograph or screenshot of a signature. Number 3 is the
//   answer to that one.
// ============================================================
import { Worker } from "node:worker_threads";
import { PDFDocument } from "pdf-lib";
import { serverSecret } from "./secrets.js";

const TIMEOUT_MS = 60_000;
let worker = null, seq = 0;
const waiting = new Map();

function stopWorker(why) {
  const w = worker; worker = null;
  for (const [, p] of waiting) p.reject(new Error(why));
  waiting.clear();
  w?.terminate().catch(() => {});
}

function getWorker() {
  if (worker) return worker;
  const w = new Worker(new URL("./sealWorker.js", import.meta.url));
  w.on("message", ({ id, bytes, error }) => {
    const p = waiting.get(id);
    if (!p) return;
    waiting.delete(id);
    if (!waiting.size) w.unref(); // idle, it must not keep the process open
    if (error) p.reject(new Error(error)); else p.resolve(Buffer.from(bytes));
  });
  w.on("error", (e) => { if (worker === w) stopWorker(e.message); });
  w.on("exit", () => { if (worker === w) stopWorker("the page-merging thread stopped"); });
  return (worker = w);
}

function run(job, bytes, arg) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { if (waiting.has(id)) stopWorker(`protecting a PDF took too long (${job})`); }, TIMEOUT_MS);
    const done = (f) => (v) => { clearTimeout(timer); f(v); };
    waiting.set(id, { resolve: done(resolve), reject: done(reject) });
    try { const w = getWorker(); w.ref(); w.postMessage({ id, job, bytes: new Uint8Array(bytes), arg }); }
    catch (e) { waiting.delete(id); clearTimeout(timer); reject(e); }
  });
}

/** `pages` are 0-based. Rejects rather than hand back an unmerged file. */
export const mergeSignedPages = (bytes, pages) => run("merge", bytes, pages);

/** Opens for anyone, prints, and refuses editing and copying. */
export const lockPdf = async (bytes) => run("lock", bytes, await serverSecret("pdf_lock"));

const isLocked = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes("/Encrypt");

/**
 * A file SignFlow locked, unlocked for SignFlow's own use: signed copies get
 * uploaded again for the next signature, and joined to supporting documents.
 * Only OUR lock is opened; somebody else's protected PDF comes back untouched.
 */
export async function openOurLock(bytes) {
  if (!isLocked(bytes)) return bytes;
  try { return await run("unlock", bytes, await serverSecret("pdf_lock")); }
  catch { return bytes; }
}

/** Locked if at all possible: a file nobody can take away is worse than an unlocked one. */
export async function lockOrWarn(bytes) {
  try { return await lockPdf(bytes); }
  catch (e) { console.error("[seal] PDF NOT locked:", e.message); return Buffer.from(bytes); }
}

/**
 * What leaves the signing step: merged, then locked. Neither failing may stop
 * somebody signing, so the file goes on without that step — and the log says so,
 * because its signature can then still be moved.
 */
export async function sealSignedPdf(bytes, pages) {
  let merged = bytes;
  try { merged = await mergeSignedPages(bytes, pages); }
  catch (e) { console.error("[seal] signed page NOT merged, locking only:", e.message); }
  return lockOrWarn(merged);
}

// Whether both steps work on THIS server, tried once at start-up and shown on
// /api/health: a box they do not work on would otherwise only say so in its log.
let health = "not checked";
export const sealHealth = () => health;
export async function checkSealing() {
  try {
    const pdf = await PDFDocument.create();
    pdf.addPage([100, 100]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
    const sealed = await lockPdf(await mergeSignedPages(await pdf.save(), [0]));
    health = isLocked(sealed) ? "ok" : "failed";
  } catch (e) { health = "failed"; console.error("[seal] NOT WORKING on this server:", e.message); }
  return health;
}
