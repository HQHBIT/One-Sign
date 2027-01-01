import { Router } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import path from "path";
import { fileURLToPath } from "url";
import { getPool, query, queryOne, execute, hydrateRequest } from "../db.js";
import { authRequired, requireRole, isSigner, SIGNER_ROLES, signActionToken } from "../auth.js";
import { sendEmail } from "../email.js";
import { notifyUser } from "../notify.js";
import { notifyRouteOfCompletion } from "../workflowComplete.js";
import { assignSignNo, releaseSignNo, signNumbersFor, recordDocHash, recordIssued, signNumbersOn, recordOriginalHash, verifyUrlBase } from "../signRegister.js";
import { sealSignedPdf } from "../sealPdf.js";
import { stampPdfMultiBytes, bakeOrientation, bakeUniformRotation, applySelfMarks } from "../pdf.js";
import { signXlsxBuffer } from "../xlsx-sign.js";
import {
  isEnabled as confidentialEnabled, sealIfConfidential, storedNameFor,
  newUnlockCode, maskEmail
} from "../confidential.js";
import { readStored, writeStored } from "../filestore.js";
import { signedPackage } from "../signedPackage.js";
import { rotateMarker90CW } from "../pdf-rotation.js";
import { pingUser, pingAdmins } from "../events.js";
import { deploymentOrg } from "../org.js";
import { canSeeForward } from "./shz.js";
import { allowedTypesFor, retentionDaysFor, removedBody } from "../retention.js";

// The storage period stamped on a new request (HQHB; NULL = kept indefinitely).
// Written by the INSERT itself: two of the three inserts run inside a
// transaction, and a separate UPDATE on another connection would wait on the
// uncommitted row until the lock timed out.
const retentionFor = (requestType) => retentionDaysFor(deploymentOrg(), requestType);
import { UPLOAD_CEILING_BYTES, uploadSizeError } from "../uploadLimits.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOC_DIR = path.join(__dirname, "..", "..", "uploads", "documents");
const SIGNED_DIR = path.join(__dirname, "..", "..", "uploads", "signed");

// A signature image for stamping, read from wherever its stored value says it
// lives: the bucket for a key ("signatures/u.png"), the disk for a bare filename.
// Building a disk path by hand instead — as this once did — cannot read a
// signature that is only in the bucket, and resolves a key to
// signatures/signatures/u.png, which does not exist. The value rides along as
// signaturePath because the stampers cache images by it and take the image type
// from its extension.
async function signatureSource(value) {
  return { signaturePath: String(value), signatureBytes: await readStored("signatures", value) };
}

// The same for several signers at once, each distinct image read once.
async function signatureSources(values) {
  const out = new Map();
  for (const v of new Set(values.filter(Boolean))) out.set(v, await signatureSource(v));
  return out;
}

const router = Router();
const uid = (p = "req") => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

const APPROVAL_WINDOW_MS = parseInt(process.env.APPROVAL_WINDOW_MS || "3600000", 10);
const REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Ceiling above the per-type limits; uploadSizeError() is the real rule.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_CEILING_BYTES }
});

function parseOrientation(raw) {
  const v = (raw || "").toString().toLowerCase();
  return v === "landscape" ? "landscape" : v === "portrait" ? "portrait" : null;
}

// Normalise a rotation value to 0/90/180/270 (clockwise degrees).
function normalizeRotation(raw) {
  const n = Math.round(Number(raw) || 0);
  return ((n % 360) + 360) % 360;
}

// Bake an orientation target into the uploaded PDF bytes and return the new buffer
// plus the per-page rotation plan. (The requestor's explicit rotate-control choice
// is applied separately + losslessly up front — see the create handler.) Non-PDFs
// and missing orientation pass through untouched.
async function bakeRequestFile({ buffer, fileType, orientation }) {
  if (fileType !== "pdf" || !orientation) return { bakedBuffer: buffer, pageRotations: [] };
  const { bakedBytes, pageRotations } = await bakeOrientation(buffer, orientation);
  return { bakedBuffer: Buffer.from(bakedBytes), pageRotations };
}

// Apply the per-page rotation plan to a marker: rotate it the same number of 90°
// CW quarter-turns the page was rotated (handles 0/90/180/270). Coords stay in
// MediaBox %.
function transformMarkerForBake(marker, pageRotations) {
  const pageIdx = (marker.page || 1) - 1;
  const deg = (((pageRotations[pageIdx] || 0) % 360) + 360) % 360;
  let r = { x: marker.x, y: marker.y, w: marker.w, h: marker.h };
  for (let i = 0; i < deg / 90; i++) r = rotateMarker90CW(r);
  return { ...marker, ...r };
}

// Today's date as DD/MM/YY, for the requestor's own date stamps.
function formatDdMmYy(ts) {
  const d = new Date(Number(ts));
  const p = n => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)}`;
}

// Validates + bakes a signer's placeable date fields ([{page,x,y,w,h}] in page
// percentages) through the same orientation transform as the signature box, so
// they line up after the PDF is baked. Returns a clean array (never null).
function bakeDateFields(raw, pageRotations) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(d => d && typeof d.x === "number" && typeof d.y === "number" && typeof d.w === "number" && typeof d.h === "number")
    .map(d => {
      const b = transformMarkerForBake({ x: d.x, y: d.y, w: d.w, h: d.h, page: d.page || 1 }, pageRotations);
      return { page: d.page || 1, x: b.x, y: b.y, w: b.w, h: b.h };
    });
}

// Reads stored date-field JSON back into an array (never throws).
function parseDateFields(json) {
  if (!json) return [];
  try { const a = JSON.parse(json); return Array.isArray(a) ? a : []; }
  catch { return []; }
}

// Builds "date" stamps for a set of date fields, all showing the given signing date.
function dateStampsFor(fields, signedAtMs) {
  const text = formatDdMmYy(signedAtMs || Date.now());
  return parseDateFields(fields).map(d => ({
    type: "date", text, page: d.page || 1, x: d.x, y: d.y, w: d.w, h: d.h
  }));
}

// HQHB: when the requestor placed NO date field for a signer, the approver may
// ask for one at signing time ({ addDate: true }). It is stamped automatically
// directly under each signature box, in a box 3/8 of the signature's height —
// the same proportion as the requestor's standard date field (6 mm against a
// 16 mm signature) — so the date reads clearly smaller than the signature.
// The fields are PERSISTED into the signer's date-field column rather than
// stamped once: a workflow rebuilds the signed PDF from the original on every
// signature, so a one-off stamp would vanish the moment the next signer signed.
function wantsDate(req) {
  const v = req.body?.addDate;
  return (v === true || v === "true" || v === 1 || v === "1") && deploymentOrg() === "hqhb";
}
const AUTO_DATE_RATIO = 0.375; // date box height as a fraction of the signature box
const AUTO_DATE_GAP = 0.4;     // gap between signature and date, in % of page height
export function autoDateFieldsBelow(boxes) {
  return (boxes || []).map(b => {
    const h = Math.max(1, Number(b.h) * AUTO_DATE_RATIO);
    let y = Number(b.y) + Number(b.h) + AUTO_DATE_GAP;
    if (y + h > 100) y = Math.max(0, Number(b.y) - AUTO_DATE_GAP - h); // no room below → sit above
    return { page: b.page || 1, x: Number(b.x), y, w: Number(b.w), h };
  });
}

// A signer's signature box(es): the stored multi-box list (boxes_json) if present,
// else the single legacy marker column. One signer may sign in several spots — each
// box gets stamped with the same signer's signature.
export function signerBoxes(s) {
  let arr = [];
  if (s.boxes_json) { try { const a = JSON.parse(s.boxes_json); if (Array.isArray(a)) arr = a; } catch { /* fall through */ } }
  if (arr.length) return arr.map(b => ({ page: b.page || s.page || 1, x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h) }));
  return [{ page: s.page || 1, x: Number(s.marker_x), y: Number(s.marker_y), w: Number(s.marker_w), h: Number(s.marker_h) }];
}

// ============================================================
//   confidential unlock gate
//   ------------------------------------------------------------
//   A confidential document is only served while the viewer holds a live
//   window, opened by entering a code emailed to them moments earlier. This
//   gates the API, not the cryptography — see docs/…/confidential-documents.
// ============================================================
// The timed re-lock was removed at the owner's request (2026-08-12): a
// verified unlock now stays open — no countdown, no mid-read expiry. Each
// viewer still proves themselves with their own one-time code, and every
// view/sign/download is still written to the access log.
const UNLOCK_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const UNLOCK_CODE_TTL_MS = 5 * 60_000; // how long the emailed code stays usable
const UNLOCK_MAX_ATTEMPTS = 5;
const UNLOCK_MAX_ISSUES = 5;
const UNLOCK_ISSUE_WINDOW_MS = 15 * 60_000;

// Records the ACT of access — never any content.
export async function logAccess(req, requestId, action) {
  try {
    await execute(
      "INSERT INTO confidential_access_log (request_id, user_id, action, at, ip) VALUES (?, ?, ?, ?, ?)",
      [requestId, req.user.id, action, Date.now(), (req.ip || "").slice(0, 64)]
    );
  } catch { /* auditing must never block the user's work */ }
}

// A file name like "PR Termination - <person>.pdf" leaks the substance, so for
// anyone who is not on the route (in practice: the IT Admin, who keeps
// operational visibility of status and participants) the name and note are
// stripped. Applied once, here, so there is a single place to audit.
export function redactConfidential(hydrated, row, user) {
  if (!row.confidential) return hydrated;
  const onRoute = user.id === row.requestor_id
    || user.id === row.approver_id
    // Legacy single-team requests carry no approver_id until someone signs, so
    // holding the target team's authority IS being on the route. Without this,
    // the very person due to sign would see "Confidential document".
    || (!!row.target_team_id && (user.signingAuthorityTeams || []).includes(row.target_team_id))
    || (hydrated.workflow || []).some(st => (st.signers || []).some(s => s.userId === user.id));
  if (onRoute) return hydrated;
  // The recommendation rounds describe the content too, so they go with it.
  return { ...hydrated, fileName: "Confidential document", note: "", marker: null, recommendations: [] };
}

// null when the viewer may proceed; otherwise the JSON body to return with 403.
// Viewing or signing a confidential document takes a second proof of identity:
// a code emailed to the viewer, verified once, opening a window that stays open
// for the rest of that read.
//
// This was suspended on 2026-08-31 because executives could not open
// confidential documents at all. It made no difference, and could not have: the
// documents were sealed with a key the server no longer holds, so they failed
// after the gate, not at it. Restored the same day once the box itself settled
// the diagnosis.
//
// A single box can still suspend it without a deploy by setting
// CONFIDENTIAL_UNLOCK_REQUIRED=false in its .env — but reach for that only with
// evidence that this gate is what is failing, which last time it was not.
const UNLOCK_REQUIRED =
  String(process.env.CONFIDENTIAL_UNLOCK_REQUIRED ?? "true").trim().toLowerCase() === "true";

export async function requireUnlocked(req, row) {
  if (!UNLOCK_REQUIRED) return null;
  const live = await queryOne(
    `SELECT 1 AS ok FROM confidential_unlocks
      WHERE request_id = ? AND user_id = ? AND consumed_at IS NOT NULL AND window_ends_at > ?`,
    [row.id, req.user.id, Date.now()]
  );
  return live ? null : { error: "This document is locked", needsUnlock: true };
}

// The 0-based pages a set of stamps lands on.
const stampedPages = (stamps) => stamps.map(s => Math.max(0, (s.page || 1) - 1));

// Stamp a document and store the signed copy, returning its stored filename.
// A signed PDF is stored merged and locked (sealPdf.js), so every way of taking
// it out of SignFlow hands over the protected file without having to remember.
// Confidential documents stay in memory end to end — decrypt, stamp, re-encrypt
// — so a readable copy never exists on disk. Every signing path goes through
// here, so none of them can forget.
// Nothing is added to the document but the signatures, their dates and the
// "Digitally verified" button. The fully signed PDF used to gain an audit page; it
// was removed (owner, 2026-11-02) and the trace lives in the register, so the
// original's fingerprint is written there instead of printed.
async function stampAndStore({ row, stamps }) {
  const srcBytes = await readStored("documents", row.file_path);
  const isPdf = row.file_type === "pdf";
  const base = stamps.some(s => s.signNo) ? await verifyUrlBase() : null;
  const verifyUrl = base ? (no) => base + encodeURIComponent(no) : null;
  await recordOriginalHash(row.id, srcBytes);
  const outBytes = isPdf
    ? await sealSignedPdf(await stampPdfMultiBytes({ srcBytes, stamps, verifyUrl }), stampedPages(stamps))
    // Excel embeds signature images only — date fields are PDF-only.
    : await signXlsxBuffer({ buffer: srcBytes, stamps: stamps.filter(s => s.type !== "date" && s.signaturePath) });
  const outName = storedNameFor(`${row.id}.signed.${isPdf ? "pdf" : "xlsx"}`, row.confidential);
  // Returns a bucket key once the object-storage copy has been read back and
  // verified, otherwise the bare filename. Either way the disk copy exists, so
  // readStored can always fall back to it.
  const stored = await writeStored("signed", outName, sealIfConfidential(outBytes, row.confidential),
    { contentType: isPdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  await recordDocHash(row.id, outBytes);
  await recordIssued(outBytes, { requestId: row.id });
  return stored;
}

// HQHB "Recommend changes": supporting documents the requestor marked as needing
// a signature are signed by the SAME approval that approves the main document.
// Called inside every approval path's stamping try-block, so a failure here
// fails the approval exactly as a main-document stamping failure does. Once
// signed, an attachment is never re-stamped by a later signer.
async function stampSignedAttachments({ row, user, sig, signedAt }) {
  const atts = await query(
    "SELECT * FROM request_attachments WHERE request_id = ? AND needs_signature = 1 AND signed_at IS NULL",
    [row.id]
  );
  for (const att of atts) {
    let boxes = [];
    try { boxes = JSON.parse(att.boxes_json || "[]"); } catch { boxes = []; }
    if (!Array.isArray(boxes) || !boxes.length || att.file_type !== "pdf") continue;
    const srcBytes = await readStored("documents", att.file_path);
    const conf = Number(att.confidential) ? 1 : 0;
    const out = await sealSignedPdf(await stampPdfMultiBytes({
      srcBytes,
      stamps: boxes.map(b => ({ ...sig, page: b.page || 1, x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h), signerName: user.name, signedAt })),
    }), stampedPages(boxes));
    if (!conf) await recordIssued(out, { requestId: row.id });
    const stored = await writeStored("signed", storedNameFor(`${att.id}.signed.pdf`, conf),
      sealIfConfidential(out, conf), { contentType: "application/pdf" });
    await execute(
      "UPDATE request_attachments SET signed_file_path = ?, signed_at = ?, signed_by = ? WHERE id = ?",
      [stored, signedAt, user.id, att.id]
    );
  }
}

// ============================================================
//   list (role-scoped)
// ============================================================
router.get("/", authRequired, async (req, res, next) => {
  try {
    const u = req.user;
    let rows;
    if (u.role === "admin") {
      rows = await query("SELECT * FROM requests ORDER BY created_at DESC");
    } else {
      // Everyone else, regardless of role: requests they RAISED, requests where
      // they are an assigned signer (workflow/direct), the legacy claim path, or
      // a team whose signing authority they hold. Authority — not role — decides,
      // so an admin can appoint any user as a team's approver.
      rows = await query(`
        SELECT DISTINCT r.* FROM requests r
        LEFT JOIN request_steps st ON st.request_id = r.id
        LEFT JOIN request_step_signers sg ON sg.step_id = st.id
        WHERE r.requestor_id = ?
           OR r.approver_id = ?
           OR sg.user_id = ?
           OR (r.status = 'pending'
               AND r.target_team_id IS NOT NULL
               AND EXISTS (SELECT 1 FROM signing_authority sa WHERE sa.user_id = ? AND sa.team_id = r.target_team_id))
           -- An approver who sent a document back for changes keeps sight of it
           -- while it is with the requestor (HQHB "Recommend changes").
           OR EXISTS (SELECT 1 FROM request_recommendations rr WHERE rr.request_id = r.id AND rr.requested_by = ?)
        ORDER BY r.created_at DESC
      `, [u.id, u.id, u.id, u.id, u.id]);
    }
    const requests = await Promise.all(
      rows.map(async r => redactConfidential(await hydrateRequest(r), r, u))
    );
    res.json({ requests });
  } catch (e) { next(e); }
});

// ============================================================
//   self-sign — sign your OWN document and download it. Stateless: nothing is
//   stored and no request is created; the signed PDF streams straight back.
// ============================================================
router.post("/self-sign", authRequired, upload.single("file"), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "No file uploaded" });
    const tooBig = uploadSizeError(file);
    if (tooBig) return res.status(413).json({ error: tooBig });
    const ext = (file.originalname.split(".").pop() || "").toLowerCase();
    if (!["pdf", "xlsx", "xls"].includes(ext)) return res.status(400).json({ error: "Only PDF or Excel accepted" });
    const isPdf = ext === "pdf";

    // Same order as request creation: bake the chosen rotation first (lossless),
    // then stamp — placeInRotatedPage keeps marks aligned on rotated pages.
    // (Rotation is a page concept; spreadsheets have none.)
    const rotDeg = isPdf ? normalizeRotation(req.body?.rotation) : 0;
    if (rotDeg) {
      try {
        const { bakedBytes } = await bakeUniformRotation(file.buffer, rotDeg / 90);
        file.buffer = Buffer.from(bakedBytes);
      } catch (e) {
        console.error("[self-sign] rotate failed", e);
        return res.status(400).json({ error: "Could not rotate the PDF" });
      }
    }

    let marks = null;
    try { marks = JSON.parse(req.body?.marks || "[]"); } catch { return res.status(400).json({ error: "marks must be valid JSON" }); }
    marks = (Array.isArray(marks) ? marks : []).filter(m =>
      typeof m?.x === "number" && typeof m?.y === "number" && typeof m?.w === "number" && typeof m?.h === "number");
    if (marks.length === 0) return res.status(400).json({ error: "Place your signature or a date on the document first" });
    const hasSig = marks.some(m => m.type !== "date");
    if (hasSig && !req.userRow?.signature_path) return res.status(400).json({ error: "Add your signature first (top-right menu)" });
    // A floating dated text box has no spreadsheet equivalent, and writing into a
    // cell would overwrite the sheet's own content — so dates stay PDF-only.
    if (!isPdf && !hasSig) return res.status(400).json({ error: "Place your signature on the sheet first" });

    const dateText = formatDdMmYy(Date.now());

    let signed;
    try {
      const sig = hasSig ? await signatureSource(req.userRow.signature_path) : null;
      const stamps = marks.map(m => m.type === "date"
        ? { type: "date", text: dateText, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h }
        : { type: "signature", ...sig, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h });
      signed = isPdf
        ? await sealSignedPdf(await applySelfMarks(file.buffer, stamps), stampedPages(stamps))
        : await signXlsxBuffer({ buffer: file.buffer, stamps: stamps.filter(s => s.type === "signature") });
      if (hasSig) await recordIssued(signed, { signedBy: req.userRow.name, fileName: file.originalname });
    }
    catch (e) { console.error("[self-sign] apply failed", e); return res.status(500).json({ error: "Could not apply your signature to the document" }); }

    const base = file.originalname.replace(/\.(pdf|xlsx|xls)$/i, "");
    res.setHeader("Content-Type", isPdf
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(base)}.signed.${isPdf ? "pdf" : "xlsx"}"`);
    res.send(signed);
  } catch (e) { next(e); }
});

// ============================================================
//   create — supports legacy single-team OR multi-step workflow
// ============================================================
router.post("/", authRequired, requireRole("requestor", "executive_assistant", ...SIGNER_ROLES), upload.single("file"), async (req, res, next) => {
  try {
    const isDirect = req.body?.direct === "true" || req.body?.direct === true;
    // A direct request only routes a document to someone else to sign — the
    // sender isn't signing, so they don't need a signature of their own.
    if (!isDirect && !req.user.hasSignature) return res.status(400).json({ error: "Add your signature first" });

    const file = req.file;
    if (!file) return res.status(400).json({ error: "file is required" });
    const tooBig = uploadSizeError(file);
    if (tooBig) return res.status(413).json({ error: tooBig });

    const ext = (file.originalname.split(".").pop() || "").toLowerCase();
    if (!["pdf", "xlsx", "xls"].includes(ext)) return res.status(400).json({ error: "Only PDF or Excel accepted" });
    const fileType = ext === "pdf" ? "pdf" : "xlsx";

    const note = req.body?.note || "";
    const instantApproval = req.body?.instantApproval === "true" || req.body?.instantApproval === true ? 1 : 0;

    // Confidential: the stored file is encrypted and the IT Admin is locked out.
    // Fail CLOSED — without a configured key we refuse rather than quietly
    // storing something the requestor believes is protected.
    const allowedTypes = allowedTypesFor(deploymentOrg());
    const rawType = (req.body?.requestType || "general").toString().toLowerCase();
    const requestType = allowedTypes.includes(rawType) ? rawType : "general";
    // The "Confidential Documents" type (HQHB) is always confidential.
    const confidential = requestType === "confidential"
      || req.body?.confidential === "true" || req.body?.confidential === true ? 1 : 0;
    if (confidential && !confidentialEnabled()) {
      return res.status(503).json({ error: "Confidential documents are not configured on this server" });
    }

    // ---------- the requestor's rotate-control choice (0/90/180/270 CW) ----------
    // Applied losslessly up front via native /Rotate, so the stored file stays crisp
    // and the self-signature, approver markers, and content all share one upright
    // orientation. Stamping is rotation-aware (placeInRotatedPage), so the markers
    // themselves need no coordinate transform.
    if (fileType === "pdf") {
      const rotDeg = normalizeRotation(req.body?.rotation);
      if (rotDeg) {
        try {
          const { bakedBytes } = await bakeUniformRotation(file.buffer, rotDeg / 90);
          file.buffer = Buffer.from(bakedBytes);
        } catch (e) {
          console.error("[create] rotate failed", e);
          return res.status(400).json({ error: "Could not rotate the PDF" });
        }
      }
    }

    // ---------- optional: the requestor's OWN signature / date stamps ----------
    // Applied to the uploaded document up-front so the self-signed/dated file flows
    // through whichever routing path (single / workflow / direct) below.
    let selfMarks = null;
    if (req.body?.selfMarks) {
      try { selfMarks = JSON.parse(req.body.selfMarks); } catch { return res.status(400).json({ error: "selfMarks must be valid JSON" }); }
    }
    if (Array.isArray(selfMarks) && selfMarks.length > 0) {
      const hasSig = selfMarks.some(m => m.type !== "date");
      // Dates are a floating text box — no spreadsheet equivalent (see xlsx-sign.js).
      if (fileType !== "pdf" && !hasSig) return res.status(400).json({ error: "Dating the document yourself is available for PDF files only" });
      if (hasSig && !req.userRow?.signature_path) return res.status(400).json({ error: "Add your signature before signing the document yourself" });
      const dateText = formatDdMmYy(Date.now());
      const placed = selfMarks
        .filter(m => typeof m.x === "number" && typeof m.y === "number" && typeof m.w === "number" && typeof m.h === "number");
      if (placed.length > 0) {
        try {
          const sig = hasSig ? await signatureSource(req.userRow.signature_path) : null;
          const stamps = placed.map(m => m.type === "date"
            ? { type: "date", text: dateText, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h }
            : { type: "signature", ...sig, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h });
          file.buffer = fileType === "pdf"
            ? await sealSignedPdf(await applySelfMarks(file.buffer, stamps), stampedPages(stamps))
            : await signXlsxBuffer({ buffer: file.buffer, stamps: stamps.filter(s => s.type === "signature") });
        }
        catch (e) { console.error("[self-sign] apply failed", e); return res.status(500).json({ error: "Could not apply your signature/date to the document" }); }
      }
    }

    // ---------- branch: workflow vs legacy ----------
    let workflow = null;
    if (req.body?.workflow) {
      try { workflow = JSON.parse(req.body.workflow); }
      catch { return res.status(400).json({ error: "workflow must be valid JSON" }); }
    }

    if (Array.isArray(workflow) && workflow.length > 0) {
      return await createWorkflowRequest({ req, res, file, ext, fileType, note, instantApproval, workflow, requestType, confidential });
    }

    // ---------- direct (person-to-person) path ----------
    if (isDirect) {
      let signers = null;
      try { signers = JSON.parse(req.body.signers || "[]"); }
      catch { return res.status(400).json({ error: "signers must be valid JSON" }); }
      return await createDirectRequest({ req, res, file, ext, fileType, note, instantApproval, signers, requestType, confidential });
    }

    // ---------- legacy single-marker single-team path ----------
    const { targetTeamId, marker } = req.body || {};
    if (!targetTeamId || !marker) return res.status(400).json({ error: "Provide either workflow or targetTeamId+marker" });
    let markerObj;
    try { markerObj = JSON.parse(marker); } catch { return res.status(400).json({ error: "marker must be valid JSON" }); }
    // One box (legacy object) or several (array) — the approver signs in each.
    const markerList = (Array.isArray(markerObj) ? markerObj : [markerObj])
      .filter(m => m && typeof m.x === "number" && typeof m.y === "number" && typeof m.w === "number" && typeof m.h === "number");
    if (markerList.length === 0) return res.status(400).json({ error: "Place at least one signature box" });
    for (const m of markerList) if ("rotation" in m) delete m.rotation;

    const team = await queryOne("SELECT * FROM teams WHERE id = ?", [targetTeamId]);
    if (!team) return res.status(400).json({ error: "Unknown team" });

    const approvers = await query(`
      SELECT u.* FROM users u JOIN signing_authority sa ON sa.user_id = u.id
      WHERE u.active = 1 AND sa.team_id = ?
    `, [targetTeamId]);
    if (approvers.length === 0) return res.status(400).json({ error: "No approvers configured for this team" });

    const orientation = parseOrientation(req.body?.orientation);
    let bakedBuffer, pageRotations;
    try {
      ({ bakedBuffer, pageRotations } = await bakeRequestFile({
        buffer: file.buffer, fileType, orientation
      }));
    } catch (e) {
      console.error("[create] bake failed", e);
      return res.status(400).json({ error: "Could not process PDF orientation" });
    }
    // Bake each box; store a single object when there's one (legacy shape) or the
    // full array for multi-sign requests. Readers normalise either shape.
    const bakedList = markerList.map(m => transformMarkerForBake(m, pageRotations));
    const bakedMarker = bakedList.length === 1 ? bakedList[0] : bakedList;

    // Optional: date field(s) for the team approver, filled when they sign.
    let signerDateFields = [];
    if (req.body?.signerDateFields) {
      try { signerDateFields = bakeDateFields(JSON.parse(req.body.signerDateFields), pageRotations); }
      catch { return res.status(400).json({ error: "signerDateFields must be valid JSON" }); }
    }

    const id = uid();
    const fileName = storedNameFor(`${id}.${ext}`, confidential);
    // storedName is what goes into requests.file_path: a bucket key when the
    // object-storage copy verified, else the bare filename it has always been.
    const storedName = await writeStored("documents", fileName, sealIfConfidential(bakedBuffer, confidential),
      { contentType: ext === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

    await execute(`
      INSERT INTO requests (id, requestor_id, file_name, file_path, file_type, target_team_id, marker_json, note, status, created_at, instant_approval, current_step, request_type, signer_date_fields_json, confidential, retention_days)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 0, ?, ?, ?, ?)
    `, [id, req.user.id, file.originalname, storedName, fileType, targetTeamId, JSON.stringify(bakedMarker), note, Date.now(), instantApproval, requestType, signerDateFields.length ? JSON.stringify(signerDateFields) : null, confidential, retentionFor(requestType)]);

    for (const a of approvers) {
      notifyUser({
        user: a, requestId: id, template: "new_request",
        ctx: {
          approverName: a.name, requestorName: req.user.name, fileName: file.originalname, teamName: team.name, requestId: id,
          // Routes confidential requests to the redacted template — without this
          // the creation email named the document, defeating the redaction.
          confidential: !!confidential,
          // approveToken intentionally withheld until hqhb.in has SPF/DKIM
          // (SendGrid domain authentication): an "Approve" button + token link
          // from an unauthenticated sender trips Gmail's phishing filters and
          // sank delivery. Re-enable by passing:
          //   approveToken: signActionToken("email-approve", { req: id, uid: a.id }),
        }
      }).catch(e => console.error("email fail", e));
    }

    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [id]);
    res.json({ request: await hydrateRequest(row), notifiedApprovers: approvers.length });
  } catch (e) { next(e); }
});

async function createWorkflowRequest({ req, res, file, ext, fileType, note, instantApproval, workflow, requestType = "general", confidential = 0 }) {
  // Validate workflow shape
  for (const [i, step] of workflow.entries()) {
    if (!step?.teamId) return res.status(400).json({ error: `Step ${i + 1}: teamId required` });
    if (!Array.isArray(step.signers) || step.signers.length === 0) {
      return res.status(400).json({ error: `Step ${i + 1}: at least one signer required` });
    }
    for (const [j, s] of step.signers.entries()) {
      if (!s.userId) return res.status(400).json({ error: `Step ${i + 1} signer ${j + 1}: userId required` });
      // Accept a boxes[] array (one signer, several signature spots) or the
      // legacy single x/y/w/h shape.
      if (!Array.isArray(s.boxes) || s.boxes.length === 0) {
        if (typeof s.x === "number" && typeof s.y === "number" && typeof s.w === "number" && typeof s.h === "number") {
          s.boxes = [{ page: s.page || 1, x: s.x, y: s.y, w: s.w, h: s.h }];
        } else {
          return res.status(400).json({ error: `Step ${i + 1} signer ${j + 1}: signature box not placed` });
        }
      }
      if (s.boxes.some(b => typeof b.x !== "number" || typeof b.y !== "number" || typeof b.w !== "number" || typeof b.h !== "number")) {
        return res.status(400).json({ error: `Step ${i + 1} signer ${j + 1}: invalid signature box` });
      }
    }
  }

  // Validate teams exist + signers belong to team + have signatures
  const teamIds = [...new Set(workflow.map(s => s.teamId))];
  const userIds = [...new Set(workflow.flatMap(s => s.signers.map(g => g.userId)))];
  const teamRows = await query(`SELECT * FROM teams WHERE id IN (${teamIds.map(() => "?").join(",")})`, teamIds);
  if (teamRows.length !== teamIds.length) return res.status(400).json({ error: "One or more teams unknown" });
  const teamById = Object.fromEntries(teamRows.map(t => [t.id, t]));

  const userRows = await query(`SELECT * FROM users WHERE id IN (${userIds.map(() => "?").join(",")})`, userIds);
  const userById = Object.fromEntries(userRows.map(u => [u.id, u]));
  for (const step of workflow) {
    // Does this step's team have any designated signing authority? Bare team
    // membership qualifies a signer ONLY when the team has none — the fallback
    // that keeps routing usable before an approver is designated. When the team
    // does have approvers, a member who is not one cannot be named (audit CV-03:
    // members are the requestor population, so this stopped a requestor slipping
    // into an approver team's step).
    const teamHasApprovers = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE team_id = ? LIMIT 1", [step.teamId]);
    for (const s of step.signers) {
      const u = userById[s.userId];
      if (!u) return res.status(400).json({ error: `Unknown signer: ${s.userId}` });
      if (u.active != null && Number(u.active) === 0) return res.status(400).json({ error: `${u.name} is no longer active` });
      // Separation of duties: you cannot route your own request to yourself and
      // then approve it (audit CV-03). Mirrors the direct path's self-refusal.
      if (s.userId === req.user.id) return res.status(400).json({ error: "You can't name yourself as a signer of your own request" });
      const auth = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?", [s.userId, step.teamId]);
      const isMember = u.team_id === step.teamId;
      if (!(auth || (isMember && !teamHasApprovers))) {
        return res.status(400).json({
          error: teamHasApprovers
            ? `${u.name} is not an approver for ${teamById[step.teamId].name}`
            : `${u.name} is neither an approver for nor a member of ${teamById[step.teamId].name}`,
        });
      }
    }
  }

  const orientation = parseOrientation(req.body?.orientation);
  let bakedBuffer, pageRotations;
  try {
    ({ bakedBuffer, pageRotations } = await bakeRequestFile({
      buffer: file.buffer, fileType, orientation, rotation: req.body?.rotation
    }));
  } catch (e) {
    console.error("[create workflow] bake failed", e);
    return res.status(400).json({ error: "Could not process PDF orientation" });
  }
  for (const step of workflow) {
    for (const s of step.signers) {
      s.boxes = s.boxes.map(b => {
        const baked = transformMarkerForBake({ x: b.x, y: b.y, w: b.w, h: b.h, page: b.page || 1 }, pageRotations);
        return { page: b.page || 1, x: baked.x, y: baked.y, w: baked.w, h: baked.h };
      });
      s.dateFields = bakeDateFields(s.dateFields, pageRotations);
      delete s.rotation;
    }
  }

  const id = uid();
  const fileName = storedNameFor(`${id}.${ext}`, confidential);
  // storedName is what goes into requests.file_path: a bucket key when the
  // object-storage copy verified, else the bare filename it has always been.
  const storedName = await writeStored("documents", fileName, sealIfConfidential(bakedBuffer, confidential),
    { contentType: ext === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(`
      INSERT INTO requests (id, requestor_id, file_name, file_path, file_type, target_team_id, marker_json, note, status, created_at, instant_approval, current_step, request_type, confidential, retention_days)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'pending', ?, ?, 1, ?, ?, ?)
    `, [id, req.user.id, file.originalname, storedName, fileType, workflow[0].teamId, note, Date.now(), instantApproval, requestType, confidential, retentionFor(requestType)]);

    for (let i = 0; i < workflow.length; i++) {
      const step = workflow[i];
      const stepId = uid("st");
      const status = i === 0 ? "active" : "pending";
      await conn.execute(
        "INSERT INTO request_steps (id, request_id, step_order, team_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [stepId, id, i + 1, step.teamId, status, Date.now()]
      );
      for (let j = 0; j < step.signers.length; j++) {
        const s = step.signers[j];
        const first = s.boxes[0];
        await conn.execute(
          `INSERT INTO request_step_signers (id, step_id, signer_order, user_id, page, marker_x, marker_y, marker_w, marker_h, rotation, status, date_fields_json, boxes_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          [uid("sg"), stepId, j + 1, s.userId, first.page || 1, first.x, first.y, first.w, first.h, 0, (s.dateFields && s.dateFields.length) ? JSON.stringify(s.dateFields) : null, s.boxes.length > 1 ? JSON.stringify(s.boxes) : null]
        );
      }
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  // Notify the first signer
  await notifyNextSigner(id, file.originalname, req.user.name);

  const row = await queryOne("SELECT * FROM requests WHERE id = ?", [id]);
  res.json({ request: await hydrateRequest(row) });
}

// Direct request: one step, no team, one (or more) arbitrary signers. Unlike the
// team-workflow path it does NOT require the signer to be an approver, to have
// team signing authority, or to already have a signature on file — the recipient
// adds a signature when they go to sign. PDF only (the signing path stamps PDFs).
async function createDirectRequest({ req, res, file, ext, fileType, note, instantApproval, signers, requestType = "general", confidential = 0 }) {
  try {
    const row = await raiseDirectRequest({
      user: req.user, file, ext, fileType, note, instantApproval, signers, requestType, confidential,
      orientation: parseOrientation(req.body?.orientation),
      // The batch flow defers per-document notices and sends ONE summary email per
      // signer afterwards (POST /notify-batch) — otherwise a 10-document batch means
      // 10 back-to-back emails to the same person.
      deferNotify: req.body?.deferNotify === "true" || req.body?.deferNotify === true,
    });
    res.json({ request: await hydrateRequest(row) });
  } catch (e) {
    if (e instanceof DirectRequestError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
}

// A refusal the caller should turn into a 4xx answer (as opposed to a fault).
export class DirectRequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// The direct-request path with no HTTP in it: `user` routes `file` to `signers`
// and gets the new requests row back. POST /api/requests (direct) is one caller;
// the executive-assistant document flow is another, sending a card's current
// bytes to the executive its stage names. Refusals are DirectRequestError.
// retain: false for the executive-assistant board, whose cards keep reading a
// request's signed copy for as long as the card exists.
export async function raiseDirectRequest({ user, file, ext, fileType, note = "", instantApproval = 0, signers, requestType = "general", confidential = 0, orientation = null, deferNotify = false, retain = true }) {
  // PDF and Excel both supported — the signing path stamps each accordingly.
  if (!Array.isArray(signers) || signers.length === 0) throw new DirectRequestError(400, "Add at least one recipient");
  for (const [i, s] of signers.entries()) {
    if (!s.userId) throw new DirectRequestError(400, `Recipient ${i + 1}: userId required`);
    // Accept a boxes[] array (one signer, several signature spots) or the legacy
    // single x/y/w/h shape.
    if (!Array.isArray(s.boxes) || s.boxes.length === 0) {
      if (typeof s.x === "number" && typeof s.y === "number" && typeof s.w === "number" && typeof s.h === "number") {
        s.boxes = [{ page: s.page || 1, x: s.x, y: s.y, w: s.w, h: s.h }];
      } else {
        throw new DirectRequestError(400, `Recipient ${i + 1}: signature box not placed`);
      }
    }
    if (s.boxes.some(b => typeof b.x !== "number" || typeof b.y !== "number" || typeof b.w !== "number" || typeof b.h !== "number")) {
      throw new DirectRequestError(400, `Recipient ${i + 1}: invalid signature box`);
    }
  }

  const userIds = [...new Set(signers.map(s => s.userId))];
  if (userIds.includes(user.id)) throw new DirectRequestError(400, "You can't request a signature from yourself");
  const userRows = await query(`SELECT id FROM users WHERE id IN (${userIds.map(() => "?").join(",")})`, userIds);
  if (userRows.length !== userIds.length) throw new DirectRequestError(400, "One or more recipients no longer exist");

  let bakedBuffer, pageRotations;
  try {
    ({ bakedBuffer, pageRotations } = await bakeRequestFile({ buffer: file.buffer, fileType, orientation }));
  } catch (e) {
    console.error("[create direct] bake failed", e);
    throw new DirectRequestError(400, "Could not process PDF orientation");
  }
  for (const s of signers) {
    s.boxes = s.boxes.map(b => {
      const baked = transformMarkerForBake({ x: b.x, y: b.y, w: b.w, h: b.h, page: b.page || 1 }, pageRotations);
      return { page: b.page || 1, x: baked.x, y: baked.y, w: baked.w, h: baked.h };
    });
    s.dateFields = bakeDateFields(s.dateFields, pageRotations);
  }

  const id = uid();
  const fileName = storedNameFor(`${id}.${ext}`, confidential);
  // storedName is what goes into requests.file_path: a bucket key when the
  // object-storage copy verified, else the bare filename it has always been.
  const storedName = await writeStored("documents", fileName, sealIfConfidential(bakedBuffer, confidential),
    { contentType: ext === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute(`
      INSERT INTO requests (id, requestor_id, file_name, file_path, file_type, target_team_id, marker_json, note, status, created_at, instant_approval, current_step, request_type, confidential, retention_days)
      VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 'pending', ?, ?, 1, ?, ?, ?)
    `, [id, user.id, file.originalname, storedName, fileType, note, Date.now(), instantApproval, requestType, confidential, retain ? retentionFor(requestType) : null]);

    const stepId = uid("st");
    await conn.execute(
      "INSERT INTO request_steps (id, request_id, step_order, team_id, status, created_at) VALUES (?, ?, 1, NULL, 'active', ?)",
      [stepId, id, Date.now()]
    );
    for (let j = 0; j < signers.length; j++) {
      const s = signers[j];
      const first = s.boxes[0];
      await conn.execute(
        `INSERT INTO request_step_signers (id, step_id, signer_order, user_id, page, marker_x, marker_y, marker_w, marker_h, rotation, status, date_fields_json, boxes_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [uid("sg"), stepId, j + 1, s.userId, first.page || 1, first.x, first.y, first.w, first.h, 0, s.dateFields.length ? JSON.stringify(s.dateFields) : null, s.boxes.length > 1 ? JSON.stringify(s.boxes) : null]
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  if (!deferNotify) await notifyNextSigner(id, file.originalname, user.name);
  return await queryOne("SELECT * FROM requests WHERE id = ?", [id]);
}

// Tell whoever is next in line that the document has reached them. Mid-workflow
// (previousSignerName given) this names the person who just signed — "X has
// signed the document and it is now waiting for your approval" — instead of the
// generic new-request notice used for the very first signer.
async function notifyNextSigner(requestId, fileName, requestorName, previousSignerName = null) {
  const next = await getNextPendingSigner(requestId);
  if (!next) return;
  const u = await queryOne("SELECT * FROM users WHERE id = ?", [next.user_id]);
  if (!u) return;
  // Mid-workflow callers don't carry the raiser's name — look it up so the
  // notification never shows a blank "sent by".
  let raisedBy = requestorName;
  if (!raisedBy) {
    const r = await queryOne(
      "SELECT u.name FROM requests rq JOIN users u ON u.id = rq.requestor_id WHERE rq.id = ?", [requestId]);
    raisedBy = r?.name || "";
  }
  // Confidential routes swap to the redacted templates, which name neither the
  // document nor the note.
  const conf = await queryOne("SELECT confidential FROM requests WHERE id = ?", [requestId]);
  notifyUser({
    user: u, requestId,
    template: previousSignerName ? "your_turn" : "new_request",
    ctx: {
      approverName: u.name, requestorName: raisedBy, previousSignerName,
      fileName, teamName: "(workflow step)", requestId,
      confidential: !!conf?.confidential,
      // approveToken withheld until domain authentication is live — see the
      // matching note in the team-request send above.
    }
  }).catch(e => console.error("email fail", e));
}

export async function getNextPendingSigner(requestId) {
  return await queryOne(`
    SELECT sg.* FROM request_step_signers sg
    JOIN request_steps st ON st.id = sg.step_id
    WHERE st.request_id = ? AND st.status = 'active' AND sg.status = 'pending'
    ORDER BY sg.signer_order ASC LIMIT 1
  `, [requestId]);
}

// May this person reject this request, in its current state? See the note
// above the reject route for the rule.
export async function canReject(user, row) {
  if (row.status === "approved_pending") return row.approver_id === user.id;
  if (row.status !== "pending") return false;
  const next = await getNextPendingSigner(row.id);
  if (next) return next.user_id === user.id;
  // No step signers at all → a legacy single-team request, where the team's
  // signing authority is the approval authority. A workflow request whose
  // active step has no pending signer is nobody's to reject.
  const hasSteps = await queryOne("SELECT 1 AS ok FROM request_steps WHERE request_id = ? LIMIT 1", [row.id]);
  if (hasSteps || !row.target_team_id) return false;
  const auth = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?", [user.id, row.target_team_id]);
  return !!auth;
}

// ============================================================
//   authorise access
// ============================================================
export async function authoriseAccess(user, row) {
  if (!row) return false;
  // Confidential documents exclude the IT Admin BY DESIGN — that is the whole
  // point of the feature. Must stay above the admin shortcut below.
  if (row.confidential && user.role === "admin") return false;
  if (user.role === "admin") return true;
  if (user.id === row.requestor_id) return true;
  if (user.id === row.approver_id) return true;
  // Workflow signer access
  const sg = await queryOne(`
    SELECT 1 AS ok FROM request_step_signers sg
    JOIN request_steps st ON st.id = sg.step_id
    WHERE st.request_id = ? AND sg.user_id = ?
  `, [row.id, user.id]);
  if (sg) return true;
  if (row.status === "pending" && row.target_team_id) {
    const auth = await queryOne(
      "SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?",
      [user.id, row.target_team_id]
    );
    if (auth) return true;
  }
  // The approver who recommended changes has already read it, and reviews the
  // revision when it comes back.
  const rec = await queryOne(
    "SELECT 1 AS ok FROM request_recommendations WHERE request_id = ? AND requested_by = ? LIMIT 1",
    [row.id, user.id]);
  if (rec) return true;
  // The WAQF HOD may view any document forwarded to them for Shz Saab approval.
  // View-only: the existence of a shz_forwards row is what grants the sight.
  // Since 2026-11-25 also anyone who holds signing authority for the team it
  // went to (not for a confidential one) — shz.js canSeeForward is the rule.
  if (await canSeeForward(user, row.id)) return true;
  // An executive assistant may open what the executives they assist have been
  // sent — the same documents their executive tab already LISTS (assist.js):
  // the pending queue with "view", everything with "dashboard" — and on HQHB
  // everything with "view" too (owner, 2026-11-24, HQHB only). Without this the
  // tab listed a document and then refused to open it (owner, 2026-10-31).
  // Never a confidential one: those stay with the people named on them.
  if (user.role === "executive_assistant" && !row.confidential) {
    const links = await query(
      "SELECT executive_id, can_view, can_dashboard FROM executive_assistants WHERE assistant_id = ?", [user.id]);
    for (const l of links) {
      const viewing = l.can_view == null || Number(l.can_view) === 1;
      const allowed = Number(l.can_dashboard) === 1
        || (viewing && (row.status === "pending" || deploymentOrg() === "hqhb"));
      if (allowed && await isExecutiveOn(l.executive_id, row)) return true;
    }
  }
  return false;
}

// Is this person one of the document's signers — the same test the assistant's
// executive tab uses to list it (assist.js GET /:executiveId/requests).
async function isExecutiveOn(userId, row) {
  if (row.approver_id === userId) return true;
  const sg = await queryOne(
    `SELECT 1 AS ok FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id
      WHERE st.request_id = ? AND sg.user_id = ?`, [row.id, userId]);
  if (sg) return true;
  if (row.status === "pending" && row.target_team_id) {
    const auth = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?", [userId, row.target_team_id]);
    if (auth) return true;
  }
  return false;
}

// ============================================================
//   preview / download
// ============================================================
router.get("/:id/file", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).end();
    if (!(await authoriseAccess(req.user, row))) return res.status(403).end();
    if (row.files_purged_at) return res.status(410).json(removedBody(row));
    if (row.confidential) {
      const gate = await requireUnlocked(req, row);
      if (gate) return res.status(403).json(gate);
      if (req.query?.download === "1" && !(row.requestor_id === req.user.id && row.status === "approved")) {
        return res.status(403).json({ error: "Confidential documents can only be downloaded by the requestor, once fully signed" });
      }
      await logAccess(req, row.id, req.query?.download === "1" ? "download" : "view");
    }
    res.type(row.file_type === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(await readStored("documents", row.file_path));
  } catch (e) { next(e); }
});

router.get("/:id/signed", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).end();
    if (!(await authoriseAccess(req.user, row))) return res.status(403).end();
    if (row.files_purged_at) return res.status(410).json(removedBody(row));
    if (!row.signed_file_path) return res.status(404).json({ error: "Signed version not available" });
    // Excel requests approved before real .xlsx stamping existed recorded a
    // ".signed.json" manifest rather than a document — serve the original for those.
    if (/\.json$/i.test(row.signed_file_path)) return res.send(await readStored("documents", row.file_path));
    if (row.confidential) {
      const gate = await requireUnlocked(req, row);
      if (gate) return res.status(403).json(gate);
      // Taking a copy OUT of SignFlow is restricted to the requestor, and only
      // once the document is fully signed. (Viewing already puts the bytes in
      // the participant's browser, so this is a policy control, not a
      // cryptographic one — an approver who can read it could save it.)
      const wantsDownload = req.query?.download === "1";
      if (wantsDownload && !(row.requestor_id === req.user.id && row.status === "approved")) {
        return res.status(403).json({ error: "Confidential documents can only be downloaded by the requestor, once fully signed" });
      }
      await logAccess(req, row.id, wantsDownload ? "download" : "view");
    }
    // Taking a copy away (?download=1) or printing it (?package=1): the signed
    // document together with its supporting documents, as one PDF
    // (signedPackage.js). Viewing in SignFlow stays the signed document alone —
    // the supporting documents are listed beside it there.
    if ((req.query?.download === "1" || req.query?.package === "1") && row.file_type === "pdf") {
      const pkg = await signedPackage(row).catch((e) => { console.error("[signed] package failed", row.id, e.message); return null; });
      if (pkg) {
        res.set("X-Supporting-Included", String(pkg.included));
        if (pkg.skipped.length) res.set("X-Supporting-Skipped", String(pkg.skipped.length));
        return res.type("application/pdf").send(pkg.bytes);
      }
    }
    res.type(row.file_type === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(await readStored("signed", row.signed_file_path));
  } catch (e) { next(e); }
});

// ---------- POST /:id/unlock — email a fresh code ----------
router.post("/:id/unlock", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).end();
    if (!row.confidential) return res.status(400).json({ error: "This document is not confidential" });
    // Deliberately AFTER the confidential check but using the same rule as
    // viewing: only participants may request a code. Admins are not participants.
    if (!(await authoriseAccess(req.user, row))) return res.status(403).end();

    // users.email is the WORK email — setting one promotes it to `email` and
    // demotes the old oneAccess address to secondary_email (see auth.js
    // /me/work-email). Every other notification uses `email`; this must too, or
    // the code goes to the superseded @onelogin.com address the user can't read.
    // oneAccess users who never captured a work email carry a placeholder
    // @oneaccess.local address; fail loudly rather than leaving them waiting for
    // a code that can never arrive. Checked BEFORE issuing, so an undeliverable
    // request neither writes a row nor consumes their rate limit.
    const to = req.userRow?.email;
    if (!to || /@oneaccess\.local$/i.test(to)) {
      return res.status(400).json({
        error: "Add your work email address before opening confidential documents",
        code: "no_work_email"
      });
    }

    const since = Date.now() - UNLOCK_ISSUE_WINDOW_MS;
    const recent = await queryOne(
      "SELECT COUNT(*) AS n FROM confidential_unlocks WHERE request_id = ? AND user_id = ? AND issued_at > ?",
      [row.id, req.user.id, since]
    );
    if (Number(recent?.n || 0) >= UNLOCK_MAX_ISSUES) {
      return res.status(429).json({ error: "Too many codes requested. Try again in 15 minutes." });
    }

    const code = newUnlockCode();
    const now = Date.now();
    await execute(
      `INSERT INTO confidential_unlocks (id, request_id, user_id, code_hash, issued_at, code_expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [uid("cu"), row.id, req.user.id, bcrypt.hashSync(code, 10), now, now + UNLOCK_CODE_TTL_MS]
    );

    // Sent directly, NOT via notifyUser: an unlock code must arrive even when
    // the user has switched workflow email notifications off.
    await sendEmail({
      to, template: "confidential_unlock_code",
      ctx: { name: req.user.name, code, minutes: Math.round(UNLOCK_CODE_TTL_MS / 60000) }
    }).catch(e => console.error("[unlock] email failed", e));
    await logAccess(req, row.id, "unlock_sent");

    res.json({ sent: true, to: maskEmail(to), expiresInMs: UNLOCK_CODE_TTL_MS });
  } catch (e) { next(e); }
});

// ---------- POST /:id/unlock/verify — open the 60-second window ----------
router.post("/:id/unlock/verify", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).end();
    if (!row.confidential) return res.status(400).json({ error: "This document is not confidential" });
    if (!(await authoriseAccess(req.user, row))) return res.status(403).end();

    const code = String(req.body?.code || "").trim();
    if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: "Enter the 6-digit code" });

    const rec = await queryOne(
      `SELECT * FROM confidential_unlocks
        WHERE request_id = ? AND user_id = ? AND consumed_at IS NULL
        ORDER BY issued_at DESC LIMIT 1`,
      [row.id, req.user.id]
    );
    if (!rec) return res.status(400).json({ error: "Request a code first", code: "no_code" });
    if (Date.now() > Number(rec.code_expires_at)) {
      return res.status(400).json({ error: "That code has expired. Request a new one.", code: "code_expired" });
    }
    if (Number(rec.attempts) >= UNLOCK_MAX_ATTEMPTS) {
      return res.status(400).json({ error: "Too many wrong attempts. Request a new code.", code: "too_many_attempts" });
    }
    if (!bcrypt.compareSync(code, rec.code_hash)) {
      await execute("UPDATE confidential_unlocks SET attempts = attempts + 1 WHERE id = ?", [rec.id]);
      await logAccess(req, row.id, "unlock_fail");
      const left = UNLOCK_MAX_ATTEMPTS - (Number(rec.attempts) + 1);
      return res.status(400).json({
        error: left > 0 ? `Incorrect code. ${left} attempt${left === 1 ? "" : "s"} left.` : "Too many wrong attempts. Request a new code.",
        attemptsLeft: Math.max(0, left)
      });
    }

    // The clock starts HERE, immediately before the document loads, so the
    // window is 60s of actual visibility rather than being eaten by the email.
    const now = Date.now();
    const endsAt = now + UNLOCK_WINDOW_MS;
    await execute("UPDATE confidential_unlocks SET consumed_at = ?, window_ends_at = ? WHERE id = ?", [now, endsAt, rec.id]);
    await logAccess(req, row.id, "unlock_ok");
    res.json({ ok: true, windowEndsAt: endsAt, windowMs: UNLOCK_WINDOW_MS });
  } catch (e) { next(e); }
});

// ---------- POST /notify-batch — one summary notice per signer ----------
// Called by the batch flow after its requests are created with deferNotify.
// Groups the caller's OWN pending requests by whoever signs next and sends each
// signer a single email listing every document by the name the requestor
// uploaded — with the same Review button — instead of one email per document.
router.post("/notify-batch", authRequired, async (req, res, next) => {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(Boolean).slice(0, 20);
    if (ids.length === 0) return res.status(400).json({ error: "ids required" });

    const ph = ids.map(() => "?").join(",");
    // Only the raiser may trigger notices, and only for still-pending requests —
    // this endpoint can announce someone's OWN batch, nothing else.
    const rows = await query(
      `SELECT * FROM requests WHERE id IN (${ph}) AND requestor_id = ? AND status = 'pending'`,
      [...ids, req.user.id]);

    const bySigner = new Map(); // user_id -> [{ row, signer }]
    for (const row of rows) {
      const signer = await getNextPendingSigner(row.id);
      if (!signer) continue;
      if (!bySigner.has(signer.user_id)) bySigner.set(signer.user_id, []);
      bySigner.get(signer.user_id).push(row);
    }

    const sends = [];
    for (const [signerId, docs] of bySigner) {
      const u = await queryOne("SELECT * FROM users WHERE id = ?", [signerId]);
      if (!u) continue;
      if (docs.length === 1) {
        // A one-document "batch" reads exactly like the classic notice.
        const row = docs[0];
        sends.push(notifyUser({
          user: u, requestId: row.id, template: "new_request",
          ctx: {
            approverName: u.name, requestorName: req.user.name,
            fileName: row.file_name, confidential: !!row.confidential, requestId: row.id,
          },
        }));
      } else {
        // Confidential names never travel by email — the batch prompt applies to
        // every document, so the whole list redacts together.
        const fileNames = docs.map(d => d.confidential ? "Confidential document" : d.file_name);
        sends.push(notifyUser({
          user: u, requestId: docs[0].id, template: "new_request_batch",
          ctx: {
            approverName: u.name, requestorName: req.user.name,
            count: docs.length, fileNames,
            confidential: docs.every(d => !!d.confidential),
          },
        }));
      }
    }
    await Promise.allSettled(sends);
    res.json({ notified: bySigner.size, requests: rows.length });
  } catch (e) { next(e); }
});

// ============================================================
//   approve  — handles both legacy and workflow paths
// ============================================================
// Exported so the "approve on behalf" (assist) route can reuse the exact same
// signing logic. It reads the acting signer from req.user / req.userRow, so the
// assist route calls it with an executive-shaped req (see routes/assist.js) —
// keeping one single code path for all approvals.
// The signer may pick WHICH of their signatures to stamp (body.signatureId).
// Resolved once, by overwriting req.userRow.signature_path in place: every
// downstream site — stamping, applied_signature_path, the step-signer record —
// reads that field, so none of the ~18 call sites can miss the choice. With no
// signatureId the default (users.signature_path) applies, which is also the
// auto-selection when a user has only one signature.
async function applyChosenSignature(req) {
  const sid = req.body?.signatureId;
  if (!sid) return null;
  const row = await queryOne(
    "SELECT * FROM user_signatures WHERE id = ? AND user_id = ?", [String(sid), req.user.id]);
  if (!row) return "That signature does not exist";
  req.userRow.signature_path = row.file_path;
  req.userRow.signature_aspect = row.aspect;
  return null;
}

export async function approveRequestHandler(req, res, next) {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Not found" });
    if (row.status !== "pending") return res.status(400).json({ error: "Not pending" });
    if (!req.user.hasSignature) return res.status(400).json({ error: "Add your signature first" });
    const sigErr = await applyChosenSignature(req);
    if (sigErr) return res.status(400).json({ error: sigErr });

    // You cannot sign what you are not currently permitted to see.
    if (row.confidential) {
      const gate = await requireUnlocked(req, row);
      if (gate) return res.status(403).json(gate);
      await logAccess(req, row.id, "sign");
    }

    // Workflow path?
    const next = await getNextPendingSigner(row.id);
    if (next) return await approveWorkflowStep({ req, res, row, signer: next });

    // Legacy single-marker (team path) — still approver-only + team authority.
    // No role gate: holding the team's signing authority is the authorisation
    // (checked immediately below), so any user an admin appoints can sign.
    if (!row.target_team_id || !row.marker_json) return res.status(400).json({ error: "Request misconfigured" });
    const auth = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?", [req.user.id, row.target_team_id]);
    if (!auth) return res.status(403).json({ error: "No signing authority for this team" });

    // marker_json holds one box (legacy) or an array — the approver signs in each.
    const parsedMarker = JSON.parse(row.marker_json);
    const markerList = Array.isArray(parsedMarker) ? parsedMarker : [parsedMarker];
    const signedAt = Date.now();

    // HQHB: the approver asked for a date and the requestor placed none — add one
    // under each signature box and persist it, so the signed document and every
    // later preview agree (see autoDateFieldsBelow).
    if (wantsDate(req) && parseDateFields(row.signer_date_fields_json).length === 0) {
      const auto = autoDateFieldsBelow(markerList.map(m => ({ page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h })));
      await execute("UPDATE requests SET signer_date_fields_json = ? WHERE id = ?", [JSON.stringify(auto), row.id]);
      row.signer_date_fields_json = JSON.stringify(auto);
    }

    let signedPath = null;
    // HQHB: this signature's Sign Number (null elsewhere).
    await assignSignNo({ requestId: row.id, signerRef: "single", signerId: req.user.id, signerName: req.user.name, signedAt, req });
    // Printed with its check code, as a workflow's are.
    const signNo = (await signNumbersFor(row.id)).get("single") || null;
    try {
      const sig = await signatureSource(req.userRow.signature_path);
      // every signature box + any date fields the requestor placed for the
      // approver, all showing this approval's date.
      signedPath = await stampAndStore({
        row,
        stamps: [
          ...markerList.map(m => ({ ...sig, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h, signerName: req.user.name, signedAt, signNo })),
          ...dateStampsFor(row.signer_date_fields_json, signedAt)
        ],
      });
      await stampSignedAttachments({ row, user: req.user, sig, signedAt });
    } catch (e) {
      console.error("[approve] stamp failed", e);
      await releaseSignNo(row.id, "single");
      return res.status(500).json({ error: "Failed to stamp signature" });
    }

    // The APPROVER decides at approval time: instant (finalise now) or the
    // 1-hour rejection window. Legacy requests created with instant_approval
    // keep behaving as before.
    const instant = wantsInstant(req) || !!row.instant_approval;
    if (instant) {
      await execute(`
        UPDATE requests SET status = 'approved', approver_id = ?, approved_at = ?, finalized_at = ?,
          applied_signature_path = ?, signed_file_path = ?
        WHERE id = ?
      `, [req.user.id, Date.now(), Date.now(), req.userRow.signature_path, signedPath, row.id]);
      // Instant → notify the requestor now. Window → the scheduler emails when
      // the hour lapses; a rejection inside the window sends the reject email.
      const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
      notifyUser({
        user: requestor, requestId: row.id, template: "approved",
        ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, requestId: row.id }
      }).catch(() => {});
      notifyRouteOfCompletion(row.id).catch(() => {}); // HQHB: everyone on the route, with the signed copy
    } else {
      await execute(`
        UPDATE requests SET status = 'approved_pending', approver_id = ?, approved_at = ?,
          applied_signature_path = ?, signed_file_path = ?
        WHERE id = ?
      `, [req.user.id, Date.now(), req.userRow.signature_path, signedPath, row.id]);
    }

    const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
    res.json({ request: await hydrateRequest(updated), approvalWindowMs: instant ? 0 : APPROVAL_WINDOW_MS });
  } catch (e) { next(e); }
}
router.post("/:id/approve", authRequired, approveRequestHandler);

// Approver's choice, sent with the approve action: { instant: true } finalises
// immediately; anything else keeps the 1-hour rejection window.
function wantsInstant(req) {
  const v = req.body?.instant;
  return v === true || v === "true" || v === 1 || v === "1";
}

async function approveWorkflowStep({ req, res, row, signer }) {
  if (signer.user_id !== req.user.id) {
    const u = await queryOne("SELECT name FROM users WHERE id = ?", [signer.user_id]);
    return res.status(403).json({ error: `Awaiting signature from ${u?.name || "another signer"}` });
  }

  // Re-build from the ORIGINAL applying ALL signed signers + this one. Works for
  // both PDFs (pdf-lib) and Excel workbooks (embedded images) — see below.

  // Mark this signer as signed FIRST so the rebuild includes it
  await execute(
    "UPDATE request_step_signers SET status = 'signed', signed_at = ?, signature_path = ? WHERE id = ?",
    [Date.now(), req.userRow.signature_path, signer.id]
  );

  // HQHB: the approver asked for a date and the requestor placed none for them —
  // persist one under each of their signature boxes BEFORE the rebuild reads
  // this row, so it is stamped now and survives every later signer's rebuild.
  let autoDated = false;
  if (wantsDate(req) && parseDateFields(signer.date_fields_json).length === 0) {
    const auto = autoDateFieldsBelow(signerBoxes(signer));
    await execute("UPDATE request_step_signers SET date_fields_json = ? WHERE id = ?", [JSON.stringify(auto), signer.id]);
    autoDated = true;
  }

  // HQHB: this signer's Sign Number, then every number given so far on this
  // document — the rebuild reprints them all, unchanged.
  const stepRow = await queryOne("SELECT step_order FROM request_steps WHERE id = ?", [signer.step_id]);
  await assignSignNo({ requestId: row.id, signerRef: signer.id, signerId: req.user.id, signerName: req.user.name, stepOrder: stepRow?.step_order ?? null, signedAt: Date.now(), req });
  const signNos = await signNumbersFor(row.id);

  // Collect all signed signers in order to stamp
  const allSigned = await query(`
    SELECT sg.*, u.name AS user_name FROM request_step_signers sg
    JOIN request_steps st ON st.id = sg.step_id
    JOIN users u ON u.id = sg.user_id
    WHERE st.request_id = ? AND sg.status = 'signed'
    ORDER BY st.step_order, sg.signer_order
  `, [row.id]);

  let signedPath;
  try {
    // Read inside the try, so a signature that cannot be read rolls the signer
    // back exactly as a stamping failure does.
    const sigs = await signatureSources(allSigned.map(s => s.signature_path));
    const stamps = allSigned.flatMap(s => {
      const signedAt = s.signed_at ? Number(s.signed_at) : Date.now();
      return [
        // one stamp per signature box this signer placed (multi-box)
        ...signerBoxes(s).map(b => ({
          ...sigs.get(s.signature_path),
          page: b.page, x: b.x, y: b.y, w: b.w, h: b.h,
          signerName: s.user_name,
          signedAt,
          signNo: signNos.get(s.id) || null,
        })),
        // the signer's own placeable date fields, all showing their signing date
        ...dateStampsFor(s.date_fields_json, signedAt)
      ];
    });
    signedPath = await stampAndStore({ row, stamps });
    // Supporting documents marked "needs signature" are signed by this approval.
    await stampSignedAttachments({ row, user: req.user, sig: await signatureSource(req.userRow.signature_path), signedAt: Date.now() });
  } catch (e) {
    console.error("[approve workflow] stamp failed", e);
    await releaseSignNo(row.id, signer.id);
    // Roll back the signer status so it can be retried
    await execute("UPDATE request_step_signers SET status = 'pending', signed_at = NULL, signature_path = NULL WHERE id = ?", [signer.id]);
    // …and the date we auto-added for this attempt, so a retry starts clean.
    if (autoDated) await execute("UPDATE request_step_signers SET date_fields_json = NULL WHERE id = ?", [signer.id]);
    return res.status(500).json({ error: "Failed to stamp signature" });
  }

  // Are there more pending signers in this step?
  const remainingInStep = await queryOne(
    "SELECT 1 AS ok FROM request_step_signers WHERE step_id = ? AND status = 'pending'",
    [signer.step_id]
  );

  if (remainingInStep) {
    // Same step still active — just update signed file path
    await execute("UPDATE requests SET signed_file_path = ?, applied_signature_path = ? WHERE id = ?",
      [signedPath, req.userRow.signature_path, row.id]);
    await notifyNextSigner(row.id, row.file_name, "", req.user.name);
  } else {
    // Mark step done
    await execute("UPDATE request_steps SET status = 'done' WHERE id = ?", [signer.step_id]);
    // Activate next step?
    const nextStep = await queryOne(
      "SELECT * FROM request_steps WHERE request_id = ? AND status = 'pending' ORDER BY step_order ASC LIMIT 1",
      [row.id]
    );
    if (nextStep) {
      await execute("UPDATE request_steps SET status = 'active' WHERE id = ?", [nextStep.id]);
      await execute("UPDATE requests SET signed_file_path = ?, applied_signature_path = ?, current_step = ? WHERE id = ?",
        [signedPath, req.userRow.signature_path, nextStep.step_order, row.id]);
      await notifyNextSigner(row.id, row.file_name, "", req.user.name);
    } else {
      // All steps done — the signer completing the workflow chooses: finalize
      // instantly or enter the 1-hour rejection window.
      const instant = wantsInstant(req) || !!row.instant_approval;
      if (instant) {
        await execute(`
          UPDATE requests SET status = 'approved', approver_id = ?, approved_at = ?, finalized_at = ?,
            applied_signature_path = ?, signed_file_path = ?
          WHERE id = ?
        `, [req.user.id, Date.now(), Date.now(), req.userRow.signature_path, signedPath, row.id]);
        // Instant → tell the requestor now. Window → the scheduler emails when the
        // hour lapses (or the reject email goes out if the approver rejects first).
        const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
        notifyUser({
          user: requestor, requestId: row.id, template: "approved",
          ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, requestId: row.id }
        }).catch(() => {});
        notifyRouteOfCompletion(row.id).catch(() => {}); // HQHB: everyone on the route, with the signed copy
      } else {
        await execute(`
          UPDATE requests SET status = 'approved_pending', approver_id = ?, approved_at = ?,
            applied_signature_path = ?, signed_file_path = ?
          WHERE id = ?
        `, [req.user.id, Date.now(), req.userRow.signature_path, signedPath, row.id]);
      }
    }
  }

  const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
  res.json({ request: await hydrateRequest(updated), approvalWindowMs: (wantsInstant(req) || row.instant_approval) ? 0 : APPROVAL_WINDOW_MS });
}

// ============================================================
//   batch approve — one signature, many requests
// ============================================================
router.post("/batch-approve", authRequired, requireRole(...SIGNER_ROLES), async (req, res, next) => {
  try {
    if (!req.user.hasSignature) return res.status(400).json({ error: "Add your signature first" });
    // One chosen signature applies to the whole batch.
    const sigErr = await applyChosenSignature(req);
    if (sigErr) return res.status(400).json({ error: sigErr });
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(Boolean) : [];
    if (ids.length === 0) return res.status(400).json({ error: "ids required" });

    const results = { approved: [], failed: [] };
    for (const id of ids) {
      try {
        // Reuse the same single-approve logic by simulating a per-request approve call.
        const row = await queryOne("SELECT * FROM requests WHERE id = ?", [id]);
        if (!row) { results.failed.push({ id, error: "Not found" }); continue; }
        if (row.status !== "pending") { results.failed.push({ id, error: "Not pending" }); continue; }

        const next = await getNextPendingSigner(row.id);
        if (next) {
          if (next.user_id !== req.user.id) {
            const u = await queryOne("SELECT name FROM users WHERE id = ?", [next.user_id]);
            results.failed.push({ id, error: `Awaiting ${u?.name || "another signer"}` });
            continue;
          }
          // Manually run the workflow-step approval inline (avoid res manipulation).
          const ok = await approveWorkflowStepInline({ req, row, signer: next });
          if (ok.error) results.failed.push({ id, error: ok.error });
          else results.approved.push(id);
        } else {
          // Legacy single-marker path
          if (!row.target_team_id || !row.marker_json) {
            results.failed.push({ id, error: "Misconfigured" });
            continue;
          }
          const auth = await queryOne("SELECT 1 AS ok FROM signing_authority WHERE user_id = ? AND team_id = ?", [req.user.id, row.target_team_id]);
          if (!auth) { results.failed.push({ id, error: "No authority" }); continue; }
          // one box (legacy) or an array — stamp every box, same as single approve.
          const parsedMarker = JSON.parse(row.marker_json);
          const markerList = Array.isArray(parsedMarker) ? parsedMarker : [parsedMarker];
          const signedAt = Date.now();
          let signedPath;
          await assignSignNo({ requestId: row.id, signerRef: "single", signerId: req.user.id, signerName: req.user.name, signedAt, req });
          const signNo = (await signNumbersFor(row.id)).get("single") || null;
          try {
            const sig = await signatureSource(req.userRow.signature_path);
            signedPath = await stampAndStore({
              row,
              stamps: [
                ...markerList.map(m => ({ ...sig, page: m.page || 1, x: m.x, y: m.y, w: m.w, h: m.h, signerName: req.user.name, signedAt, signNo })),
                ...dateStampsFor(row.signer_date_fields_json, signedAt)
              ],
            });
            await stampSignedAttachments({ row, user: req.user, sig, signedAt });
          } catch (e) {
            await releaseSignNo(row.id, "single");
            results.failed.push({ id, error: "Stamp failed" });
            continue;
          }
          if (wantsInstant(req) || row.instant_approval) {
            await execute(`UPDATE requests SET status = 'approved', approver_id = ?, approved_at = ?, finalized_at = ?, applied_signature_path = ?, signed_file_path = ? WHERE id = ?`,
              [req.user.id, Date.now(), Date.now(), req.userRow.signature_path, signedPath, row.id]);
            const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
            notifyUser({
              user: requestor, requestId: row.id, template: "approved",
              ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, requestId: row.id }
            }).catch(() => {});
            notifyRouteOfCompletion(row.id).catch(() => {}); // HQHB: everyone on the route, with the signed copy
          } else {
            await execute(`UPDATE requests SET status = 'approved_pending', approver_id = ?, approved_at = ?, applied_signature_path = ?, signed_file_path = ? WHERE id = ?`,
              [req.user.id, Date.now(), req.userRow.signature_path, signedPath, row.id]);
          }
          results.approved.push(id);
        }
      } catch (e) {
        results.failed.push({ id, error: e.message || String(e) });
      }
    }

    res.json(results);
  } catch (e) { next(e); }
});

// Inline workflow-step approval used by batch-approve. Returns { error?: string }.
async function approveWorkflowStepInline({ req, row, signer }) {
  await execute(
    "UPDATE request_step_signers SET status = 'signed', signed_at = ?, signature_path = ? WHERE id = ?",
    [Date.now(), req.userRow.signature_path, signer.id]
  );
  const stepRow = await queryOne("SELECT step_order FROM request_steps WHERE id = ?", [signer.step_id]);
  await assignSignNo({ requestId: row.id, signerRef: signer.id, signerId: req.user.id, signerName: req.user.name, stepOrder: stepRow?.step_order ?? null, signedAt: Date.now(), req });
  const signNos = await signNumbersFor(row.id);

  const allSigned = await query(`
    SELECT sg.*, u.name AS user_name FROM request_step_signers sg
    JOIN request_steps st ON st.id = sg.step_id
    JOIN users u ON u.id = sg.user_id
    WHERE st.request_id = ? AND sg.status = 'signed'
    ORDER BY st.step_order, sg.signer_order
  `, [row.id]);

  let signedPath;
  try {
    const sigs = await signatureSources(allSigned.map(s => s.signature_path));
    const stamps = allSigned.flatMap(s => {
      const signedAt = s.signed_at ? Number(s.signed_at) : Date.now();
      return [
        // one stamp per signature box this signer placed (multi-box)
        ...signerBoxes(s).map(b => ({
          ...sigs.get(s.signature_path),
          page: b.page, x: b.x, y: b.y, w: b.w, h: b.h,
          signerName: s.user_name,
          signedAt,
          signNo: signNos.get(s.id) || null,
        })),
        // the signer's own placeable date fields, all showing their signing date
        ...dateStampsFor(s.date_fields_json, signedAt)
      ];
    });
    signedPath = await stampAndStore({ row, stamps });
    // Supporting documents marked "needs signature" are signed by this approval.
    await stampSignedAttachments({ row, user: req.user, sig: await signatureSource(req.userRow.signature_path), signedAt: Date.now() });
  } catch (e) {
    await releaseSignNo(row.id, signer.id);
    await execute("UPDATE request_step_signers SET status = 'pending', signed_at = NULL, signature_path = NULL WHERE id = ?", [signer.id]);
    return { error: "Stamp failed" };
  }

  const remainingInStep = await queryOne(
    "SELECT 1 AS ok FROM request_step_signers WHERE step_id = ? AND status = 'pending'",
    [signer.step_id]
  );

  if (remainingInStep) {
    await execute("UPDATE requests SET signed_file_path = ?, applied_signature_path = ? WHERE id = ?",
      [signedPath, req.userRow.signature_path, row.id]);
    await notifyNextSigner(row.id, row.file_name, "", req.user.name);
  } else {
    await execute("UPDATE request_steps SET status = 'done' WHERE id = ?", [signer.step_id]);
    const nextStep = await queryOne(
      "SELECT * FROM request_steps WHERE request_id = ? AND status = 'pending' ORDER BY step_order ASC LIMIT 1",
      [row.id]
    );
    if (nextStep) {
      await execute("UPDATE request_steps SET status = 'active' WHERE id = ?", [nextStep.id]);
      await execute("UPDATE requests SET signed_file_path = ?, applied_signature_path = ?, current_step = ? WHERE id = ?",
        [signedPath, req.userRow.signature_path, nextStep.step_order, row.id]);
      await notifyNextSigner(row.id, row.file_name, "", req.user.name);
    } else {
      if (wantsInstant(req) || row.instant_approval) {
        await execute(`UPDATE requests SET status = 'approved', approver_id = ?, approved_at = ?, finalized_at = ?, applied_signature_path = ?, signed_file_path = ? WHERE id = ?`,
          [req.user.id, Date.now(), Date.now(), req.userRow.signature_path, signedPath, row.id]);
        // Instant → notify now; window → the scheduler emails at finalisation.
        const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
        notifyUser({
          user: requestor, requestId: row.id, template: "approved",
          ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, requestId: row.id }
        }).catch(() => {});
        notifyRouteOfCompletion(row.id).catch(() => {}); // HQHB: everyone on the route, with the signed copy
      } else {
        await execute(`UPDATE requests SET status = 'approved_pending', approver_id = ?, approved_at = ?, applied_signature_path = ?, signed_file_path = ? WHERE id = ?`,
          [req.user.id, Date.now(), req.userRow.signature_path, signedPath, row.id]);
      }
    }
  }
  return {};
}

// ============================================================
//   reject  — a party to the CURRENT stage can reject
// ============================================================
// Accepts plain JSON ({ reason }) or multipart with an optional recorded voice
// note (field "voice") alongside the typed reason — the approver can explain a
// rejection by speaking, typing, or both.
//
// Who counts as a party depends on where the request is:
//   pending, workflow request   → the signer whose turn it is
//   pending, legacy single-team → anyone holding that team's signing authority
//   approved_pending            → the approver who signed (same rule as withdraw)
// target_team_id on a workflow request is only step 1's routing; it used to be
// read as authority over the whole route, so a step-1 signer who was named on
// no step could reject at step 2 — or after everyone had signed — and drop the
// signed document (audit 2026-09, finding reject-accepts-first-step-team-authority).
// Exported, like approveRequestHandler, so an executive assistant can reject ON
// BEHALF of an executive through the very same code (routes/assist.js).
export const voiceUpload = upload.single("voice");
router.post("/:id/reject", authRequired, voiceUpload, (req, res, next) => rejectRequestHandler(req, res, next));
export async function rejectRequestHandler(req, res, next) {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Not found" });
    if (!["pending", "approved_pending"].includes(row.status)) return res.status(400).json({ error: "Cannot reject in current status" });

    if (!(await canReject(req.user, row))) return res.status(403).json({ error: "No authority to reject" });

    const reason = req.body?.reason || "";

    // Optional voice note — store the recording, extension from the mime type.
    let voicePath = null;
    if (req.file?.buffer?.length) {
      const mt = String(req.file.mimetype || "").toLowerCase();
      const ext = mt.includes("mp4") || mt.includes("m4a") || mt.includes("aac") ? "m4a"
        : mt.includes("ogg") ? "ogg" : "webm";
      // Recorded as whatever the filestore returns: the bucket key once the
      // bucket copy is verified, the bare filename when it stayed on disk.
      voicePath = await writeStored("voicenotes", `${row.id}.${ext}`, req.file.buffer, {
        contentType: ext === "m4a" ? "audio/mp4" : ext === "ogg" ? "audio/ogg" : "audio/webm",
      });
    }

    await execute(
      "UPDATE requests SET status = 'rejected', approver_id = ?, rejected_at = ?, reject_reason = ?, reject_voice_path = ?, applied_signature_path = NULL, signed_file_path = NULL WHERE id = ?",
      [req.user.id, Date.now(), reason, voicePath, row.id]
    );
    // Mark current step rejected
    await execute("UPDATE request_steps SET status = 'rejected' WHERE request_id = ? AND status = 'active'", [row.id]);

    const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
    notifyUser({
      user: requestor, requestId: row.id, template: "rejected",
      ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, reason: reason || (voicePath ? "A voice note was attached — listen in SignFlow." : ""), requestId: row.id }
    }).catch(() => {});

    const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
    res.json({ request: await hydrateRequest(updated) });
  } catch (e) { next(e); }
}

// Play back the rejection voice note — participants only (requestor, the
// request's signers, admin), same rule as the document itself. Anyone else gets
// the same 404 as a nonexistent id, so ids can't even be probed.
router.get("/:id/reject-voice", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row?.reject_voice_path) return res.status(404).end();
    if (!(await authoriseAccess(req.user, row))) return res.status(404).end();
    if (row.files_purged_at) return res.status(410).json(removedBody(row));
    const type = row.reject_voice_path.endsWith(".m4a") ? "audio/mp4"
      : row.reject_voice_path.endsWith(".ogg") ? "audio/ogg" : "audio/webm";
    let bytes;
    try { bytes = await readStored("voicenotes", row.reject_voice_path); }
    catch { return res.status(404).end(); }
    sendMedia(req, res, bytes, type);
  } catch (e) { next(e); }
});

// Serve audio from memory with byte-range support. sendFile did this for free
// when the note was a file on disk; a note read from the bucket is a buffer, and
// Safari on iPhone will not play audio at all from a server that ignores Range.
function sendMedia(req, res, bytes, type) {
  const total = bytes.length;
  res.setHeader("Content-Type", type);
  res.setHeader("Accept-Ranges", "bytes");
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
  if (!m || (!m[1] && !m[2])) {
    res.setHeader("Content-Length", total);
    return res.end(bytes);
  }
  let start = m[1] ? parseInt(m[1], 10) : Math.max(0, total - parseInt(m[2], 10));
  let end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
  if (start >= total || start > end) {
    res.setHeader("Content-Range", `bytes */${total}`);
    return res.status(416).end();
  }
  res.status(206);
  res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
  res.setHeader("Content-Length", end - start + 1);
  res.end(bytes.subarray(start, end + 1));
}

// ============================================================
//   withdraw (within window — only when not instant)
// ============================================================
router.post("/:id/withdraw", authRequired, requireRole(...SIGNER_ROLES), async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Not found" });
    if (row.status !== "approved_pending") return res.status(400).json({ error: "Not in withdraw window" });
    if (row.approver_id !== req.user.id) return res.status(403).json({ error: "Not your approval" });
    if (Date.now() - Number(row.approved_at) > APPROVAL_WINDOW_MS) return res.status(400).json({ error: "Withdraw window has expired" });

    await execute(
      "UPDATE requests SET status = 'rejected', rejected_at = ?, reject_reason = ?, applied_signature_path = NULL, signed_file_path = NULL WHERE id = ?",
      [Date.now(), "Withdrawn within 1h window", row.id]
    );

    const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
    notifyUser({
      user: requestor, requestId: row.id, template: "rejected",
      ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: req.user.name, reason: "Withdrawn within 1h window", requestId: row.id }
    }).catch(() => {});

    const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
    res.json({ request: await hydrateRequest(updated) });
  } catch (e) { next(e); }
});

// ============================================================
//   cancel / withdraw — the REQUESTOR pulls their own request while it's still
//   pending (nobody has accepted or rejected it yet). Soft-delete to 'withdrawn'
//   so it drops out of every actionable list but stays in the admin audit view.
// ============================================================
router.post("/:id/cancel", authRequired, requireRole("requestor", "executive_assistant", ...SIGNER_ROLES), async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Not found" });
    if (row.requestor_id !== req.user.id) return res.status(403).json({ error: "Not your request" });
    // A request returned for changes is the requestor's to withdraw too.
    if (!["pending", "changes_requested"].includes(row.status)) return res.status(400).json({ error: "Only a pending request can be withdrawn" });

    await withdrawRequest(row);
    const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
    res.json({ request: await hydrateRequest(updated) });
  } catch (e) { next(e); }
});

// The withdrawal itself, with no HTTP in it: the requestor's cancel above is one
// caller, HRMS withdrawing a document it sent (routes/hrms-connect.js) another.
export async function withdrawRequest(row) {
  // Who it was waiting with — read BEFORE the steps are closed below.
  const waitingWith = await waitingApprovers(row).catch((e) => { console.error("[withdraw] could not list approvers", e.message); return []; });
  await execute("UPDATE requests SET status = 'withdrawn', withdrawn_at = ? WHERE id = ?", [Date.now(), row.id]);
  // Close any open steps/signers so nothing lingers as actionable.
  await execute("UPDATE request_steps SET status = 'rejected' WHERE request_id = ? AND status IN ('pending','active')", [row.id]);
  await execute(
    "UPDATE request_step_signers SET status = 'rejected' WHERE status = 'pending' AND step_id IN (SELECT id FROM request_steps WHERE request_id = ?)",
    [row.id]
  );

  // Nobody is "notified" of a withdrawal, so notifyUser doesn't run here —
  // but every screen showing this request must still drop it live: assigned
  // signers, any claiming approver, the target team's authority holders.
  try {
    const parties = new Set();
    if (row.approver_id) parties.add(row.approver_id);
    for (const s of await query(
      "SELECT sg.user_id FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?",
      [row.id])) parties.add(s.user_id);
    if (row.target_team_id) {
      for (const a of await query("SELECT user_id FROM signing_authority WHERE team_id = ?", [row.target_team_id])) {
        parties.add(a.user_id);
      }
    }
    parties.forEach(pingUser);
    pingAdmins();
  } catch { /* live updates must never block the action */ }

  // Tell them. Without this their "New signature request" email stays in their
  // inbox looking live, and its link now leads nowhere (WAQF, 2026-12-05: a
  // document withdrawn and sent again looked "missing" to its approver).
  if (waitingWith.length) {
    const [requestor, team] = await Promise.all([
      queryOne("SELECT name FROM users WHERE id = ?", [row.requestor_id]),
      row.target_team_id ? queryOne("SELECT name FROM teams WHERE id = ?", [row.target_team_id]) : null,
    ]).catch(() => [null, null]);
    for (const u of waitingWith) {
      notifyUser({
        user: u, requestId: row.id, template: "withdrawn",
        ctx: {
          approverName: u.name, requestorName: requestor?.name || "The requestor", fileName: row.file_name,
          teamName: team?.name || null, requestId: row.id, withdrawnAt: Date.now(), confidential: !!row.confidential,
        },
      }).catch((e) => console.error("[withdraw] notice failed", e.message));
    }
  }
}

// The approvers a request was waiting with: the people who were told about it
// and had not yet acted. A team's signing authority (a request to a team);
// the signers of the step in progress (a route or a direct request) — not
// those of later steps, who were never told about it; and, for one returned
// for changes, whoever asked for the changes. Never the requestor themselves.
export async function waitingApprovers(row) {
  const ids = new Set();
  if (row.status === "pending") {
    if (row.target_team_id) {
      for (const a of await query("SELECT user_id FROM signing_authority WHERE team_id = ?", [row.target_team_id])) ids.add(a.user_id);
    }
    for (const s of await query(
      `SELECT sg.user_id FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id
        WHERE st.request_id = ? AND st.status = 'active' AND sg.status = 'pending'`, [row.id])) ids.add(s.user_id);
  }
  if (row.status === "changes_requested") {
    for (const r of await query("SELECT DISTINCT requested_by FROM request_recommendations WHERE request_id = ?", [row.id])) ids.add(r.requested_by);
  }
  ids.delete(row.requestor_id);
  if (!ids.size) return [];
  return await query(`SELECT * FROM users WHERE id IN (${[...ids].map(() => "?").join(", ")}) AND active = 1`, [...ids]);
}

// ============================================================
//   reminder
// ============================================================
router.post("/:id/reminder", authRequired, requireRole("requestor", "executive_assistant", ...SIGNER_ROLES), async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row) return res.status(404).json({ error: "Not found" });
    if (row.requestor_id !== req.user.id) return res.status(403).json({ error: "Not your request" });
    if (row.status !== "pending") return res.status(400).json({ error: "Only pending requests can be reminded" });

    const last = await queryOne("SELECT sent_at FROM reminders WHERE request_id = ? ORDER BY sent_at DESC LIMIT 1", [row.id]);
    if (last && Date.now() - Number(last.sent_at) < REMINDER_COOLDOWN_MS) {
      const hrs = Math.ceil((REMINDER_COOLDOWN_MS - (Date.now() - Number(last.sent_at))) / 3600000);
      return res.status(429).json({ error: `Next reminder allowed in ${hrs} hour(s)` });
    }

    await execute("INSERT INTO reminders (request_id, sent_at) VALUES (?, ?)", [row.id, Date.now()]);

    // Workflow: notify next signer; legacy: all team approvers
    const next = await getNextPendingSigner(row.id);
    let count = 0;
    if (next) {
      const u = await queryOne("SELECT * FROM users WHERE id = ?", [next.user_id]);
      if (u) {
        notifyUser({ user: u, requestId: row.id, template: "reminder", ctx: { approverName: u.name, requestorName: req.user.name, fileName: row.file_name, confidential: !!row.confidential, requestId: row.id } }).catch(() => {});
        count = 1;
      }
    } else if (row.target_team_id) {
      const approvers = await query(`
        SELECT u.* FROM users u JOIN signing_authority sa ON sa.user_id = u.id
        WHERE u.active = 1 AND sa.team_id = ?
      `, [row.target_team_id]);
      for (const a of approvers) {
        notifyUser({ user: a, requestId: row.id, template: "reminder", ctx: { approverName: a.name, requestorName: req.user.name, fileName: row.file_name, confidential: !!row.confidential, requestId: row.id } }).catch(() => {});
      }
      count = approvers.length;
    }
    res.json({ ok: true, notified: count });
  } catch (e) { next(e); }
});

// ============================================================
//   admin force finalize
// ============================================================
router.post("/:id/force-finalize", authRequired, requireRole("admin"), async (req, res, next) => {
  try {
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [req.params.id]);
    if (!row || row.status !== "approved_pending") return res.status(400).json({ error: "Not in pending-approval state" });
    await execute("UPDATE requests SET status = 'approved', finalized_at = ? WHERE id = ?", [Date.now(), row.id]);
    const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [row.requestor_id]);
    const approver  = await queryOne("SELECT * FROM users WHERE id = ?", [row.approver_id]);
    notifyUser({
      user: requestor, requestId: row.id, template: "approved",
      ctx: { requestorName: requestor?.name, fileName: row.file_name, confidential: !!row.confidential, approverName: approver?.name, requestId: row.id }
    }).catch(() => {});
    notifyRouteOfCompletion(row.id).catch(() => {}); // HQHB: everyone on the route, with the signed copy
    const updated = await queryOne("SELECT * FROM requests WHERE id = ?", [row.id]);
    res.json({ request: await hydrateRequest(updated) });
  } catch (e) { next(e); }
});

export default router;
