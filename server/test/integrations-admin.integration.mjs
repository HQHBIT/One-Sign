// Admin → Integrations, end to end: who may open it, setting HRMS up, the key
// (show / new / stop the old one), on and off, return addresses, and that every
// call lands in the activity log without the key ever being stored anywhere.
//
// Needs MySQL (server/.env or DB_* in the environment). Starts its OWN servers:
// one as HQHB with a test account named as the Super Admin, one as another
// organisation. Any hrms connection this database already has — the row, and
// whatever it has logged and been sent — is put aside first and put back at
// the end, so the counts checked here are this run's own.
//
// Usage (from the repo root): node server/test/integrations-admin.integration.mjs
import { config } from "dotenv";
config({ path: "server/.env" });
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";
import { PDFDocument } from "pdf-lib";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const ORG = "hqhb";
const TS = Date.now();
const tag = TS.toString(36);
const PASSWORD = "Sup3r-" + tag;
const SUPER_EMAIL = `integrations-super-${tag}@hqhb.in`;
const SUPER_ID = "u_intsup_" + tag, ADMIN_ID = "u_intadm_" + tag, SIGNER_ID = "u_intsig_" + tag;
const SIGNER_ITS = String(40000000 + (TS % 9999999)).slice(0, 8);
const HRMS_A = "https://hrms-a.example.test", HRMS_B = "https://hrms-b.example.test";
const FACTS_A = "https://facts-a.example.test";
const FACTS = `facts-${tag}`;
let fkey, fdoc;

let fail = 0, pass = 0;
const check = (n, c, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && extra ? "  — " + extra : ""}`); c ? pass++ : fail++; };
const tokenFor = (id) => jwt.sign({ sub: id }, JWT_SECRET, { expiresIn: "1h" });

async function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(port), CLIENT_ORIGIN: "http://localhost:5173", SENDGRID_API_KEY: "", STORAGE_BUCKET: "",
      HRMS_CONNECT_SECRET: "", HRMS_RETURN_ORIGINS: "", SIGNFLOW_PUBLIC_URL: "https://signflow.example.test", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return { base, child, log: () => log }; } catch { /* not up yet */ }
    if (child.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`server on ${port} did not start:\n${log.slice(-2000)}`);
}

const pdfDoc = await PDFDocument.create(); pdfDoc.addPage([595, 842]);
const PDF = await pdfDoc.save();
function documentForm(over = {}) {
  const f = { signerIts: SIGNER_ITS, reference: `int:${tag}:a`, title: "Integrations test", lines: JSON.stringify([{ page: 1, x: 10, y: 80, w: 25, h: 6 }]),
    returnUrl: `${HRMS_A}/approvals/1`, ...over };
  const fd = new FormData();
  fd.append("file", new Blob([PDF], { type: "application/pdf" }), "a.pdf");
  for (const [k, v] of Object.entries(f)) if (v != null) fd.append(k, v);
  return fd;
}

const db = await mysql.createConnection({ host: process.env.DB_HOST || "localhost", port: +(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "signflow" });

// Every system already here is put aside — the list and framing checks expect only this run's.
let savedSystems = [];
try {
  const [rows] = await db.query("SELECT * FROM connected_systems WHERE org_id = ?", [ORG]);
  savedSystems = rows;
  await db.execute("DELETE FROM connected_systems WHERE org_id = ?", [ORG]);
} catch { /* the table does not exist until a server has started once */ }
// What that connection logged and was sent, under another name for the run.
const ASIDE = `aside-${tag}`;
const LOGS = ["connect_calls", "connect_audit", "connect_wrong_keys", "hrms_documents"];
for (const t of LOGS) await db.execute(`UPDATE ${t} SET system_slug = ? WHERE system_slug = 'hrms'`, [ASIDE]).catch(() => {});

const made = [];
let srv, other;
try {
  srv = await startServer(6100 + (TS % 300), { ORG_SLUG: "hqhb", INTEGRATIONS_ADMIN_EMAIL: SUPER_EMAIL });
  const hash = bcrypt.hashSync(PASSWORD, 4);
  for (const [id, email, name, role, its] of [
    [SUPER_ID, SUPER_EMAIL, "Integrations Super", "admin", null],
    [ADMIN_ID, `integrations-admin-${tag}@hqhb.in`, "Integrations Other Admin", "admin", null],
    [SIGNER_ID, `integrations-signer-${tag}@hqhb.in`, "Integrations Signer", "approver", SIGNER_ITS]]) {
    await db.execute(
      "INSERT INTO users (id, email, password_hash, name, role, its_id, created_at, org_id, email_notifications, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1)",
      [id, email, hash, name, role, its, TS, ORG]);
  }

  const A = srv.base + "/api/admin/integrations";
  const C = srv.base + "/api/connect/hrms";
  const as = (id) => ({ Authorization: `Bearer ${tokenFor(id)}`, "Content-Type": "application/json" });
  const call = async (method, url, id, body) => {
    const r = await fetch(url, { method, headers: id ? as(id) : { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
  };
  const connect = (method, p, key, body) => fetch(C + p, { method, headers: key ? { Authorization: `Bearer ${key}` } : {}, body });

  // ---------- 1. who may open it ----------
  {
    const paths = ["", "/hrms", "/hrms/documents", "/hrms/calls", "/hrms/health", "/hrms/changes", "/hrms/guide"];
    const got = await Promise.all(paths.map((p) => call("GET", A + p, ADMIN_ID)));
    check("another Admin gets 404 on every screen route", got.every((r) => r.status === 404), got.map((r) => r.status).join());
    const writes = await Promise.all([
      call("POST", A, ADMIN_ID, { slug: "hrms", returnOrigins: HRMS_A }),
      call("PATCH", A + "/hrms", ADMIN_ID, { enabled: false }),
      call("POST", A + "/hrms/key/show", ADMIN_ID, { password: PASSWORD }),
      call("POST", A + "/hrms/key/new", ADMIN_ID, { password: PASSWORD }),
    ]);
    check("another Admin cannot set up, change or read a key (404)", writes.every((r) => r.status === 404), writes.map((r) => r.status).join());
    check("a signer gets 404", (await call("GET", A, SIGNER_ID)).status === 404);
    check("no sign-in gets 401", (await call("GET", A, null)).status === 401);
    const mine = await call("GET", A, SUPER_ID);
    check("the Super Admin gets the list: nothing set up, HRMS offered", mine.status === 200 && mine.body.systems.length === 0
      && mine.body.canSetUp?.[0]?.slug === "hrms" && mine.body.siteAddress === "https://signflow.example.test", JSON.stringify(mine.body));
    check("before set-up the connection does not exist (404)", (await connect("GET", "/documents/x", "anything")).status === 404);
  }

  // ---------- 2. set up ----------
  let key;
  {
    const bad = await call("POST", A, SUPER_ID, { slug: "1x", name: "One", returnOrigins: HRMS_A });
    check("a short name that is not usable is refused", bad.status === 400 && bad.body.error === "bad_slug", JSON.stringify(bad.body));
    const badOrigin = await call("POST", A, SUPER_ID, { slug: "hrms", returnOrigins: "ftp://x.example" });
    check("an address that is not a web address is refused", badOrigin.status === 400 && badOrigin.body.error === "bad_origin", JSON.stringify(badOrigin.body));
    const r = await call("POST", A, SUPER_ID, { slug: "hrms", returnOrigins: `${HRMS_A}/some/page` });
    key = r.body.key;
    check("set up -> 201 with a key, switched on, address trimmed to its site", r.status === 201 && /^sfk_.{40,}$/.test(key || "")
      && r.body.system.enabled === true && r.body.system.returnOrigins.join() === HRMS_A
      && r.body.system.address === "https://signflow.example.test/api/connect/hrms", JSON.stringify(r.body.system));
    check("the system's own answer never carries a key or fingerprint", !/sfk_|key_hash|key_sealed|prev_key/.test(JSON.stringify(r.body.system)));
    check("setting it up twice -> 409", (await call("POST", A, SUPER_ID, { slug: "hrms", returnOrigins: HRMS_A })).status === 409);
    const withKey = await connect("GET", "/documents/nope", key);
    check("the key works at once (404 not_found, not 401)", withKey.status === 404 && (await withKey.json()).error === "not_found");
    check("no key -> 401", (await connect("GET", "/documents/nope", null)).status === 401);
  }

  // ---------- 3. show the key ----------
  {
    const wrong = await call("POST", A + "/hrms/key/show", SUPER_ID, { password: "not-it" });
    check("show key: a wrong password is refused", wrong.status === 403 && wrong.body.error === "wrong_password" && !wrong.body.key);
    check("show key: no password is refused", (await call("POST", A + "/hrms/key/show", SUPER_ID, {})).status === 403);
    const right = await call("POST", A + "/hrms/key/show", SUPER_ID, { password: PASSWORD });
    check("show key: the right password shows the same key, uncached", right.status === 200 && right.body.key === key
      && right.headers.get("cache-control") === "no-store");
  }

  // ---------- 4. documents and the activity log ----------
  let docId;
  {
    const ok = await connect("POST", "/documents", key, documentForm());
    const okBody = await ok.json(); docId = okBody.id; if (docId) made.push(docId);
    check("a document is accepted (201)", ok.status === 201 && !!docId, JSON.stringify(okBody));
    const refused = await connect("POST", "/documents", key, documentForm({ reference: `int:${tag}:b`, signerIts: "00000001" }));
    check("an unknown signer is refused (409)", refused.status === 409);
    for (let i = 0; i < 3; i++) await connect("GET", "/documents/x", "sfk_wrong-key-" + i);
    await connect("GET", `/documents/${docId}/signed`, key); // not signed yet: a "not yet", not a failure
    await new Promise((r) => setTimeout(r, 400));               // rows are written after the answer has gone

    const log = await call("GET", A + "/hrms/calls", SUPER_ID);
    const byCall = (name, status) => log.body.calls.find((c) => c.call === name && c.status === status);
    const made201 = byCall("POST /documents", 201), made409 = byCall("POST /documents", 409), notYet = byCall("GET /documents/:id/signed", 409);
    check("activity: the accepted document, with its reference, signer, size and time taken",
      !!made201 && made201.outcome === "ok" && made201.reference === `int:${tag}:a` && made201.signerIts === SIGNER_ITS
      && made201.requestId === docId && made201.bytesIn > 0 && made201.tookMs >= 0 && !!made201.ip, JSON.stringify(made201));
    check("activity: the refusal, grouped as refused with its reason", !!made409 && made409.outcome === "refused" && made409.reason === "unknown_signer");
    check("activity: 'not signed yet' counts as ok", !!notYet && notYet.outcome === "ok" && notYet.reason === "not_signed");
    check("activity: the earlier calls made with the key are there too, and nothing else", log.body.total === 4, `total ${log.body.total}`);
    check("activity: wrong keys are counted, not listed", log.body.wrongKeys.reduce((n, w) => n + w.attempts, 0) === 3 + 1
      && !log.body.calls.some((c) => c.status === 401), JSON.stringify(log.body.wrongKeys));
    const failed = await call("GET", A + "/hrms/calls?outcome=failed", SUPER_ID);
    check("activity: the failures-only filter", failed.body.total === 2 && failed.body.calls.every((c) => c.outcome !== "ok"), `total ${failed.body.total}`);
    const found = await call("GET", A + `/hrms/calls?q=${encodeURIComponent(`int:${tag}:b`)}`, SUPER_ID);
    check("activity: search by reference", found.body.total === 1 && found.body.calls[0].reason === "unknown_signer");

    const csv = await fetch(A + "/hrms/calls?format=csv", { headers: as(SUPER_ID) });
    const text = await csv.text();
    check("activity: CSV export, same rows", csv.status === 200 && (csv.headers.get("content-type") || "").startsWith("text/csv")
      && text.trim().split(/\r\n/).length === 1 + 4 && text.includes(`int:${tag}:a`), text.slice(0, 200));

    const docs = await call("GET", A + "/hrms/documents", SUPER_ID);
    const d = docs.body.documents.find((x) => x.id === docId);
    check("documents: listed with signer, status and when it was received", !!d && d.status === "pending" && d.signerName === "Integrations Signer"
      && d.signerIts === SIGNER_ITS && d.timeline.receivedAt >= TS && d.timeline.decidedAt === null && d.timeline.collectedAt === null, JSON.stringify(d));
    check("documents: the status filter", (await call("GET", A + "/hrms/documents?status=signed", SUPER_ID)).body.documents.every((x) => x.id !== docId));

    const h = await call("GET", A + "/hrms/health", SUPER_ID);
    check("health: counts by group, wrong keys, last successful call, documents waiting",
      h.status === 200 && h.body.today.ok === 2 && h.body.today.refused === 2 && h.body.today.error === 0
      && h.body.wrongKeys.today === 4 && h.body.lastOkAt >= TS && h.body.documents.waiting >= 1, JSON.stringify(h.body));
    const one = await call("GET", A + "/hrms", SUPER_ID);
    check("the system's row carries its numbers", one.status === 200 && one.body.lastCallAt >= TS && one.body.waiting >= 1 && one.body.refused24h === 2);
  }

  // ---------- 5. return addresses ----------
  {
    const bad = await call("PATCH", A + "/hrms", SUPER_ID, { returnOrigins: "nonsense" });
    check("changing to something that is not an address is refused", bad.status === 400 && bad.body.error === "bad_origin");
    const r = await call("PATCH", A + "/hrms", SUPER_ID, { returnOrigins: [HRMS_B] });
    check("addresses changed", r.status === 200 && r.body.returnOrigins.join() === HRMS_B);
    const old = await connect("POST", "/documents", key, documentForm({ reference: `int:${tag}:c` }));
    check("a document returning to the old address is now refused", old.status === 400 && (await old.json()).error === "bad_return_url");
    const neu = await connect("POST", "/documents", key, documentForm({ reference: `int:${tag}:d`, returnUrl: `${HRMS_B}/x` }));
    const nb = await neu.json(); if (nb.id) made.push(nb.id);
    check("and one returning to the new address is accepted", neu.status === 201);
    const head = await fetch(srv.base + "/api/health");
    check("only the address on file may frame SignFlow", (head.headers.get("content-security-policy") || "") === `frame-ancestors 'self' ${HRMS_B}`,
      head.headers.get("content-security-policy") || "(none)");
  }

  // ---------- 6. a new key ----------
  let key2;
  {
    check("new key: a wrong password is refused", (await call("POST", A + "/hrms/key/new", SUPER_ID, { password: "x" })).status === 403);
    const r = await call("POST", A + "/hrms/key/new", SUPER_ID, { password: PASSWORD });
    key2 = r.body.key;
    check("new key: a different key, and the old one's time limit is shown", r.status === 200 && /^sfk_/.test(key2 || "") && key2 !== key
      && r.body.system.oldKeyUntil > Date.now() + 23 * 3600_000, JSON.stringify(r.body.system));
    check("the new key works at once", (await connect("GET", "/documents/nope", key2)).status === 404);
    check("the old key still works (24 hours)", (await connect("GET", "/documents/nope", key)).status === 404);
    const stopped = await call("POST", A + "/hrms/key/stop-old", SUPER_ID);
    check("stop the old key now", stopped.status === 200 && stopped.body.oldKeyUntil === null);
    check("the old key is refused", (await connect("GET", "/documents/nope", key)).status === 401);
    check("the new key still works", (await connect("GET", "/documents/nope", key2)).status === 404);
    const shown = await call("POST", A + "/hrms/key/show", SUPER_ID, { password: PASSWORD });
    check("show key now shows the new one", shown.body.key === key2);

    // The 24 hours running out on their own: make another key, then move its clock back.
    const r3 = await call("POST", A + "/hrms/key/new", SUPER_ID, { password: PASSWORD });
    await db.execute("UPDATE connected_systems SET prev_key_expires_at = ? WHERE org_id = ? AND slug = 'hrms'", [Date.now() - 1000, ORG]);
    await call("GET", A + "/hrms", SUPER_ID); // any screen read reloads the server's copy
    check("an old key past its 24 hours is refused without anyone stopping it", (await connect("GET", "/documents/nope", key2)).status === 401);
    key2 = r3.body.key;
    check("and the newest key works", (await connect("GET", "/documents/nope", key2)).status === 404);
  }

  // ---------- 7. off and on ----------
  {
    const off = await call("PATCH", A + "/hrms", SUPER_ID, { enabled: false });
    check("switched off", off.status === 200 && off.body.enabled === false);
    check("off: the connection answers 404, key or no key", (await connect("GET", "/documents/nope", key2)).status === 404
      && (await connect("GET", "/documents/nope", null)).status === 404 && (await (await connect("GET", `/documents/${docId}`, key2)).json()).error === "Not found");
    const head = await fetch(srv.base + "/api/health");
    check("off: nobody may frame SignFlow", head.headers.get("x-frame-options") === "DENY" && !head.headers.get("content-security-policy"));
    const on = await call("PATCH", A + "/hrms", SUPER_ID, { enabled: true });
    const back = await connect("GET", `/documents/${docId}`, key2);
    check("switched on again: the document is readable", on.body.enabled === true && back.status === 200 && (await back.json()).status === "pending");
  }

  // ---------- 8. the change history, the guide ----------
  {
    const ch = await call("GET", A + "/hrms/changes", SUPER_ID);
    const actions = ch.body.changes.map((c) => c.action);
    const want = ["set_up", "key_refused", "key_shown", "addresses_changed", "key_made", "old_key_stopped", "switched_off", "switched_on"];
    check("changes: everything that was done, by whom", want.every((w) => actions.includes(w)) && ch.body.changes.every((c) => c.by === "Integrations Super"),
      want.filter((w) => !actions.includes(w)).join());
    const moved = ch.body.changes.find((c) => c.action === "addresses_changed");
    check("changes: an address change records old and new", !!moved && moved.detail === `${HRMS_A} → ${HRMS_B}`, moved?.detail);

    const g = await call("GET", A + "/hrms/guide", SUPER_ID);
    check("guide: built on this system's address, with its return address", g.status === 200 && g.body.baseUrl === "https://signflow.example.test/api/connect/hrms"
      && g.body.sections.length === 10 && JSON.stringify(g.body).includes(HRMS_B));
    check("guide: holds no key", !/sfk_/.test(JSON.stringify(g.body)));
  }

  // ---------- 9. the key is nowhere it should not be ----------
  {
    const [calls] = await db.query("SELECT * FROM connect_calls WHERE org_id = ? AND system_slug = 'hrms' AND at >= ?", [ORG, TS]);
    const [audits] = await db.query("SELECT * FROM connect_audit WHERE org_id = ? AND system_slug = 'hrms' AND at >= ?", [ORG, TS]);
    const [wrongs] = await db.query("SELECT * FROM connect_wrong_keys WHERE org_id = ? AND system_slug = 'hrms' AND last_at >= ?", [ORG, TS]);
    const [[row]] = await db.query("SELECT * FROM connected_systems WHERE org_id = ? AND slug = 'hrms'", [ORG]);
    const stored = JSON.stringify([calls, audits, wrongs]);
    check("no key, right or wrong, in the activity log, the wrong-key counts or the change history", !stored.includes("sfk_") && !stored.includes(PASSWORD));
    check("the stored row holds a fingerprint and a sealed key, never the key itself", !JSON.stringify(row).includes(key2) && row.key_hash.length === 64 && !!row.key_sealed);
    check("the server never printed a key", !srv.log().includes(key) && !srv.log().includes(key2));
  }

  // ---------- 9b. a second system: FACTS ----------
  // Its own short name for the run, so a FACTS this database may already have is never touched.
  {
    const listBefore = await call("GET", A, SUPER_ID);
    check("Add system is offered", listBefore.body.canAdd === true);
    const badMail = await call("POST", A, SUPER_ID, { name: "FACTS", slug: FACTS, returnOrigins: FACTS_A, contactEmail: "not-an-email" });
    check("FACTS: an owner's email that is not one is refused", badMail.status === 400 && badMail.body.error === "bad_email");
    const r = await call("POST", A, SUPER_ID, { name: "FACTS", slug: FACTS, returnOrigins: FACTS_A,
      contactName: "Facts Owner", contactEmail: "facts.owner@example.test", notes: "test and live addresses" });
    fkey = r.body.key;
    check("FACTS: added by name, with its own key, address and owner's details", r.status === 201 && /^sfk_/.test(fkey || "") && fkey !== key2
      && r.body.system.address === `https://signflow.example.test/api/connect/${FACTS}` && r.body.system.contactEmail === "facts.owner@example.test"
      && r.body.system.contactName === "Facts Owner" && r.body.system.notes === "test and live addresses", JSON.stringify(r.body.system));
    check("FACTS: the same short name twice -> 409", (await call("POST", A, SUPER_ID, { name: "FACTS again", slug: FACTS })).status === 409);
    const listed = await call("GET", A, SUPER_ID);
    check("FACTS: listed beside HRMS", listed.body.systems.map((s) => s.slug).sort().join() === ["hrms", FACTS].sort().join());

    const F = srv.base + "/api/connect/" + FACTS;
    const fconnect = (method, p, k, body) => fetch(F + p, { method, headers: k ? { Authorization: `Bearer ${k}` } : {}, body });
    check("FACTS's key does not open HRMS", (await connect("GET", "/documents/nope", fkey)).status === 401);
    check("HRMS's key does not open FACTS", (await fconnect("GET", "/documents/nope", key2)).status === 401);
    check("FACTS's key opens FACTS", (await fconnect("GET", "/documents/nope", fkey)).status === 404);

    const sent = await fconnect("POST", "/documents", fkey, documentForm({ reference: `int:${tag}:f1`, title: "", returnUrl: `${FACTS_A}/vouchers/7`, systemUrl: `${FACTS_A}/vouchers/7` }));
    const sb = await sent.json(); fdoc = sb.id; if (fdoc) made.push(fdoc);
    check("FACTS: a document is accepted, its signing link says from=" + FACTS, sent.status === 201
      && sb.signUrl === `https://signflow.example.test/?request=${fdoc}&from=${FACTS}`, JSON.stringify(sb));
    const [[sender]] = await db.query(
      "SELECT u.id, u.name, u.active, u.email FROM requests r JOIN users u ON u.id = r.requestor_id WHERE r.id = ?", [fdoc]);
    check("FACTS: raised by its own sender, named FACTS, who cannot sign in", sender?.id === `u_${FACTS}_system_${ORG}` && sender.name === "FACTS"
      && Number(sender.active) === 0 && sender.email.endsWith("@system.invalid"), JSON.stringify(sender));
    const [[frow]] = await db.query("SELECT title, hrms_url, system_slug FROM hrms_documents WHERE request_id = ?", [fdoc]);
    check("FACTS: no title -> 'FACTS document'; systemUrl kept", frow.title === "FACTS document" && frow.hrms_url === `${FACTS_A}/vouchers/7` && frow.system_slug === FACTS);
    check("FACTS: a return address on HRMS's site is refused", (await fconnect("POST", "/documents", fkey, documentForm({ reference: `int:${tag}:f2`, returnUrl: `${HRMS_B}/x` }))).status === 400);

    check("HRMS cannot read FACTS's document", (await (await connect("GET", `/documents/${fdoc}`, key2)).json()).error === "not_found");
    check("FACTS cannot read HRMS's document", (await (await fconnect("GET", `/documents/${docId}`, fkey)).json()).error === "not_found");
    const fstat = await fconnect("GET", `/documents/${fdoc}`, fkey);
    check("FACTS reads its own", fstat.status === 200 && (await fstat.json()).status === "pending");

    // The signer's side, which names no system.
    const mine = await call("GET", srv.base + "/api/connected/mine", SIGNER_ID);
    const byId = new Map((mine.body || []).map((d) => [d.id, d]));
    check("signer: one list with both, each named after its system",
      byId.get(docId)?.system === "HRMS" && byId.get(docId)?.systemSlug === "hrms"
      && byId.get(fdoc)?.system === "FACTS" && byId.get(fdoc)?.systemSlug === FACTS && byId.get(fdoc)?.hrmsUrl === `${FACTS_A}/vouchers/7`, JSON.stringify(mine.body));
    const oldMine = await call("GET", srv.base + "/api/connect/hrms/mine", SIGNER_ID);
    check("signer: the old HRMS address lists HRMS's only", oldMine.body.some((d) => d.id === docId) && !oldMine.body.some((d) => d.id === fdoc));
    const back = await call("GET", srv.base + `/api/connected/return/${fdoc}`, SIGNER_ID);
    check("signer: where to go back to, and that it is FACTS", back.status === 200 && back.body.returnUrl === `${FACTS_A}/vouchers/7`
      && back.body.system?.name === "FACTS" && back.body.system?.slug === FACTS, JSON.stringify(back.body));
    check("signer: not someone else's", (await call("GET", srv.base + `/api/connected/return/${fdoc}`, ADMIN_ID)).status === 404);
    check("signer: the old HRMS address does not answer for FACTS's document", (await call("GET", srv.base + `/api/connect/hrms/return/${fdoc}`, SIGNER_ID)).status === 404);

    // A one-time pass from FACTS.
    const passFor = async () => {
      const p = await (await fconnect("POST", `/documents/${fdoc}/handoff`, fkey)).json();
      return { url: p.signUrl || "", code: new URL(p.signUrl || "http://x/").searchParams.get("handoff") };
    };
    const p1 = await passFor();
    check("FACTS: its pass link says from=" + FACTS, p1.url.startsWith(`https://signflow.example.test/?request=${fdoc}&from=${FACTS}&handoff=`), p1.url);
    const spend = (url, code) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    const s1 = await spend(srv.base + "/api/connected/handoff", p1.code);
    const s1b = await s1.json();
    check("signer: the pass is spent at /api/connected, which says it is FACTS", s1.status === 200 && !!s1b.token && s1b.requestId === fdoc && s1b.system?.slug === FACTS);
    const scoped = await fetch(srv.base + `/api/connected/return/${fdoc}`, { headers: { Authorization: `Bearer ${s1b.token}` } });
    check("signer: that limited sign-in may ask where to go back to", scoped.status === 200);
    const p2 = await passFor();
    check("signer: HRMS's address will not spend FACTS's pass", (await spend(C + "/handoff", p2.code)).status === 401);
    check("signer: … and that pass is still good where it belongs", (await spend(srv.base + "/api/connected/handoff", p2.code)).status === 200);
    check("signer: a made-up pass is refused", (await spend(srv.base + "/api/connected/handoff", "made-up")).status === 401);

    await new Promise((res) => setTimeout(res, 400));
    const flog = await call("GET", A + `/${FACTS}/calls`, SUPER_ID);
    const hlog = await call("GET", A + "/hrms/calls?limit=200", SUPER_ID);
    check("FACTS's activity log holds its own calls, and the pass it spent", flog.body.calls.some((c) => c.reference === `int:${tag}:f1`)
      && flog.body.calls.some((c) => c.call === "POST /handoff" && c.requestId === fdoc) && flog.body.wrongKeys.reduce((n, w) => n + w.attempts, 0) === 1);
    // HRMS asking for FACTS's document is HRMS's own call (refused, not_found) and is in HRMS's log; nothing of FACTS's own is.
    check("HRMS's activity log holds none of FACTS's", !hlog.body.calls.some((c) => (c.reference || "").startsWith(`int:${tag}:f`)
      || (c.requestId === fdoc && !(c.status === 404 && c.reason === "not_found"))), JSON.stringify(hlog.body.calls.filter((c) => c.requestId === fdoc)));
    const fdocs = await call("GET", A + `/${FACTS}/documents`, SUPER_ID);
    check("FACTS's documents: its own only, opened with a pass", fdocs.body.total === 1 && fdocs.body.documents[0].id === fdoc
      && fdocs.body.documents[0].timeline.openedAt > 0, JSON.stringify(fdocs.body.documents?.[0]?.timeline));
    const fguide = await call("GET", A + `/${FACTS}/guide`, SUPER_ID);
    check("FACTS's guide: its address, its notes, nothing of HRMS's", fguide.body.baseUrl.endsWith(`/api/connect/${FACTS}`)
      && JSON.stringify(fguide.body).includes("signflow-sign-done") && !JSON.stringify(fguide.body).includes("HRMS"));

    // Owner's details, rename.
    const upd = await call("PATCH", A + `/${FACTS}`, SUPER_ID, { name: "FACTS Finance", contactName: "New Owner", notes: "" });
    check("FACTS: renamed and owner changed", upd.status === 200 && upd.body.name === "FACTS Finance" && upd.body.contactName === "New Owner" && upd.body.notes === "");
    const sent2 = await fconnect("POST", "/documents", fkey, documentForm({ reference: `int:${tag}:f3`, returnUrl: `${FACTS_A}/x` }));
    const s2 = await sent2.json(); if (s2.id) made.push(s2.id);
    const [[sender2]] = await db.query("SELECT u.name FROM requests r JOIN users u ON u.id = r.requestor_id WHERE r.id = ?", [s2.id]);
    check("FACTS: the sender's name follows the rename", sender2?.name === "FACTS Finance");
    const fch = await call("GET", A + `/${FACTS}/changes`, SUPER_ID);
    const facts = fch.body.changes.map((c) => `${c.action}:${c.detail || ""}`);
    check("FACTS's change history: set up, renamed, details changed (which, never what)", facts.some((x) => x.startsWith("set_up"))
      && facts.includes("renamed:FACTS → FACTS Finance") && facts.some((x) => x === "details_changed:owner's name, notes"), facts.join(" | "));

    // Off for one is off for that one only.
    await call("PATCH", A + `/${FACTS}`, SUPER_ID, { enabled: false });
    check("FACTS off: its address is gone", (await fconnect("GET", `/documents/${fdoc}`, fkey)).status === 404);
    check("FACTS off: HRMS carries on", (await connect("GET", `/documents/${docId}`, key2)).status === 200);
    const csp = (await fetch(srv.base + "/api/health")).headers.get("content-security-policy") || "";
    check("FACTS off: only HRMS may still frame SignFlow", csp.includes(HRMS_B) && !csp.includes(FACTS_A), csp);
    const mineOff = await call("GET", srv.base + "/api/connected/mine", SIGNER_ID);
    check("FACTS off: its documents leave the signer's list, HRMS's stay", mineOff.body.some((d) => d.id === docId) && !mineOff.body.some((d) => d.id === fdoc));
    check("FACTS off: no way back to it", (await call("GET", srv.base + `/api/connected/return/${fdoc}`, SIGNER_ID)).status === 404);
    await call("PATCH", A + `/${FACTS}`, SUPER_ID, { enabled: true });
    const cspOn = (await fetch(srv.base + "/api/health")).headers.get("content-security-policy") || "";
    check("FACTS on again: both may frame SignFlow", cspOn.includes(HRMS_B) && cspOn.includes(FACTS_A), cspOn);
  }

  // ---------- 10. old rows are pruned ----------
  {
    const { pruneCalls } = await import("../src/connectLog.js");
    await db.execute(
      "INSERT INTO connect_calls (org_id, system_slug, at, call_name, status, outcome, took_ms) VALUES (?, 'hrms', ?, 'GET /documents/:id', 200, 'ok', 1), (?, 'hrms', ?, 'GET /documents/:id', 200, 'ok', 1)",
      [`prune-${tag}`, TS - 91 * 86400_000, `prune-${tag}`, TS - 89 * 86400_000]);
    await pruneCalls(TS, 90, (sql, params) => db.execute(sql, params).then(([r]) => r));
    const [left] = await db.query("SELECT at FROM connect_calls WHERE org_id = ?", [`prune-${tag}`]);
    check("a call older than 90 days is removed, a newer one kept", left.length === 1 && Number(left[0].at) === TS - 89 * 86400_000, JSON.stringify(left));
    await db.execute("DELETE FROM connect_calls WHERE org_id = ?", [`prune-${tag}`]);
  }

  // ---------- 11. not on another organisation's box ----------
  srv.child.kill(); srv = null;
  other = await startServer(6500 + (TS % 300), { ORG_SLUG: "waqf", INTEGRATIONS_ADMIN_EMAIL: SUPER_EMAIL });
  {
    const r = await fetch(other.base + "/api/admin/integrations", { headers: as(SUPER_ID) });
    const c = await fetch(other.base + "/api/connect/hrms/documents/x", { headers: { Authorization: `Bearer ${key2}` } });
    check("on another organisation's box the screen does not exist", r.status === 404 || r.status === 401, String(r.status));
    check("and the connection does not exist either, even with a good key", c.status === 404);
  }
} catch (e) {
  fail++;
  console.error("FAILED:", e);
} finally {
  srv?.child.kill();
  other?.child.kill();
  for (const id of made) {
    await db.execute("DELETE FROM hrms_handoffs WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM hrms_documents WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM notifications WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE sg FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM request_steps WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM requests WHERE id = ?", [id]).catch(() => {});
  }
  await db.execute("DELETE FROM notifications WHERE user_id IN (?, ?, ?)", [SUPER_ID, ADMIN_ID, SIGNER_ID]).catch(() => {});
  await db.execute("DELETE FROM users WHERE id IN (?, ?, ?)", [SUPER_ID, ADMIN_ID, SIGNER_ID]).catch(() => {});
  await db.execute("DELETE FROM connected_systems WHERE org_id = ? AND slug = 'hrms'", [ORG]).catch(() => {});
  // The run's FACTS, everything it logged, and its sender.
  await db.execute("DELETE FROM connected_systems WHERE org_id = ? AND slug = ?", [ORG, FACTS]).catch(() => {});
  for (const t of ["connect_calls", "connect_audit", "connect_wrong_keys"]) await db.execute(`DELETE FROM ${t} WHERE system_slug = ?`, [FACTS]).catch(() => {});
  await db.execute("DELETE FROM users WHERE id = ?", [`u_${FACTS}_system_${ORG}`]).catch(() => {});
  for (const t of ["connect_calls", "connect_audit"]) {
    await db.execute(`DELETE FROM ${t} WHERE org_id = ? AND system_slug = 'hrms' AND at >= ?`, [ORG, TS]).catch(() => {});
  }
  await db.execute("DELETE FROM connect_wrong_keys WHERE org_id = ? AND system_slug = 'hrms' AND last_at >= ?", [ORG, TS]).catch(() => {});
  for (const s of savedSystems) await db.query("INSERT INTO connected_systems SET ?", [s]).catch((e) => console.error(`could not restore the ${s.slug} connection:`, e.message));
  for (const t of LOGS) await db.execute(`UPDATE ${t} SET system_slug = 'hrms' WHERE system_slug = ?`, [ASIDE]).catch((e) => console.error(`could not restore ${t}:`, e.message));
  await db.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
