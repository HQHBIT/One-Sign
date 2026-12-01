// ============================================================
//   /api/connect/hrms — HRMS sends a document for one person to sign.
//   ------------------------------------------------------------
//   Two kinds of caller:
//     • HRMS itself, server to server, with the shared secret as its Bearer
//       token (/documents…). It may only read documents it raised here.
//     • The signer, signed in to SignFlow as usual (/mine, /return/:id).
//     • The signer arriving from HRMS with a one-time pass (/handoff), which
//       buys a sign-in limited to that one document (hrmsHandoff.js).
//
//   The document becomes an ordinary direct request raised by the "HRMS" system
//   account, with the signer's boxes already placed where HRMS said its
//   signature lines are — so the signer reviews, picks a signature and
//   approves through the very same screens and routes as any other request.
//   Nothing here signs anything.
//
//   Off unless HRMS_CONNECT_SECRET is set: then every route answers 404, as if
//   it did not exist. See hrmsConnect.js for the settings.
// ============================================================
import { Router } from "express";
import multer from "multer";
import { execute, queryOne } from "../db.js";
import { authRequired, signScopedToken } from "../auth.js";
import { createPass, redeemPass, PASS_TTL_MS } from "../hrmsHandoff.js";
import { readStored } from "../filestore.js";
import { UPLOAD_CEILING_BYTES, uploadSizeError } from "../uploadLimits.js";
import { raiseDirectRequest, withdrawRequest, DirectRequestError } from "./requests.js";
import { sendSignature } from "./users.js";
import {
  connectEnabled, bearerMatches, allowedReturnUrl, signUrlFor, hrmsSystemUser, signerByIts,
  parseLines, isPdfBytes, loadDocument, documentView, documentsFor,
} from "../hrmsConnect.js";

const router = Router();
const uid = (p) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: UPLOAD_CEILING_BYTES } });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// The off switch, ahead of everything.
router.use((req, res, next) => (connectEnabled() ? next() : res.status(404).json({ error: "Not found" })));

// HRMS's own calls. Checked BEFORE the upload is read, so an unauthenticated
// caller cannot make the server buffer a file.
function systemOnly(req, res, next) {
  if (!bearerMatches(req.headers.authorization)) return res.status(401).json({ error: "unauthorized" });
  next();
}

// A document HRMS raised here, or 404 — any other request id is not HRMS's to see.
async function hrmsDocument(req, res) {
  const doc = await loadDocument(req.params.id);
  if (!doc) { res.status(404).json({ error: "not_found" }); return null; }
  return doc;
}

const created = (res, code, requestId) =>
  res.status(code).json({ id: requestId, status: "pending", signUrl: signUrlFor(requestId) });

// ---------- 1. send a document ----------
router.post("/documents", systemOnly, upload.single("file"), async (req, res, next) => {
  try {
    const b = req.body || {};
    const file = req.file;
    if (!file?.buffer?.length) return res.status(400).json({ error: "missing_file" });
    const tooBig = uploadSizeError(file);
    if (tooBig) return res.status(413).json({ error: "file_too_large", message: tooBig });
    if (!isPdfBytes(file.buffer)) return res.status(400).json({ error: "not_pdf" });
    // Only a missing ITS is malformed. Members' ITS are 8 digits but users.its_id
    // also holds oneAccess's non-numeric ids, so any other value is simply looked
    // up — and one that matches nobody is the contract's 409 unknown_signer.
    const its = clip(b.signerIts, 120);
    if (!its) return res.status(400).json({ error: "bad_signer_its" });
    const reference = clip(b.reference, 191);
    if (!reference) return res.status(400).json({ error: "bad_reference" });
    const lines = parseLines(b.lines);
    if (!lines) return res.status(400).json({ error: "bad_lines" });
    const returnUrl = clip(b.returnUrl, 1000);
    const hrmsUrl = clip(b.hrmsUrl, 1000) || null;
    if (!allowedReturnUrl(returnUrl) || (hrmsUrl && !allowedReturnUrl(hrmsUrl))) {
      return res.status(400).json({ error: "bad_return_url" });
    }

    // The same reference while its document is still open: that document again.
    const open = await queryOne(
      `SELECT hd.request_id FROM hrms_documents hd JOIN requests r ON r.id = hd.request_id
        WHERE hd.reference = ? AND r.status = 'pending' ORDER BY hd.created_at DESC LIMIT 1`,
      [reference]);
    if (open) return created(res, 200, open.request_id);

    const signer = await signerByIts(its);
    if (!signer) return res.status(409).json({ error: "unknown_signer" });

    const title = clip(b.title, 200) || "HRMS document";
    const system = await hrmsSystemUser();
    const row = await raiseDirectRequest({
      user: system,
      file: { buffer: file.buffer, originalname: /\.pdf$/i.test(title) ? title : `${title}.pdf` },
      ext: "pdf", fileType: "pdf",
      note: [clip(b.committee, 255), clip(b.stage, 120)].filter(Boolean).join(" · "),
      // Signing finalises at once: HRMS moves the committee on as soon as the
      // signature is there, so there is no hour in which it could be taken back.
      instantApproval: 1,
      signers: [{ userId: signer.id, boxes: lines, dateFields: [] }],
      requestType: "general",
    });
    await execute(
      `INSERT INTO hrms_documents (id, request_id, reference, signer_user_id, title, committee, stage, return_url, hrms_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid("hd"), row.id, reference, signer.id, title, clip(b.committee, 255) || null, clip(b.stage, 120) || null,
        returnUrl, hrmsUrl, Date.now()]
    );
    created(res, 201, row.id);
  } catch (e) {
    if (e instanceof DirectRequestError) return res.status(e.status).json({ error: "rejected_document", message: e.message });
    next(e);
  }
});

// ---------- 2. where it stands ----------
router.get("/documents/:id", systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (doc) res.json(await documentView(doc));
  } catch (e) { next(e); }
});

// ---------- 3. the signature the signer actually used ----------
router.get("/documents/:id/signature", systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    if ((await documentView(doc)).status !== "signed" || !doc.signer_signature_path) {
      return res.status(409).json({ error: "not_signed" });
    }
    await sendSignature(res, doc.signer_signature_path);
  } catch (e) { next(e); }
});

// ---------- 4. the signed PDF ----------
router.get("/documents/:id/signed", systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    if ((await documentView(doc)).status !== "signed" || !doc.signed_file_path) {
      return res.status(409).json({ error: "not_signed" });
    }
    res.type("application/pdf");
    res.send(await readStored("signed", doc.signed_file_path));
  } catch (e) { next(e); }
});

// ---------- 5. withdraw one still waiting ----------
router.post("/documents/:id/cancel", systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [doc.request_id]);
    if (row.status !== "pending") {
      return res.status(409).json({ error: "not_pending", ...(await documentView(doc)) });
    }
    await withdrawRequest(row);
    res.json(await documentView(await loadDocument(doc.request_id)));
  } catch (e) { next(e); }
});

// ---------- 5b. a one-time pass, so the signer need not sign in again ----------
router.post("/documents/:id/handoff", systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    if (doc.request_status !== "pending") return res.status(409).json({ error: "not_pending", ...(await documentView(doc)) });
    const code = await createPass(doc.request_id, doc.signer_user_id);
    res.json({ expiresIn: Math.round(PASS_TTL_MS / 1000), signUrl: `${signUrlFor(doc.request_id)}&handoff=${encodeURIComponent(code)}` });
  } catch (e) { next(e); }
});

// ---------- 5c. the pass, spent: a sign-in for that one document ----------
router.post("/handoff", async (req, res, next) => {
  try {
    const spent = await redeemPass(req.body?.code);
    if (!spent) return res.status(401).json({ error: "pass_invalid", message: "This signing link has expired — open it again from HRMS." });
    res.json({ token: signScopedToken(spent.userId, spent.requestId), requestId: spent.requestId });
  } catch (e) { next(e); }
});

// ---------- 6. the signed-in person's HRMS documents ----------
router.get("/mine", authRequired, async (req, res, next) => {
  try { res.json(await documentsFor(req.user.id)); } catch (e) { next(e); }
});

// ---------- 7. where to send the signer back to ----------
router.get("/return/:requestId", authRequired, async (req, res, next) => {
  try {
    const row = await queryOne(
      "SELECT return_url FROM hrms_documents WHERE request_id = ? AND signer_user_id = ?",
      [req.params.requestId, req.user.id]);
    if (!row) return res.status(404).json({ error: "not_found" });
    res.json({ returnUrl: row.return_url });
  } catch (e) { next(e); }
});

export default router;
