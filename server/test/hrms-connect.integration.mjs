// The HRMS connection end to end: HRMS sends a document, the named person signs
// it through the ordinary approve route with a chosen signature, HRMS reads the
// result back.
//
// Needs MySQL (server/.env or DB_* in the environment). Unlike most suites here
// it starts its OWN servers — one with the connection off, one with it on.
// The connection is a row in `connected_systems` (Admin → Integrations); a
// server started with HRMS_CONNECT_SECRET and no row yet brings the settings in
// as that row, which is how the "on" server here gets this run's own key. So
// any row this database already has is put aside first and put back at the end.
// The secret is made up afresh on every run; nothing is written to any .env.
//
// Usage (from the repo root): node server/test/hrms-connect.integration.mjs
import { config } from "dotenv";
config({ path: "server/.env" });
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";
import { PDFDocument } from "pdf-lib";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const ORG = process.env.ORG_SLUG || "hqhb";
const TS = Date.now();
const SECRET = crypto.randomBytes(24).toString("hex");
const HRMS = "http://localhost:3253";
const PUBLIC = "https://signflow.example.test";

let fail = 0, pass = 0;
const check = (n, c, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && extra ? "  — " + extra : ""}`); c ? pass++ : fail++; };
const j = async r => ({ status: r.status, type: r.headers.get("content-type") || "", body: await r.json().catch(() => ({})) });
const tokenFor = id => jwt.sign({ sub: id }, JWT_SECRET, { expiresIn: "1h" });

// ---------- a server of our own ----------
async function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: SERVER_DIR,
    // No real email and no S3 from a test run, whatever the .env says.
    env: { ...process.env, PORT: String(port), CLIENT_ORIGIN: "http://localhost:5173", SENDGRID_API_KEY: "", STORAGE_BUCKET: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", d => { log += d; });
  child.stderr.on("data", d => { log += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return { base, child }; } catch { /* not up yet */ }
    if (child.exitCode != null) break;
    await new Promise(r => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`server on ${port} did not start:\n${log.slice(-2000)}`);
}

// ---------- a tiny solid-colour PNG, so two signatures differ byte for byte ----------
function png(r, g, b) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const w = 40, h = 12;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const pdfDoc = await PDFDocument.create(); pdfDoc.addPage([595, 842]); pdfDoc.addPage([595, 842]);
const PDF = await pdfDoc.save();

function documentForm(over = {}) {
  const f = {
    signerIts: SIGNER_ITS, reference: `committee:test:${TS}:a`, title: "Approval file — Test committee",
    committee: "Test committee", stage: "rdm_review",
    lines: JSON.stringify([{ page: 2, x: 10, y: 80, w: 25, h: 6 }, { page: 2, x: 60, y: 80, w: 25, h: 6 }]),
    returnUrl: `${HRMS}/approval/committees/1`, hrmsUrl: `${HRMS}/approval/committees/1`, ...over,
  };
  const fd = new FormData();
  if (f.file !== null) fd.append("file", new Blob([f.file || PDF], { type: "application/pdf" }), "approval.pdf");
  for (const [k, v] of Object.entries(f)) if (k !== "file" && v != null) fd.append(k, v);
  return fd;
}

// ---------- people ----------
const conn = await mysql.createConnection({ host: process.env.DB_HOST || "localhost", port: +(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "signflow" }).catch(() => null);

const SIGNER_ID = "u_hrmssig_" + TS.toString(36), OTHER_ID = "u_hrmsoth_" + TS.toString(36);
const SIGNER_ITS = String(30000000 + (TS % 9999999)).slice(0, 8);
// Same-looking people who must NOT be chosen: one switched off, one in the other organisation.
const INACTIVE_ID = "u_hrmsina_" + TS.toString(36), FOREIGN_ID = "u_hrmsfor_" + TS.toString(36);
const INACTIVE_ITS = String(Number(SIGNER_ITS) + 1).slice(0, 8), FOREIGN_ITS = String(Number(SIGNER_ITS) + 2).slice(0, 8);
const OTHER_ORG = ORG === "hqhb" ? "waqf" : "hqhb";
const created = [];
let offSrv, onSrv;

// Put this database's own connected systems aside (see the note at the top) —
// all of them: another system's addresses would change who may frame SignFlow.
let savedSystems = [];
if (conn) {
  try {
    const [rows] = await conn.query("SELECT * FROM connected_systems WHERE org_id = ?", [ORG]);
    savedSystems = rows;
    await conn.execute("DELETE FROM connected_systems WHERE org_id = ?", [ORG]);
  } catch { /* the table does not exist until a server has started once */ }
}

try {
  // The off server first: it also runs the schema, so the tables exist below.
  offSrv = await startServer(5400 + (TS % 300), { HRMS_CONNECT_SECRET: "" });
  const db = conn || await mysql.createConnection({ host: process.env.DB_HOST || "localhost", port: +(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "signflow" });
  globalThis.__db = db;

  for (const [id, its, name, org, active] of [
    [SIGNER_ID, SIGNER_ITS, "HRMS Test Signer", ORG, 1], [OTHER_ID, null, "HRMS Test Other", ORG, 1],
    [INACTIVE_ID, INACTIVE_ITS, "HRMS Test Inactive", ORG, 0], [FOREIGN_ID, FOREIGN_ITS, "HRMS Test Foreign", OTHER_ORG, 1]]) {
    await db.execute(
      "INSERT INTO users (id, email, password_hash, name, role, its_id, created_at, org_id, email_notifications, active) VALUES (?, ?, 'x', ?, 'approver', ?, ?, ?, 0, ?)",
      [id, `${id}@hqhb.in`, name, its, TS, org, active]);
  }

  // 1) Off: no secret, every route is absent.
  {
    const off = offSrv.base + "/api/connect/hrms";
    const a = await fetch(`${off}/documents`, { method: "POST", headers: { Authorization: `Bearer ${SECRET}` }, body: documentForm() });
    const b = await fetch(`${off}/mine`, { headers: { Authorization: `Bearer ${tokenFor(SIGNER_ID)}` } });
    check("off: POST /documents is 404 without HRMS_CONNECT_SECRET", a.status === 404);
    check("off: GET /mine is 404 without HRMS_CONNECT_SECRET", b.status === 404);
    const head = await fetch(`${offSrv.base}/api/health`);
    check("off: SignFlow refuses to be framed (X-Frame-Options DENY, no frame-ancestors)",
      head.headers.get("x-frame-options") === "DENY" && !head.headers.get("content-security-policy"));
  }
  offSrv.child.kill(); offSrv = null;

  onSrv = await startServer(5700 + (TS % 200), {
    HRMS_CONNECT_SECRET: SECRET,
    HRMS_RETURN_ORIGINS: `https://uat-hrms.example.test, ${HRMS}`,
    SIGNFLOW_PUBLIC_URL: PUBLIC + "/",
  });
  const API = onSrv.base + "/api/connect/hrms";
  const sys = { Authorization: `Bearer ${SECRET}` };
  const asSigner = { Authorization: `Bearer ${tokenFor(SIGNER_ID)}` };
  const asOther = { Authorization: `Bearer ${tokenFor(OTHER_ID)}` };

  // The signer keeps two signatures; they will sign with the second.
  const sigIds = [];
  for (const [label, colour] of [["Official", [0, 0, 160]], ["Initials", [160, 0, 0]]]) {
    const fd = new FormData();
    fd.append("label", label);
    fd.append("signature", new Blob([png(...colour)], { type: "image/png" }), `${label}.png`);
    const r = await j(await fetch(`${onSrv.base}/api/users/me/signatures`, { method: "POST", headers: asSigner, body: fd }));
    sigIds.push(r.body?.signature?.id);
  }
  check("setup: signer has two signatures", sigIds.every(Boolean), JSON.stringify(sigIds));

  // 2) Auth.
  {
    const wrong = await fetch(`${API}/documents`, { method: "POST", headers: { Authorization: "Bearer not-the-secret" }, body: documentForm() });
    const none = await fetch(`${API}/documents/req_x`);
    const userJwt = await fetch(`${API}/documents/req_x`, { headers: asSigner });
    check("wrong bearer -> 401", wrong.status === 401);
    check("no bearer -> 401", none.status === 401);
    check("a user's session token is not the system secret -> 401", userJwt.status === 401);
  }

  // 3) Refusals.
  {
    const badRet = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ returnUrl: "https://evil.example.com/x" }) }));
    check("returnUrl outside HRMS_RETURN_ORIGINS -> 400 bad_return_url", badRet.status === 400 && badRet.body.error === "bad_return_url");
    const badHrms = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ hrmsUrl: "javascript:alert(1)" }) }));
    check("hrmsUrl not an allowed origin -> 400 bad_return_url", badHrms.status === 400 && badHrms.body.error === "bad_return_url");
    const unknown = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ signerIts: "00000001", reference: `ref-unknown-${TS}` }) }));
    check("no active user with that ITS -> 409 unknown_signer", unknown.status === 409 && unknown.body.error === "unknown_signer");
    const inactive = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ signerIts: INACTIVE_ITS, reference: `ref-inactive-${TS}` }) }));
    check("ITS of a deactivated account -> 409 unknown_signer", inactive.status === 409 && inactive.body.error === "unknown_signer");
    const foreign = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ signerIts: FOREIGN_ITS, reference: `ref-foreign-${TS}` }) }));
    check("ITS of an account in the other organisation -> 409 unknown_signer", foreign.status === 409 && foreign.body.error === "unknown_signer");
    const oddIts = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ signerIts: "not-a-member", reference: `ref-odd-${TS}` }) }));
    check("an ITS matching nobody, whatever its shape -> 409 unknown_signer", oddIts.status === 409 && oddIts.body.error === "unknown_signer");
    const noIts = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ signerIts: "", reference: `ref-noits-${TS}` }) }));
    check("no ITS at all -> 400 bad_signer_its", noIts.status === 400 && noIts.body.error === "bad_signer_its");
    const noLines = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ lines: "[]" }) }));
    check("no signature lines -> 400 bad_lines", noLines.status === 400 && noLines.body.error === "bad_lines");
    const notPdf = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ file: Buffer.from("hello, not a pdf") }) }));
    check("not a PDF -> 400 not_pdf", notPdf.status === 400 && notPdf.body.error === "not_pdf");
  }

  // 4) Create, and the same reference again.
  const first = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm() }));
  const id1 = first.body.id;
  if (id1) created.push(id1);
  check("create -> 201 pending", first.status === 201 && first.body.status === "pending" && !!id1, JSON.stringify(first));
  check("signUrl = SIGNFLOW_PUBLIC_URL/?request=<id>&from=hrms", first.body.signUrl === `${PUBLIC}/?request=${id1}&from=hrms`, first.body.signUrl);
  const again = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm() }));
  check("same reference while pending -> 200, same document", again.status === 200 && again.body.id === id1 && again.body.signUrl === first.body.signUrl);

  {
    const [[rq]] = await db.execute("SELECT r.instant_approval, u.name, u.active, u.auth_provider FROM requests r JOIN users u ON u.id = r.requestor_id WHERE r.id = ?", [id1]);
    check("raised by the HRMS system account (inactive, no sign-in)", rq?.name === "HRMS" && Number(rq.active) === 0 && rq.auth_provider === "system");
    const login = await fetch(`${onSrv.base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `hrms-connect-${ORG}@system.invalid`, password: "!no-sign-in" }) });
    check("the HRMS account cannot sign in, even with its stored hash as the password", login.status >= 400 && login.status < 500, String(login.status));
    const [[sg]] = await db.execute("SELECT sg.boxes_json FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ? AND sg.user_id = ?", [id1, SIGNER_ID]);
    const boxes = JSON.parse(sg?.boxes_json || "[]");
    check("signer's boxes are pre-placed where HRMS said", boxes.length === 2 && boxes[0].page === 2 && boxes[1].x === 60);
  }

  const st1 = await j(await fetch(`${API}/documents/${id1}`, { headers: sys }));
  check("GET status -> pending, signer named", st1.status === 200 && st1.body.status === "pending" && st1.body.signerName === "HRMS Test Signer"
    && st1.body.reference === `committee:test:${TS}:a` && st1.body.signedAt === null);
  const early = await j(await fetch(`${API}/documents/${id1}/signature`, { headers: sys }));
  check("signature before signing -> 409 not_signed", early.status === 409 && early.body.error === "not_signed");
  check("unknown / non-HRMS id -> 404", (await fetch(`${API}/documents/req_not_hrms`, { headers: sys })).status === 404);

  // 5) mine + return are the signer's alone.
  {
    const mine = await j(await fetch(`${API}/mine`, { headers: asSigner }));
    const item = (mine.body || []).find?.(d => d.id === id1);
    check("mine lists it for the signer", mine.status === 200 && !!item && item.title === "Approval file — Test committee"
      && item.committee === "Test committee" && item.stage === "rdm_review" && item.status === "pending" && item.hrmsUrl === `${HRMS}/approval/committees/1`);
    const theirs = await j(await fetch(`${API}/mine`, { headers: asOther }));
    check("mine does not list it for someone else", theirs.status === 200 && !(theirs.body || []).some(d => d.id === id1));
    const ret = await j(await fetch(`${API}/return/${id1}`, { headers: asSigner }));
    check("return -> returnUrl for the signer", ret.status === 200 && ret.body.returnUrl === `${HRMS}/approval/committees/1`);
    check("return -> 404 for someone else", (await fetch(`${API}/return/${id1}`, { headers: asOther })).status === 404);
    check("mine needs a session", (await fetch(`${API}/mine`)).status === 401);
  }

  // 5b) The hand-off: HRMS asks for a one-time pass; the signer arrives signed in
  //     for that one document and nothing else.
  let asHandoff = null;
  {
    const head = await fetch(`${onSrv.base}/api/health`);
    const csp = head.headers.get("content-security-policy") || "";
    check("on: only HRMS may frame SignFlow", csp.includes("frame-ancestors 'self'") && csp.includes(HRMS) && csp.includes("https://uat-hrms.example.test")
      && !head.headers.get("x-frame-options"), csp);
    check("pass needs the system secret", (await fetch(`${API}/documents/${id1}/handoff`, { method: "POST", headers: asSigner })).status === 401);
    const pass = await j(await fetch(`${API}/documents/${id1}/handoff`, { method: "POST", headers: sys }));
    const code = new URL(pass.body.signUrl || "http://x/").searchParams.get("handoff");
    check("pass -> signUrl carries a one-time handoff code", pass.status === 200 && !!code && pass.body.signUrl.startsWith(`${PUBLIC}/?request=${id1}&from=hrms&handoff=`) && pass.body.expiresIn === 120, JSON.stringify(pass.body));
    const redeem = (c) => fetch(`${API}/handoff`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: c }) });
    const spent = await j(await redeem(code));
    check("pass redeemed -> a sign-in for that document", spent.status === 200 && !!spent.body.token && spent.body.requestId === id1);
    check("a pass works once", (await redeem(code)).status === 401);
    check("a made-up pass -> 401", (await redeem("nope")).status === 401);
    const claims = jwt.decode(spent.body.token) || {};
    check("the sign-in is limited to that request, 30 minutes", claims.scope === "hrms_request" && claims.rid === id1 && claims.exp - claims.iat === 1800);
    asHandoff = { Authorization: `Bearer ${spent.body.token}` };
    const list = await j(await fetch(`${onSrv.base}/api/requests`, { headers: asHandoff }));
    check("limited: the request list holds that one document only", list.status === 200 && (list.body.requests || []).length === 1 && list.body.requests[0].id === id1, JSON.stringify((list.body.requests || []).map(r => r.id)));
    check("limited: who am I works", (await fetch(`${onSrv.base}/api/auth/me`, { headers: asHandoff })).status === 200);
    check("limited: own signatures can be listed", (await fetch(`${onSrv.base}/api/users/me/signatures`, { headers: asHandoff })).status === 200);
    check("limited: the rest of SignFlow is refused", (await fetch(`${onSrv.base}/api/users`, { headers: asHandoff })).status === 403);
    check("limited: no new signatures", (await fetch(`${onSrv.base}/api/users/me/signatures`, { method: "POST", headers: asHandoff })).status === 403);
    const shell = await j(await fetch(`${onSrv.base}/api/notifications`, { headers: asHandoff }));
    check("limited: shell reads answered empty, in their usual shape", shell.status === 200 && shell.body.unread === 0 && Array.isArray(shell.body.notifications) && shell.body.notifications.length === 0, JSON.stringify(shell.body));
    check("limited: the HRMS return address for that document", (await fetch(`${API}/return/${id1}`, { headers: asHandoff })).status === 200);
  }

  // 6) Sign through the ordinary approve route, choosing the SECOND signature —
  //    with the hand-off sign-in, as from HRMS's signing panel.
  {
    const notYours = await fetch(`${onSrv.base}/api/requests/${id1}/approve`, { method: "POST", headers: { ...asOther, "Content-Type": "application/json" }, body: JSON.stringify({}) });
    check("someone else cannot sign it", notYours.status === 403 || notYours.status === 400);
    const ok = await j(await fetch(`${onSrv.base}/api/requests/${id1}/approve`, {
      method: "POST", headers: { ...asHandoff, "Content-Type": "application/json" }, body: JSON.stringify({ signatureId: sigIds[1] }) }));
    check("signer approves with a chosen signature (hand-off sign-in)", ok.status === 200 && ok.body.request?.status === "approved", JSON.stringify(ok.body).slice(0, 300));

    const st = await j(await fetch(`${API}/documents/${id1}`, { headers: sys }));
    check("status -> signed with signedAt", st.body.status === "signed" && Number.isFinite(st.body.signedAt) && st.body.rejectReason === null);
    check("signNo present where Sign Numbers are on", ORG === "hqhb" ? /^SF-\d{4}-\d{6}/.test(st.body.signNo || "") : st.body.signNo === null, String(st.body.signNo));

    const sigRes = await fetch(`${API}/documents/${id1}/signature`, { headers: sys });
    const sigBytes = Buffer.from(await sigRes.arrayBuffer());
    check("signature endpoint -> the image actually used (the second one)",
      sigRes.status === 200 && /image\/png/.test(sigRes.headers.get("content-type") || "") && sigBytes.equals(png(160, 0, 0)));

    const pdfRes = await fetch(`${API}/documents/${id1}/signed`, { headers: sys });
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    check("signed PDF served", pdfRes.status === 200 && /application\/pdf/.test(pdfRes.headers.get("content-type") || "")
      && pdfBytes.subarray(0, 5).toString() === "%PDF-" && !pdfBytes.equals(Buffer.from(PDF)));

    const mine = await j(await fetch(`${API}/mine`, { headers: asSigner }));
    check("mine shows it signed", (mine.body || []).some(d => d.id === id1 && d.status === "signed" && d.signedAt));
    const cancelSigned = await j(await fetch(`${API}/documents/${id1}/cancel`, { method: "POST", headers: sys }));
    check("cancel a signed one -> 409 not_pending", cancelSigned.status === 409 && cancelSigned.body.status === "signed");
  }

  // 7) The same reference once signed makes a new document; that one is rejected.
  {
    const next = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm() }));
    if (next.body.id) created.push(next.body.id);
    check("same reference after signing -> a new document (201)", next.status === 201 && next.body.id && next.body.id !== id1);
    const rej = await j(await fetch(`${onSrv.base}/api/requests/${next.body.id}/reject`, {
      method: "POST", headers: { ...asSigner, "Content-Type": "application/json" }, body: JSON.stringify({ reason: "Wrong member list" }) }));
    check("signer rejects", rej.status === 200);
    const st = await j(await fetch(`${API}/documents/${next.body.id}`, { headers: sys }));
    check("status -> rejected with the reason", st.body.status === "rejected" && st.body.rejectReason === "Wrong member list" && st.body.signedAt === null);
    const sig = await j(await fetch(`${API}/documents/${next.body.id}/signature`, { headers: sys }));
    check("signature of a rejected one -> 409 not_signed", sig.status === 409);
  }

  // 8) Cancel.
  {
    const c = await j(await fetch(`${API}/documents`, { method: "POST", headers: sys, body: documentForm({ reference: `committee:test:${TS}:cancel` }) }));
    if (c.body.id) created.push(c.body.id);
    const done = await j(await fetch(`${API}/documents/${c.body.id}/cancel`, { method: "POST", headers: sys }));
    check("cancel a pending one -> cancelled", done.status === 200 && done.body.status === "cancelled");
    const st = await j(await fetch(`${API}/documents/${c.body.id}`, { headers: sys }));
    check("status reads cancelled", st.body.status === "cancelled");
    const approve = await fetch(`${onSrv.base}/api/requests/${c.body.id}/approve`, {
      method: "POST", headers: { ...asSigner, "Content-Type": "application/json" }, body: JSON.stringify({}) });
    check("a cancelled document can no longer be signed", approve.status === 400);
  }
} catch (e) {
  console.error(e);
  fail++;
} finally {
  offSrv?.child.kill();
  onSrv?.child.kill();
  const db = globalThis.__db || conn;
  if (db) {
    for (const id of created) {
      await db.execute("DELETE FROM hrms_documents WHERE request_id = ?", [id]).catch(() => {});
      await db.execute("DELETE FROM sign_register WHERE request_id = ?", [id]).catch(() => {});
      await db.execute("DELETE FROM notifications WHERE request_id = ?", [id]).catch(() => {});
      await db.execute("DELETE sg FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?", [id]).catch(() => {});
      await db.execute("DELETE FROM request_steps WHERE request_id = ?", [id]).catch(() => {});
      await db.execute("DELETE FROM requests WHERE id = ?", [id]).catch(() => {});
    }
    await db.execute("DELETE FROM user_signatures WHERE user_id IN (?, ?)", [SIGNER_ID, OTHER_ID]).catch(() => {});
    await db.execute("DELETE FROM notifications WHERE user_id IN (?, ?)", [SIGNER_ID, OTHER_ID]).catch(() => {});
    await db.execute("DELETE FROM users WHERE id IN (?, ?, ?, ?)", [SIGNER_ID, OTHER_ID, INACTIVE_ID, FOREIGN_ID]).catch(() => {});
    // The run's own connection and what it logged go; the one put aside comes back.
    await db.execute("DELETE FROM connected_systems WHERE org_id = ? AND slug = 'hrms'", [ORG]).catch(() => {});
    for (const t of ["connect_calls", "connect_audit"]) {
      await db.execute(`DELETE FROM ${t} WHERE org_id = ? AND system_slug = 'hrms' AND at >= ?`, [ORG, TS]).catch(() => {});
    }
    await db.execute("DELETE FROM connect_wrong_keys WHERE org_id = ? AND system_slug = 'hrms' AND last_at >= ?", [ORG, TS]).catch(() => {});
    for (const s of savedSystems) await db.query("INSERT INTO connected_systems SET ?", [s]).catch((e) => console.error(`could not restore the ${s.slug} connection:`, e.message));
    await db.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
