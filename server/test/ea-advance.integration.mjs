// The card moves on by itself once its stage is done (owner, 2026-12-24),
// and it cannot be sent until every signatory ahead has a box.
//
//   node test/ea-advance.integration.mjs      (from server/, MySQL running)
//
// The API runs in its own process (as in production). The move-on step is also
// called directly from here, so each case is decided at once instead of
// waiting for the scheduler's 30-second sweep.
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import bcrypt from "bcryptjs";
import { PDFDocument } from "pdf-lib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..");
config({ path: path.join(SERVER, ".env") });
process.env.SENDGRID_API_KEY = "";
process.env.STORAGE_BUCKET = "";
process.env.ORG_SLUG = "hqhb";
process.chdir(SERVER);

const PORT = 5000 + 290 + Math.floor(Math.random() * 9);
const BASE = `http://127.0.0.1:${PORT}`;
const { initDb, execute, queryOne, query } = await import("../src/db.js");
const { signToken } = await import("../src/auth.js");
const { advanceIfDone } = await import("../src/routes/ea-flow.js");
await initDb();

function startApi(port, env) {
  const c = spawn(process.execPath, ["src/index.js"], { cwd: SERVER, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(port), SENDGRID_API_KEY: "", STORAGE_BUCKET: "", ...env } });
  c.log = ""; c.stdout.on("data", (d) => (c.log += d)); c.stderr.on("data", (d) => (c.log += d));
  return c;
}
async function waitFor(base, child) {
  for (let i = 0; i < 180; i++) { try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  console.log(child.log); throw new Error("API did not start");
}

const pass = [], fail = [];
const ck = (ok, label) => (ok ? pass : fail).push(label);
const T = Date.now().toString(36);
const now = Date.now();
const EA = `u_av_ea_${T}`, CEO = `u_av_ceo_${T}`, CFO = `u_av_cfo_${T}`, DEP = `u_av_dep_${T}`;
const hdr = (id, json = true) => ({ Authorization: "Bearer " + signToken(id), ...(json ? { "Content-Type": "application/json" } : {}) });
const call = (id, m, url, body) => fetch(`${BASE}${url}`, { method: m, headers: hdr(id), body: body === undefined ? undefined : JSON.stringify(body) });
const j = async (r) => { try { return await r.json(); } catch { return {}; } };
const BOX = [{ page: 1, x: 10, y: 80, w: 25, h: 8 }];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const pdf = await (async () => { const d = await PDFDocument.create(); d.addPage([595, 842]); return Buffer.from(await d.save()); })();
const upload = async (boardId, title, stageId) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
  return (await j(await fetch(`${BASE}/api/ea-flow/boards/${boardId}/documents`, { method: "POST", headers: hdr(EA, false), body: fd }))).document;
};
const doc = (id) => queryOne("SELECT * FROM ea_documents WHERE id = ?", [id]);
const stageOf = async (id) => (await doc(id))?.stage_id;
const sign = async (id) => {
  const d = await doc(id);
  await execute("UPDATE requests SET status = 'approved', finalized_at = ? WHERE id = ?", [Date.now(), d.request_id]);
};
// The API process moves it on by itself after a reader's click — give it a moment.
const settlesAt = async (id, stageId) => { for (let i = 0; i < 30; i++) { if ((await stageOf(id)) === stageId) return true; await sleep(150); } return false; };

const cleanup = async () => {
  await execute("DELETE FROM ea_boards WHERE owner_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM requests WHERE requestor_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM users WHERE id IN (?,?,?,?)", [EA, CEO, CFO, DEP]).catch(() => {});
};

let api = null;
try {
  await cleanup();
  const hash = bcrypt.hashSync("x", 4);
  for (const [id, role, name] of [[EA, "executive_assistant", "Advance Assistant"], [CEO, "executive", "Advance CEO"], [CFO, "executive", "Advance CFO"], [DEP, "executive", "Advance Deputy"]]) {
    await execute("INSERT INTO users (id,email,password_hash,name,role,team_id,created_at,active,org_id) VALUES (?,?,?,?,?,NULL,?,1,'hqhb')",
      [id, `${id}@av.test`, hash, name, role, now]);
  }
  api = startApi(PORT, { ORG_SLUG: "hqhb" });
  await waitFor(BASE, api);

  // Received → Finance (CFO signs) → Legal (CEO reads) → Review (Deputy's concern)
  //   → Sign-off (CFO approves) → Desk (plain) → CEO signs → Filed
  const board = (await j(await call(EA, "POST", "/api/ea-flow/boards", { name: `Advance ${T}` }))).board;
  const add = async (body) => (await j(await call(EA, "POST", `/api/ea-flow/boards/${board.id}/stages`, body))).stage;
  const RECV = await add({ name: "Received", kind: "plain" });
  const FIN = await add({ name: "Finance", kind: "signature", signerId: CFO });
  const LEGAL = await add({ name: "Legal", kind: "cc", ccUserIds: [CEO] });
  const REVIEW = await add({ name: "Review", kind: "review", signerId: DEP });
  const APPR = await add({ name: "Sign-off", kind: "approval", signerId: CFO });
  const DESK = await add({ name: "Desk", kind: "plain" });
  const TOP = await add({ name: "CEO", kind: "signature", signerId: CEO });
  const FILED = await add({ name: "Filed", kind: "plain" });
  ck([RECV, FIN, LEGAL, REVIEW, APPR, DESK, TOP, FILED].every((s) => s?.id), "the board is built");

  const plan = (id, byStage) => call(EA, "PUT", `/api/ea-flow/documents/${id}/planned-boxes`, { boxesByStage: byStage });
  const move = (id, toStageId, boxes) => call(EA, "POST", `/api/ea-flow/documents/${id}/move`, { toStageId, ...(boxes ? { boxes } : {}) });

  // ---------- every box before sending ----------
  const P = await upload(board.id, "Paper P", RECV.id);
  let r = await move(P.id, FIN.id, BOX);
  let b = await j(r);
  ck(r.status === 400 && /Advance CEO/.test(b.error || ""), `forward without the CEO's box is refused and names them (${r.status} ${b.error})`);
  ck((await stageOf(P.id)) === RECV.id, "the refused card stays where it was");
  r = await plan(P.id, { [FIN.id]: BOX, [TOP.id]: BOX });
  ck(r.ok, `boxes planned for both signatories (${r.status})`);
  r = await move(P.id, FIN.id);
  ck(r.status === 200 && (await doc(P.id)).request_id, `with every box placed it is sent to Finance (${r.status})`);

  // ---------- Signs ----------
  const flowOf = async (id) => j(await call(id, "GET", "/api/ea-cc"));
  let cfo = await flowOf(CFO);
  let mine = (cfo.signatures || []).find((x) => x.id === P.id);
  ck(mine?.waitingOnMe === true && mine.stageName === "Finance" && mine.requestId === (await doc(P.id)).request_id,
    "the CFO's Document flow lists the signature, waiting on them, at Finance");
  ck(Number((await queryOne("SELECT instant_approval FROM requests WHERE id = ?", [(await doc(P.id)).request_id]))?.instant_approval) === 1,
    "a flow signature is final the moment it is signed (no 1-hour hold)");
  ck(!((await flowOf(CEO)).signatures || []).some((x) => x.id === P.id), "nobody else sees that signature");
  ck((await advanceIfDone(P.id)) === null && (await stageOf(P.id)) === FIN.id, "not signed yet: it stays at Finance");
  await sign(P.id);
  b = await advanceIfDone(P.id);
  ck(b?.moved === LEGAL.id && (await stageOf(P.id)) === LEGAL.id, "signed: it moves on to Legal by itself");
  cfo = await flowOf(CFO);
  mine = (cfo.signatures || []).find((x) => x.id === P.id);
  ck(mine && mine.waitingOnMe === false && mine.requestStatus === "approved", "signed: no longer waiting on the CFO, kept as done");
  const ceoRead = ((await flowOf(CEO)).documents || []).find((x) => x.id === P.id);
  ck(ceoRead?.asks === "cc" && !ceoRead.viewedAt && /^notice:/.test(ceoRead.key || ""), "the CEO's Document flow lists it to read");
  const notice = await queryOne("SELECT viewed_at FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ?", [P.id, LEGAL.id, CEO]);
  ck(notice && !notice.viewed_at, "arriving at Legal shows it to the CEO");
  const mv = await queryOne("SELECT moved_by FROM ea_movements WHERE document_id = ? AND to_stage_id = ? ORDER BY moved_at DESC LIMIT 1", [P.id, LEGAL.id]);
  ck(mv?.moved_by === EA, "the automatic move is recorded under the board's assistant");

  // ---------- Reads ----------
  ck((await advanceIfDone(P.id)) === null, "not read yet: it stays at Legal");
  r = await call(CEO, "POST", `/api/ea-cc/${P.id}/seen`, {});
  ck(r.ok && await settlesAt(P.id, REVIEW.id), "the last reader opening it moves it to Review straight away");

  // ---------- Concern ----------
  const depAsk = ((await flowOf(DEP)).documents || []).find((x) => x.id === P.id);
  ck(depAsk?.asks === "review" && !depAsk.signedOffAt, "the Deputy's Document flow asks for their concern");
  r = await call(DEP, "POST", `/api/ea-cc/${P.id}/signoff`, {});
  b = await j(r);
  ck(r.ok && b.movedTo === "Sign-off" && (await stageOf(P.id)) === APPR.id, `concern given: it moves to Sign-off and says so (${b.movedTo})`);

  // ---------- Approves ----------
  r = await call(CFO, "POST", `/api/ea-cc/${P.id}/signoff`, {});
  ck(r.ok && await settlesAt(P.id, DESK.id), "approved: it moves to Desk");
  ck(!!(await queryOne("SELECT 1 AS x FROM ea_approvals WHERE document_id = ? AND stage_id = ?", [P.id, APPR.id])), "the approval is still stamped");

  // ---------- a stage nobody acts on ----------
  ck((await advanceIfDone(P.id)) === null && (await stageOf(P.id)) === DESK.id, "a plain stage waits for the assistant");
  r = await move(P.id, TOP.id);
  ck(r.status === 200, `the assistant moves it on to the CEO (${r.status})`);
  await sign(P.id);
  b = await advanceIfDone(P.id);
  const done = await doc(P.id);
  ck(b?.moved === FILED.id && done.stage_id === FILED.id && done.completed_at, "the CEO signs: it reaches Filed and is complete");
  ck((await advanceIfDone(P.id)) === null, "a completed card goes nowhere");

  // ---------- a revisit asks again ----------
  r = await move(P.id, REVIEW.id);
  ck(r.status === 200, `moved back to Review (${r.status})`);
  const re = await queryOne("SELECT signed_off_at FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ?", [P.id, REVIEW.id, DEP]);
  ck(re && !re.signed_off_at, "going back clears the earlier concern");
  ck((await advanceIfDone(P.id)) === null && (await stageOf(P.id)) === REVIEW.id, "the earlier concern does not wave it through");
  r = await call(DEP, "POST", `/api/ea-cc/${P.id}/signoff`, {});
  ck(r.ok && await settlesAt(P.id, APPR.id), "a fresh concern moves it on again");

  // ---------- a skipped stage is passed over ----------
  const Q = await upload(board.id, "Paper Q", RECV.id);
  await plan(Q.id, { [FIN.id]: BOX, [TOP.id]: BOX });
  r = await call(EA, "PUT", `/api/ea-flow/documents/${Q.id}/route`, { stages: [{ stageId: LEGAL.id, action: "skip" }] });
  ck(r.ok, `Legal skipped for Paper Q (${r.status})`);
  await move(Q.id, FIN.id);
  await sign(Q.id);
  b = await advanceIfDone(Q.id);
  const qm = await queryOne("SELECT skipped_stage_ids FROM ea_movements WHERE document_id = ? AND to_stage_id = ?", [Q.id, REVIEW.id]);
  ck(b?.moved === REVIEW.id && JSON.parse(qm?.skipped_stage_ids || "[]").includes(LEGAL.id), "signed: it jumps the skipped Legal and records the skip");

  // ---------- a signatory added after sending, with no box ----------
  const R = await upload(board.id, "Paper R", RECV.id);
  await plan(R.id, { [FIN.id]: BOX, [TOP.id]: BOX });
  await move(R.id, FIN.id);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${R.id}/route`, { stages: [{ stageId: LEGAL.id, action: "sign", personId: DEP }] });
  ck(r.ok, `Legal set to sign after Paper R was sent (${r.status})`);
  await sign(R.id);
  b = await advanceIfDone(R.id);
  ck(b?.waiting === "box" && (await stageOf(R.id)) === FIN.id, "no box for the new signatory: it waits at Finance");

  // ---------- filing straight into a signature stage is sending ----------
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", "Paper X"); fd.append("stageId", FIN.id); fd.append("boxes", JSON.stringify(BOX));
  r = await fetch(`${BASE}/api/ea-flow/boards/${board.id}/documents`, { method: "POST", headers: hdr(EA, false), body: fd });
  b = await j(r);
  ck(r.status === 400 && /Advance CEO/.test(b.error || "") && /earlier stage/.test(b.error || ""),
    `filed into Finance while the CEO has no box: refused (${r.status} ${b.error})`);
  const P2 = await upload(board.id, "Paper P2", RECV.id);
  ck(!!P2?.id, "filing into a stage nobody signs at still works");

  // ---------- Send asks for every box too ----------
  // Desk becomes a signature stage while Paper S sits in it, so it is there
  // with nobody asked — the case "Send" exists for.
  const S = await upload(board.id, "Paper S", DESK.id);
  r = await call(EA, "PUT", `/api/ea-flow/stages/${DESK.id}`, { name: "Desk", kind: "signature", signerId: CFO });
  ck(r.ok, `Desk now asks the CFO to sign (${r.status})`);
  r = await call(EA, "POST", `/api/ea-flow/documents/${S.id}/send`, { boxes: BOX });
  b = await j(r);
  ck(r.status === 400 && /Advance CEO/.test(b.error || ""), `Send without the CEO's box is refused (${r.status} ${b.error})`);
  await plan(S.id, { [TOP.id]: BOX });
  r = await call(EA, "POST", `/api/ea-flow/documents/${S.id}/send`, { boxes: BOX });
  ck(r.status === 200, `with the CEO's box placed, Send goes (${r.status})`);

  // ---------- the scheduler's sweep, in the API process ----------
  // Paper Q is at Review; give its concern by hand in the DB (no click), and the
  // sweep — not this test — must move it.
  await execute("UPDATE ea_cc_notices SET signed_off_at = ? WHERE document_id = ? AND stage_id = ? AND user_id = ?", [Date.now(), Q.id, REVIEW.id, DEP]);
  let swept = false;
  for (let i = 0; i < 80 && !swept; i++) { await sleep(500); swept = (await stageOf(Q.id)) === APPR.id; }
  ck(swept, "the scheduler's sweep moves a completed card without anyone clicking");
} catch (e) {
  fail.push("threw: " + (e.stack || e.message));
} finally {
  if (api) api.kill();
  await cleanup();
}
console.log(pass.map((p) => "  ok  " + p).join("\n"));
if (fail.length) console.log(fail.map((f) => "  FAIL " + f).join("\n"));
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
