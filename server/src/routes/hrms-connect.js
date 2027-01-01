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
//   Mounted at /api/connect/:system. The system (hrms) is looked up in the
//   connected-systems registry first: one that is not set up, or is switched
//   off in Admin → Integrations, answers 404 on every route, as if it did not
//   exist. Its key and its return addresses come from that same row.
//
//   Every server-to-server call is written to the activity log (connectLog.js)
//   — what was called and how it ended, never the key, the file or the pass.
//   A call with a wrong key is counted instead of listed.
// ============================================================
import { Router } from "express";
import multer from "multer";
import { execute, queryOne } from "../db.js";
import { authRequired, signScopedToken } from "../auth.js";
import { createPass, redeemPass, peekPass, PASS_TTL_MS } from "../hrmsHandoff.js";
import { readStored } from "../filestore.js";
import { openOurLock } from "../sealPdf.js";
import { recordIssued } from "../signRegister.js";
import { UPLOAD_CEILING_BYTES, uploadSizeError } from "../uploadLimits.js";
import { raiseDirectRequest, withdrawRequest, DirectRequestError } from "./requests.js";
import { sendSignature } from "./users.js";
import {
  allowedReturnUrl, signUrlFor, systemUserFor, signerByIts,
  parseLines, isPdfBytes, loadDocument, documentView, documentsFor, returnFor, systemOfRequest,
} from "../hrmsConnect.js";
import { systemBySlug, keyMatches } from "../connectedSystems.js";
import { recordCall, countWrongKey } from "../connectLog.js";

// mergeParams: the :system in the mount path is this router's to read.
const router = Router({ mergeParams: true });
const uid = (p) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: UPLOAD_CEILING_BYTES } });
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

// The off switch, ahead of everything: no such system, or switched off.
router.use((req, res, next) => {
  const system = systemBySlug(req.params.system);
  if (!system || !Number(system.enabled)) return res.status(404).json({ error: "Not found" });
  req.system = system;
  next();
});

// One line in the activity log per call, written when the answer has gone.
// Placed BEFORE the key check so the clock covers the whole call; a call that
// fails the key check is not listed (systemOnly counts it instead). The one
// call that carries no key — a one-time pass being spent, from a browser — is
// listed only when the pass was good, for the same reason: anybody can post
// rubbish to it, and rubbish must not be able to fill the log.
function logged(callName, { needsKey = true } = {}) {
  return (req, res, next) => {
    const started = Date.now();
    let reason = null, madeId = null;
    const send = res.json.bind(res);
    res.json = (body) => {
      if (body && typeof body === "object") {
        if (typeof body.error === "string") reason = body.error;
        if (typeof body.id === "string") madeId = body.id;
        else if (typeof body.requestId === "string") madeId = body.requestId;
      }
      return send(body);
    };
    res.on("finish", () => {
      if (needsKey ? !req.keyAccepted : res.statusCode >= 400) return;
      recordCall({
        slug: req.system.slug, callName, status: res.statusCode, reason,
        reference: req.body?.reference, signerIts: req.body?.signerIts,
        requestId: req.params.id || madeId, tookMs: Date.now() - started, ip: req.ip,
        bytesIn: req.file?.size ?? null,
      });
    });
    next();
  };
}

// The system's own calls. Checked BEFORE the upload is read, so an
// unauthenticated caller cannot make the server buffer a file.
function systemOnly(req, res, next) {
  if (!keyMatches(req.system, req.headers.authorization)) {
    countWrongKey(req.system.slug, req.ip);
    return res.status(401).json({ error: "unauthorized" });
  }
  req.keyAccepted = true;
  next();
}

// A document this system raised here, or 404 — any other request id is not its to see.
async function hrmsDocument(req, res) {
  const doc = await loadDocument(req.params.id, req.system.slug);
  if (!doc) { res.status(404).json({ error: "not_found" }); return null; }
  return doc;
}

const created = (req, res, code, requestId) =>
  res.status(code).json({ id: requestId, status: "pending", signUrl: signUrlFor(requestId, req.system.slug) });

// ---------- 1. send a document ----------
router.post("/documents", logged("POST /documents"), systemOnly, upload.single("file"), async (req, res, next) => {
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
    // The system's own page for this document. HRMS calls the field hrmsUrl;
    // systemUrl is the same thing under a name that fits any system.
    const hrmsUrl = clip(b.hrmsUrl, 1000) || clip(b.systemUrl, 1000) || null;
    if (!allowedReturnUrl(returnUrl, req.system) || (hrmsUrl && !allowedReturnUrl(hrmsUrl, req.system))) {
      return res.status(400).json({ error: "bad_return_url" });
    }

    // The same reference while its document is still open: that document again.
    const open = await queryOne(
      `SELECT hd.request_id FROM hrms_documents hd JOIN requests r ON r.id = hd.request_id
        WHERE hd.reference = ? AND hd.system_slug = ? AND r.status = 'pending' ORDER BY hd.created_at DESC LIMIT 1`,
      [reference, req.system.slug]);
    if (open) return created(req, res, 200, open.request_id);

    const signer = await signerByIts(its);
    if (!signer) return res.status(409).json({ error: "unknown_signer" });

    const title = clip(b.title, 200) || `${req.system.name} document`;
    const system = await systemUserFor(req.system);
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
      `INSERT INTO hrms_documents (id, request_id, reference, signer_user_id, title, committee, stage, return_url, hrms_url, created_at, system_slug)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid("hd"), row.id, reference, signer.id, title, clip(b.committee, 255) || null, clip(b.stage, 120) || null,
        returnUrl, hrmsUrl, Date.now(), req.system.slug]
    );
    created(req, res, 201, row.id);
  } catch (e) {
    if (e instanceof DirectRequestError) return res.status(e.status).json({ error: "rejected_document", message: e.message });
    next(e);
  }
});

// ---------- 2. where it stands ----------
router.get("/documents/:id", logged("GET /documents/:id"), systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (doc) res.json(await documentView(doc));
  } catch (e) { next(e); }
});

// ---------- 3. the signature the signer actually used ----------
router.get("/documents/:id/signature", logged("GET /documents/:id/signature"), systemOnly, async (req, res, next) => {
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
router.get("/documents/:id/signed", logged("GET /documents/:id/signed"), systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    if ((await documentView(doc)).status !== "signed" || !doc.signed_file_path) {
      return res.status(409).json({ error: "not_signed" });
    }
    res.type("application/pdf");
    // Another system may have to read or join this file, which a locked PDF can
    // refuse. The signature is merged into its page either way.
    const bytes = await openOurLock(await readStored("signed", doc.signed_file_path));
    await recordIssued(bytes, { requestId: doc.request_id });
    res.send(bytes);
  } catch (e) { next(e); }
});

// ---------- 5. withdraw one still waiting ----------
router.post("/documents/:id/cancel", logged("POST /documents/:id/cancel"), systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    const row = await queryOne("SELECT * FROM requests WHERE id = ?", [doc.request_id]);
    if (row.status !== "pending") {
      return res.status(409).json({ error: "not_pending", ...(await documentView(doc)) });
    }
    await withdrawRequest(row);
    res.json(await documentView(await loadDocument(doc.request_id, req.system.slug)));
  } catch (e) { next(e); }
});

// ---------- 5b. a one-time pass, so the signer need not sign in again ----------
router.post("/documents/:id/handoff", logged("POST /documents/:id/handoff"), systemOnly, async (req, res, next) => {
  try {
    const doc = await hrmsDocument(req, res);
    if (!doc) return;
    if (doc.request_status !== "pending") return res.status(409).json({ error: "not_pending", ...(await documentView(doc)) });
    const code = await createPass(doc.request_id, doc.signer_user_id);
    res.json({ expiresIn: Math.round(PASS_TTL_MS / 1000), signUrl: `${signUrlFor(doc.request_id, req.system.slug)}&handoff=${encodeURIComponent(code)}` });
  } catch (e) { next(e); }
});

// ---------- 5c. the pass, spent: a sign-in for that one document ----------
router.post("/handoff", logged("POST /handoff", { needsKey: false }), async (req, res, next) => {
  try {
    // A pass for another system's document is not this address's to spend —
    // checked BEFORE spending, so the signer's link is not used up for nothing.
    const forDoc = await peekPass(req.body?.code);
    const ours = forDoc && (await systemOfRequest(forDoc))?.slug === req.system.slug;
    const spent = ours ? await redeemPass(req.body?.code) : null;
    if (!spent) return res.status(401).json({ error: "pass_invalid", message: `This signing link has expired — open it again from ${req.system.name}.` });
    res.json({ token: signScopedToken(spent.userId, spent.requestId), requestId: spent.requestId });
  } catch (e) { next(e); }
});

// 5c, 6 and 7 are the signer's own screens asking. The app now uses the same
// three under /api/connected (routes/connected-signer.js), which need no
// system in the address; these stay for a browser still running an older build.

// ---------- 6. the signed-in person's documents from this system ----------
router.get("/mine", authRequired, async (req, res, next) => {
  try { res.json(await documentsFor(req.user.id, req.system.slug)); } catch (e) { next(e); }
});

// ---------- 7. where to send the signer back to ----------
router.get("/return/:requestId", authRequired, async (req, res, next) => {
  try {
    const back = await returnFor(req.params.requestId, req.user.id, req.system.slug);
    if (!back) return res.status(404).json({ error: "not_found" });
    res.json({ returnUrl: back.returnUrl });
  } catch (e) { next(e); }
});

export default router;
