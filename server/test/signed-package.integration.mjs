// The signed document taken away WITH its supporting documents, as one PDF.
//
// Download (?download=1) and print (?package=1) give: the supporting PDFs the
// requestor placed before the signed document, the signed document, then those
// placed after — a supporting document that needed a signature in its signed
// form. A spreadsheet cannot go inside a PDF and a broken PDF is left out;
// neither costs the person their signed document. Viewing stays the signed
// document alone. Emails get the same package within the size limit.
//
// Needs MySQL. Starts its own server (SendGrid and the bucket blank). Files are
// written to this checkout's local uploads folder and removed afterwards.
//
// Usage (from the repo root): node server/test/signed-package.integration.mjs
import { config } from "dotenv";
config({ path: "server/.env" });
// Disk only — never the real bucket — for this process and the server it starts.
process.env.STORAGE_BUCKET = "";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import { PDFDocument } from "pdf-lib";
import { openSigned } from "./support/open-signed.mjs";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { query, execute, getPool, initDb } = await import("../src/db.js");
const { writeStored, deleteStored } = await import("../src/filestore.js");
const { signedPackage, packageAttachments } = await import("../src/signedPackage.js");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const T = Date.now().toString(36), NOW = Date.now();

let fail = 0, pass = 0;
const check = (n, c, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && extra ? "  — " + extra : ""}`); c ? pass++ : fail++; };
const auth = (id) => ({ Authorization: `Bearer ${jwt.sign({ sub: id }, JWT_SECRET, { expiresIn: "1h" })}` });

// Each page's WIDTH says which document it came from, so order can be read back.
const W = { before: 301, main: 402, after: 503, signedAtt: 604 };
async function pdf(width, pages) {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([width, 700]);
  return Buffer.from(await d.save());
}
const widths = async (bytes) => (await openSigned(bytes)).getPages().map((p) => Math.round(p.getWidth()));

const REQ = `u_sp_req_${T}`, APP = `u_sp_app_${T}`, OTHER = `u_sp_oth_${T}`;
const R_FULL = `req_spf_${T}`, R_BARE = `req_spb_${T}`, R_XLSX = `req_spx_${T}`, R_CONF = `req_spc_${T}`;
const files = [];
const store = async (area, name, bytes) => { const v = await writeStored(area, name, bytes); files.push([area, v]); return v; };

let srv;
try {
  const PORT = 6300 + Math.floor(Math.random() * 50);
  srv = spawn(process.execPath, ["src/index.js"], { cwd: SERVER_DIR, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(PORT), ORG_SLUG: "hqhb", SENDGRID_API_KEY: "", STORAGE_BUCKET: "" } });
  let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
  const BASE = `http://localhost:${PORT}`;
  let up = false;
  for (let i = 0; i < 160 && !up; i++) { try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 500)); } }
  if (!up) throw new Error("server did not start\n" + log.slice(-1500));
  // Only now: two processes running the schema at once deadlock.
  await initDb();

  for (const [id, role] of [[REQ, "requestor"], [APP, "approver"], [OTHER, "requestor"]]) {
    await execute("INSERT INTO users (id, email, password_hash, name, role, created_at, org_id, email_notifications) VALUES (?, ?, 'x', ?, ?, ?, 'hqhb', 0)",
      [id, `${id}@example.test`, id, role, NOW]);
  }
  const mainSigned = await pdf(W.main, 2);
  const mkReq = async (id, { fileType = "pdf", confidential = 0 } = {}) => {
    const signed = await store("signed", `${id}.signed.${fileType === "pdf" ? "pdf" : "xlsx"}`, fileType === "pdf" ? mainSigned : Buffer.from("PK xlsx stand-in"));
    const original = await store("documents", `${id}.${fileType}`, Buffer.from("original"));
    await execute(
      `INSERT INTO requests (id, requestor_id, approver_id, file_name, file_path, file_type, marker_json, status, created_at, finalized_at, signed_file_path, confidential, org_id)
       VALUES (?, ?, ?, ?, ?, ?, '{}', 'approved', ?, ?, ?, ?, 'hqhb')`,
      [id, REQ, APP, `Budget ${id}.${fileType}`, original, fileType, NOW, NOW, signed, confidential]);
  };
  const mkAtt = async (rid, key, { name, type = "pdf", bytes, sort, signedBytes = null }) => {
    const p = await store("documents", `att_${key}_${T}.${type}`, bytes);
    const sp = signedBytes ? await store("signed", `att_${key}_${T}.signed.pdf`, signedBytes) : null;
    await execute(
      `INSERT INTO request_attachments (id, request_id, file_name, file_path, file_type, file_size, uploaded_by, uploaded_at, sort_order, needs_signature, signed_file_path, signed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [`att_${key}_${T}`, rid, name, p, type, bytes.length, REQ, NOW, sort, signedBytes ? 1 : 0, sp, signedBytes ? NOW : null]);
  };

  await mkReq(R_FULL);
  await mkAtt(R_FULL, "before", { name: "Covering letter.pdf", bytes: await pdf(W.before, 1), sort: -1 });
  await mkAtt(R_FULL, "after", { name: "Quotation.pdf", bytes: await pdf(W.after, 3), sort: 1 });
  await mkAtt(R_FULL, "signedatt", { name: "Annexure.pdf", bytes: await pdf(999, 1), sort: 2, signedBytes: await pdf(W.signedAtt, 1) });
  await mkAtt(R_FULL, "sheet", { name: "Costing.xlsx", type: "xlsx", bytes: Buffer.from("PK costing"), sort: 3 });
  await mkAtt(R_FULL, "broken", { name: "Scan.pdf", bytes: Buffer.from("%PDF-1.4 this is not really a pdf"), sort: 4 });
  await mkReq(R_BARE);
  await mkReq(R_XLSX, { fileType: "xlsx" });
  await mkAtt(R_XLSX, "x1", { name: "Letter.pdf", bytes: await pdf(W.before, 1), sort: 1 });

  const get = (rid, q, who = REQ) => fetch(`${BASE}/api/requests/${rid}/signed${q}`, { headers: auth(who) });

  // ---------- viewing is unchanged ----------
  const view = await get(R_FULL, "");
  const viewBytes = Buffer.from(await view.arrayBuffer());
  check("viewing in SignFlow: the signed document alone, byte for byte", view.status === 200 && viewBytes.equals(mainSigned));

  // ---------- download: the whole package ----------
  const dl = await get(R_FULL, "?download=1");
  const dlBytes = Buffer.from(await dl.arrayBuffer());
  const order = await widths(dlBytes);
  check("download: one PDF — covering letter, the signed document, quotation, the SIGNED annexure",
    dl.status === 200 && JSON.stringify(order) === JSON.stringify([W.before, W.main, W.main, W.after, W.after, W.after, W.signedAtt]), JSON.stringify(order));
  check("download: says 3 supporting PDFs went in and 1 was left out", dl.headers.get("x-supporting-included") === "3" && dl.headers.get("x-supporting-skipped") === "1",
    `${dl.headers.get("x-supporting-included")} / ${dl.headers.get("x-supporting-skipped")}`);
  const pr = await get(R_FULL, "?package=1");
  check("print: the same package", pr.status === 200 && JSON.stringify(await widths(Buffer.from(await pr.arrayBuffer()))) === JSON.stringify(order));
  const appr = await get(R_FULL, "?download=1", APP);
  check("the approver's download is the package too", appr.status === 200 && (await widths(Buffer.from(await appr.arrayBuffer()))).length === 7);
  check("someone unrelated still cannot have it", (await get(R_FULL, "?download=1", OTHER)).status === 403);

  // ---------- nothing to add ----------
  const bare = Buffer.from(await (await get(R_BARE, "?download=1")).arrayBuffer());
  check("no supporting documents: the download is the signed document, byte for byte", bare.equals(mainSigned));
  const xl = await get(R_XLSX, "?download=1");
  check("a signed spreadsheet is handed over as it is (nothing can be merged into it)",
    xl.status === 200 && Buffer.from(await xl.arrayBuffer()).toString() === "PK xlsx stand-in" && (xl.headers.get("content-type") || "").includes("spreadsheet"));

  // ---------- the record is untouched ----------
  const [row] = await query("SELECT * FROM requests WHERE id = ?", [R_FULL]);
  check("the signed copy on record is unchanged (the package is built on the way out)",
    Buffer.from(await (await get(R_FULL, "")).arrayBuffer()).equals(mainSigned) && row.signed_file_path.includes(".signed."));

  // ---------- email attachments ----------
  const pkg = await signedPackage(row);
  const big = await packageAttachments(row, 20 * 1024 * 1024);
  check("email: the package PDF, then the spreadsheet beside it",
    big.length === 2 && big[0].type === "application/pdf" && String(await widths(big[0].bytes)) === String(await widths(pkg.bytes)) && big[1].filename === "Costing.xlsx", JSON.stringify(big.map((b) => b.filename)));
  const tight = await packageAttachments(row, mainSigned.length + 10);
  check("email: too big for the package — the signed document alone", tight.length === 1 && tight[0].bytes.equals(mainSigned));
  check("email: too big even for that — nothing", (await packageAttachments(row, 10)).length === 0);
  check("email: the file is named as the signed copy", big[0].filename === `Budget ${R_FULL}.signed.pdf`);
} catch (e) {
  fail++;
  console.error("FAILED:", e);
} finally {
  srv?.kill();
  for (const id of [R_FULL, R_BARE, R_XLSX, R_CONF]) {
    await execute("DELETE FROM request_attachments WHERE request_id = ?", [id]).catch(() => {});
    await execute("DELETE FROM requests WHERE id = ?", [id]).catch(() => {});
  }
  await execute("DELETE FROM users WHERE id IN (?, ?, ?)", [REQ, APP, OTHER]).catch(() => {});
  for (const [area, v] of files) await deleteStored(area, v).catch(() => {});
  try { await getPool().end(); } catch { /* never connected */ }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
