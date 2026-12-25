// A route for each document: per card, per stage, what happens and who does it.
//
//   node test/ea-route.integration.mjs      (from server/, MySQL running)
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import bcrypt from "bcryptjs";
import { PDFDocument } from "pdf-lib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..");
config({ path: path.join(SERVER, ".env") });

const PORT = 5000 + 270 + Math.floor(Math.random() * 9);
const BASE = `http://127.0.0.1:${PORT}`;
const { initDb, execute, query, queryOne } = await import("../src/db.js");
const { signToken } = await import("../src/auth.js");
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
const EA = `u_rt_ea_${T}`, CEO = `u_rt_ceo_${T}`, CFO = `u_rt_cfo_${T}`, DEP = `u_rt_dep_${T}`, STAFF = `u_rt_st_${T}`;
const hdr = (id, json = true) => ({ Authorization: "Bearer " + signToken(id), ...(json ? { "Content-Type": "application/json" } : {}) });
const call = (id, m, url, body) => fetch(`${BASE}${url}`, { method: m, headers: hdr(id), body: body === undefined ? undefined : JSON.stringify(body) });
const j = async (r) => { try { return await r.json(); } catch { return {}; } };
const BOX = [{ page: 1, x: 10, y: 80, w: 25, h: 8 }];

const pdf = await (async () => { const d = await PDFDocument.create(); d.addPage([595, 842]); return Buffer.from(await d.save()); })();
const upload = (boardId, title, stageId, boxes) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
  if (boxes) fd.append("boxes", JSON.stringify(boxes));
  return fetch(`${BASE}/api/ea-flow/boards/${boardId}/documents`, { method: "POST", headers: hdr(EA, false), body: fd });
};
const signerOf = async (requestId) => (await queryOne(
  `SELECT sg.user_id FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?`, [requestId]))?.user_id;
const cardOf = async (boardId, docId) => ((await j(await call(EA, "GET", `/api/ea-flow/boards/${boardId}/documents`))).documents || []).find((x) => x.id === docId);
const routeOf = async (docId) => (await j(await call(EA, "GET", `/api/ea-flow/documents/${docId}/route`))).route || [];
const step = (route, stageId) => route.find((r) => r.stageId === stageId);

const cleanup = async () => {
  await execute("DELETE FROM ea_boards WHERE owner_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM requests WHERE requestor_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM users WHERE id IN (?,?,?,?,?)", [EA, CEO, CFO, DEP, STAFF]).catch(() => {});
};

let api = null;
try {
  await cleanup();
  const hash = bcrypt.hashSync("x", 4);
  for (const [id, role, name] of [[EA, "executive_assistant", "Route Assistant"], [CEO, "executive", "Route CEO"], [CFO, "executive", "Route CFO"], [DEP, "executive", "Route Deputy"], [STAFF, "requestor", "Route Staff"]]) {
    await execute("INSERT INTO users (id,email,password_hash,name,role,team_id,created_at,active,org_id) VALUES (?,?,?,?,?,NULL,?,1,'hqhb')",
      [id, `${id}@rt.test`, hash, name, role, now]);
  }
  api = startApi(PORT, { ORG_SLUG: "hqhb" });
  await waitFor(BASE, api);

  // Received (hold) → Finance (CFO signs) → Legal (CEO reads, CC) → CEO signs
  const board = (await j(await call(EA, "POST", "/api/ea-flow/boards", { name: `Route ${T}` }))).board;
  const addStage = async (body) => (await j(await call(EA, "POST", `/api/ea-flow/boards/${board.id}/stages`, body))).stage;
  const RECV = await addStage({ name: "Received", kind: "plain" });
  const FIN = await addStage({ name: "Finance", kind: "signature", signerId: CFO });
  const LEGAL = await addStage({ name: "Legal", kind: "cc", ccUserIds: [CEO] });
  const TOP = await addStage({ name: "CEO", kind: "signature", signerId: CEO });
  // Every signatory needs a box before a card is sent on (owner, 2026-12-24), so
  // papers that travel get the CEO's box up front.
  const ready = async (resp) => { const d = (await j(resp)).document; if (d) await call(EA, "PUT", `/api/ea-flow/documents/${d.id}/planned-boxes`, { boxesByStage: { [TOP.id]: BOX } }); return d; };

  // ---------- Task 2: reading the route ----------
  const A = (await j(await upload(board.id, "Paper A", RECV.id))).document;
  const rA = await routeOf(A.id);
  ck(rA.length === 4 && rA.map((r) => r.stageId).join() === [RECV.id, FIN.id, LEGAL.id, TOP.id].join(), "the route lists every stage in board order");
  ck(step(rA, RECV.id).state === "current" && step(rA, FIN.id).state === "ahead", "states: current, then ahead");
  ck(step(rA, FIN.id).action === "sign" && step(rA, FIN.id).person?.id === CFO && step(rA, FIN.id).changed === false, "defaults come from the stage");
  ck(step(rA, LEGAL.id).action === "inform" && step(rA, LEGAL.id).people.map((p) => p.id).join() === CEO, "a CC stage lists its people");
  ck(step(rA, RECV.id).action === "hold" && step(rA, RECV.id).defaultAction === "hold", "a plain stage is a holding step");
  const cA = await cardOf(board.id, A.id);
  ck(cA?.route?.length === 4 && cA?.next?.stageId === FIN.id && cA?.next?.action === "sign", "the card carries its route and what is next");
  const other = await call(EA, "GET", `/api/ea-flow/documents/nope_${T}/route`);
  ck(other.status === 404, `an unknown document answers 404 (got ${other.status})`);

  // ---------- Task 3: changing the route ----------
  const put = (docId, stages) => call(EA, "PUT", `/api/ea-flow/documents/${docId}/route`, { stages });
  let r = await put(A.id, [{ stageId: FIN.id, action: "concern", personId: CFO }]);
  let b = await j(r);
  ck(r.status === 200 && step(b.document?.route || [], FIN.id)?.action === "concern" && step(b.document.route, FIN.id).changed, "Finance set to Concern for Paper A");
  ck((await queryOne("SELECT stage_kind, signer_id FROM ea_stages WHERE id = ?", [FIN.id])).stage_kind === "signature", "the board's stage is untouched");

  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: STAFF }]);
  ck(r.status === 400, `a non-Executive cannot be named (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "sign" }]);
  ck(r.status === 400, `Sign needs a person (got ${r.status})`);
  r = await put(A.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [] }]);
  ck(r.status === 400, `For information needs at least one person (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "dance", personId: CEO }]);
  ck(r.status === 400, `an unknown action is refused (got ${r.status})`);
  r = await put(A.id, [{ stageId: RECV.id, action: "skip" }]);
  ck(r.status === 409, `the stage the card is on is locked (got ${r.status})`);

  r = await put(A.id, [{ stageId: TOP.id, action: "skip" }]);
  b = await j(r);
  ck(r.status === 400 && b.error === `"CEO" is the last stage — a document must finish there, so it cannot be skipped`,
    `the last stage cannot be skipped (got ${r.status})`);

  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: CEO }]);
  ck(r.status === 200 && !(await queryOne("SELECT 1 x FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [A.id, TOP.id])),
    "a choice equal to the stage's own setting is not stored");
  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: DEP }]);
  ck(r.status === 200 && step((await j(r)).document.route, TOP.id).person?.id === DEP, "the person can be swapped for another Executive");

  r = await put(A.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [""] }]);
  ck(r.status === 400, `blank people ids do not count as a person (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: DEP }, { stageId: TOP.id, action: "skip" }]);
  ck(r.status === 400, `the same stage twice in one request is refused (got ${r.status})`);
  const PASSED = await ready(await upload(board.id, "Paper passed", RECV.id));
  const moved = await call(EA, "POST", `/api/ea-flow/documents/${PASSED.id}/move`, { toStageId: FIN.id, boxes: BOX });
  r = await put(PASSED.id, [{ stageId: RECV.id, action: "skip" }]);
  ck(moved.status === 200 && r.status === 409, `a passed stage is locked (move ${moved.status}, put ${r.status})`);

  const reset = await j(await call(EA, "DELETE", `/api/ea-flow/documents/${A.id}/route`));
  ck(reset.document?.route?.every((x) => !x.changed), "reset returns every stage ahead to the board's setting");
  // ---------- Task 4: the route is what happens ----------
  // A refused setup would leave the checks after it proving nothing.
  const setUp = async (docId, stages) => {
    const res = await put(docId, stages);
    ck(res.status === 200, `route set up: ${stages.map((x) => x.action).join(", ")} (got ${res.status})`);
  };
  // Two papers on the same board; only B is changed.
  const B = await ready(await upload(board.id, "Paper B", RECV.id));
  const C = await ready(await upload(board.id, "Paper C", RECV.id));
  await setUp(B.id, [{ stageId: FIN.id, action: "concern", personId: CFO }]);

  r = await call(EA, "POST", `/api/ea-flow/documents/${B.id}/move`, { toStageId: FIN.id });
  ck(r.status === 200, `B moves to Finance without any signature box (got ${r.status})`);
  ck(!(await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [B.id])).request_id, "B raised no signing request");
  ck(!!(await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ?", [B.id, FIN.id, CFO])), "the CFO is asked for their concern");
  r = await call(EA, "POST", `/api/ea-flow/documents/${B.id}/move`, { toStageId: LEGAL.id });
  ck(r.status === 409, `B waits at Finance until the concern is given (got ${r.status})`);

  r = await call(EA, "POST", `/api/ea-flow/documents/${C.id}/move`, { toStageId: FIN.id, boxes: BOX });
  const cReq = (await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [C.id])).request_id;
  ck(r.status === 200 && !!cReq && (await signerOf(cReq)) === CFO, "C, unchanged, still raises a signing request to the CFO");

  // Skip + swap: D skips Legal and has the Deputy sign instead of the CEO.
  const D = await ready(await upload(board.id, "Paper D", RECV.id));
  await setUp(D.id, [{ stageId: FIN.id, action: "skip" }, { stageId: LEGAL.id, action: "skip" }, { stageId: TOP.id, action: "sign", personId: DEP }]);
  const cD = await cardOf(board.id, D.id);
  ck(cD.next?.stageId === TOP.id && cD.next?.person?.id === DEP, "next jumps the skipped stages and names the Deputy");
  r = await call(EA, "POST", `/api/ea-flow/documents/${D.id}/move`, { toStageId: TOP.id, boxes: BOX });
  const dReq = (await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [D.id])).request_id;
  ck(r.status === 200 && (await signerOf(dReq)) === DEP, "the Deputy, not the CEO, is asked to sign");
  const mv = await queryOne("SELECT skipped_stage_ids FROM ea_movements WHERE document_id = ? AND to_stage_id = ?", [D.id, TOP.id]);
  ck(JSON.parse(mv.skipped_stage_ids || "[]").sort().join() === [FIN.id, LEGAL.id].sort().join(), "both jumped stages are recorded as skipped");
  ck(!(await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ?", [D.id, LEGAL.id])), "nobody at Legal was told");

  // For information to two people other than the stage's usual reader.
  const F = await ready(await upload(board.id, "Paper F", RECV.id));
  await setUp(F.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [CFO, DEP] }]);
  await setUp(F.id, [{ stageId: FIN.id, action: "skip" }]);
  r = await call(EA, "POST", `/api/ea-flow/documents/${F.id}/move`, { toStageId: LEGAL.id });
  const told = await query("SELECT user_id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? ORDER BY user_id", [F.id, LEGAL.id]);
  ck(r.status === 200 && told.map((x) => x.user_id).sort().join() === [CFO, DEP].sort().join(), "both chosen people are shown it — not the stage's usual CEO");
  r = await call(EA, "POST", `/api/ea-flow/documents/${F.id}/move`, { toStageId: TOP.id, boxes: BOX });
  ck(r.status === 200, `information never holds the card (got ${r.status})`);

  // A reminder reaches the readers a route named, on a stage that is not CC on the board.
  const M = await ready(await upload(board.id, "Paper M", RECV.id));
  await setUp(M.id, [{ stageId: FIN.id, action: "inform", peopleIds: [DEP] }]);
  await call(EA, "POST", `/api/ea-flow/documents/${M.id}/move`, { toStageId: FIN.id });
  r = await call(EA, "POST", `/api/ea-flow/documents/${M.id}/cc-remind`);
  b = await j(r);
  ck(r.status === 200 && b.reminded === 1, `the reader this route named can be reminded (got ${r.status}, ${b.reminded})`);
  const rem = await queryOne("SELECT reminded_at, reminder_count FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ?", [M.id, FIN.id, DEP]);
  ck(!!rem?.reminded_at && Number(rem?.reminder_count) === 1, "…and is recorded as reminded");

  // Planning boxes follows the route and never edits the stage.
  const G = (await j(await upload(board.id, "Paper G", RECV.id))).document;
  await setUp(G.id, [{ stageId: LEGAL.id, action: "sign", personId: CFO }]);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${G.id}/planned-boxes`, { boxesByStage: { [LEGAL.id]: BOX } });
  ck(r.status === 200, `boxes can be planned for a stage this paper signs at (got ${r.status})`);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${G.id}/planned-boxes`, { boxesByStage: { [FIN.id]: BOX, [LEGAL.id]: BOX } });
  ck(r.status === 200, "and for Finance, which signs by default");
  const legalNow = await queryOne("SELECT stage_kind FROM ea_stages WHERE id = ?", [LEGAL.id]);
  ck(legalNow.stage_kind === "cc", "Legal is still a CC stage on the board");

  // Approve offers the next stage that is not skipped.
  const H = await ready(await upload(board.id, "Paper H", RECV.id));
  await setUp(H.id, [{ stageId: FIN.id, action: "skip" }]);
  const ap = await j(await call(EA, "POST", `/api/ea-flow/documents/${H.id}/approve`, {}));
  ck(ap.nextStage?.id === LEGAL.id, `approving offers Legal, not the skipped Finance (got ${ap.nextStage?.name})`);

  // The swapped person, not the stage's usual one, is who the card waits for.
  const N = await ready(await upload(board.id, "Paper N", RECV.id));
  await setUp(N.id, [{ stageId: FIN.id, action: "concern", personId: DEP }]);
  r = await call(EA, "POST", `/api/ea-flow/documents/${N.id}/move`, { toStageId: FIN.id });
  const asked = await query("SELECT user_id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ?", [N.id, FIN.id]);
  ck(r.status === 200 && asked.map((x) => x.user_id).join() === DEP, "the Deputy is asked for concern, not the CFO");
  r = await call(EA, "POST", `/api/ea-flow/documents/${N.id}/move`, { toStageId: LEGAL.id });
  ck(r.status === 409, `N waits for the Deputy (got ${r.status})`);
  const apN = await j(await call(EA, "POST", `/api/ea-flow/documents/${N.id}/approve`, {}));
  ck(apN.heldBy === "Route Deputy", `approving says who still holds the card (got ${apN.heldBy})`);
  r = await call(DEP, "POST", `/api/ea-cc/${N.id}/signoff`, {});
  ck(r.status === 200, `the Deputy gives concern (got ${r.status})`);
  // The card moves on by itself once the concern is given (owner, 2026-12-24).
  const nAt = (await queryOne("SELECT stage_id FROM ea_documents WHERE id = ?", [N.id]))?.stage_id;
  ck(nAt === LEGAL.id, `then N moves on by itself (now at ${nAt === LEGAL.id ? "Legal" : nAt})`);

  // Dragged ONTO a skipped stage: it asks nobody and holds nothing.
  const Q = await ready(await upload(board.id, "Paper Q", RECV.id));
  await setUp(Q.id, [{ stageId: LEGAL.id, action: "skip" }]);
  r = await call(EA, "POST", `/api/ea-flow/documents/${Q.id}/move`, { toStageId: LEGAL.id });
  ck(r.status === 200, `a card can be put on a skipped stage (got ${r.status})`);
  ck(!(await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ?", [Q.id, LEGAL.id])), "…and nobody there is told");
  r = await call(EA, "POST", `/api/ea-flow/documents/${Q.id}/move`, { toStageId: TOP.id, boxes: BOX });
  ck(r.status === 200, `…and it is not held there (got ${r.status})`);

  // A stage that stops signing loses the boxes planned for it.
  const S = (await j(await upload(board.id, "Paper S", RECV.id))).document;
  r = await call(EA, "PUT", `/api/ea-flow/documents/${S.id}/planned-boxes`, { boxesByStage: { [FIN.id]: BOX, [TOP.id]: BOX } });
  ck(r.status === 200, `S has boxes planned at two stages (got ${r.status})`);
  await setUp(S.id, [{ stageId: FIN.id, action: "concern", personId: CFO }]);
  const left = JSON.parse((await queryOne("SELECT planned_boxes_json j FROM ea_documents WHERE id = ?", [S.id])).j || "{}");
  ck(Object.keys(left).join() === TOP.id, "only the stage that still signs keeps its boxes");
  // Reset puts a stage back to the board's setting, and its boxes follow.
  const R = (await j(await upload(board.id, "Paper R", RECV.id))).document;
  await setUp(R.id, [{ stageId: LEGAL.id, action: "sign", personId: CFO }]);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${R.id}/planned-boxes`, { boxesByStage: { [LEGAL.id]: BOX, [TOP.id]: BOX } });
  ck(r.status === 200, `R has boxes planned at a routed and a default signing stage (got ${r.status})`);
  r = await call(EA, "DELETE", `/api/ea-flow/documents/${R.id}/route`);
  const kept = JSON.parse((await queryOne("SELECT planned_boxes_json j FROM ea_documents WHERE id = ?", [R.id])).j || "{}");
  ck(r.status === 200 && Object.keys(kept).join() === TOP.id, "reset drops the CC stage's boxes and keeps the signing stage's");

  // The board list reads routes once for all cards; each card must still say
  // exactly what its own route says.
  const all = (await j(await call(EA, "GET", `/api/ea-flow/boards/${board.id}/documents`))).documents || [];
  const differ = [];
  for (const d of all) if (JSON.stringify(d.route) !== JSON.stringify(await routeOf(d.id))) differ.push(d.title);
  ck(all.length > 5 && !differ.length, `the board list and each card's own route agree (${all.length} cards, differ: ${differ.join() || "none"})`);

  // A skipped stage that becomes the last one drops the skip, or the card could
  // never complete.
  const short = (await j(await call(EA, "POST", "/api/ea-flow/boards", { name: `Short ${T}` }))).board;
  const plain = async (name) => (await j(await call(EA, "POST", `/api/ea-flow/boards/${short.id}/stages`, { name, kind: "plain" }))).stage;
  const s1 = await plain("One"), s2 = await plain("Two"), s3 = await plain("Three");
  const L = (await j(await upload(short.id, "Paper L", s1.id))).document;
  await setUp(L.id, [{ stageId: s2.id, action: "skip" }]);
  r = await call(EA, "DELETE", `/api/ea-flow/stages/${s3.id}`);
  const skipLeft = await queryOne("SELECT 1 x FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [L.id, s2.id]);
  const cL = await cardOf(short.id, L.id);
  ck(r.status === 200 && !skipLeft && cL?.next?.stageId === s2.id, `a skipped stage that becomes last drops the skip (got ${r.status}, next ${cL?.next?.stageName})`);
  const done = await j(await call(EA, "POST", `/api/ea-flow/documents/${L.id}/move`, { toStageId: s2.id }));
  ck(!!done.document?.completedAt, "…and the card completes there");

  // ---------- Task 5: the executive's side ----------
  // B sits at Finance asking the CFO for concern (Task 4). The board stage is a
  // SIGNATURE stage, so this only works if the reader reads B's route.
  const list = (await j(await call(CFO, "GET", "/api/ea-cc"))).documents || [];
  const item = list.find((x) => x.id === B.id);
  ck(item?.asks === "review" && !item.signedOffAt, "the CFO's list shows B waiting for their concern");
  const so = await call(CFO, "POST", `/api/ea-cc/${B.id}/signoff`, {});
  ck(so.status === 200 && (await j(so)).stamped === false, "the CFO gives concern; nothing is stamped");
  const bAt = (await queryOne("SELECT stage_id FROM ea_documents WHERE id = ?", [B.id]))?.stage_id;
  ck(bAt === LEGAL.id, `with the concern given, B moves on by itself (now at ${bAt === LEGAL.id ? "Legal" : bAt})`);
  // The CFO had several emails in Task 4 (C's signing request, F's information
  // copy), so look for the one about Paper B. With no SendGrid key the app
  // still logs every email to the emails table.
  const mail = await queryOne("SELECT subject FROM emails WHERE to_email = ? AND template = 'ea_cc_notice' AND subject LIKE ? ORDER BY sent_at DESC LIMIT 1",
    [`${CFO}@rt.test`, "%Paper B%"]);
  ck(/concern/i.test(mail?.subject || ""), `the email about Paper B asks for their concern (${mail?.subject})`);
} finally {
  api?.kill();
  await cleanup();
}

for (const p of pass) console.log("PASS  " + p);
for (const f of fail) console.log("FAIL  " + f);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
