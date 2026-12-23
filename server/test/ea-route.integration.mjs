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
const upload = (boardId, title, stageId) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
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

  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: CEO }]);
  ck(r.status === 200 && !(await queryOne("SELECT 1 x FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [A.id, TOP.id])),
    "a choice equal to the stage's own setting is not stored");
  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: DEP }]);
  ck(r.status === 200 && step((await j(r)).document.route, TOP.id).person?.id === DEP, "the person can be swapped for another Executive");

  r = await put(A.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [""] }]);
  ck(r.status === 400, `blank people ids do not count as a person (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: DEP }, { stageId: TOP.id, action: "skip" }]);
  ck(r.status === 400, `the same stage twice in one request is refused (got ${r.status})`);
  const D = (await j(await upload(board.id, "Paper D", RECV.id))).document;
  const moved = await call(EA, "POST", `/api/ea-flow/documents/${D.id}/move`, { toStageId: FIN.id, boxes: BOX });
  r = await put(D.id, [{ stageId: RECV.id, action: "skip" }]);
  ck(moved.status === 200 && r.status === 409, `a passed stage is locked (move ${moved.status}, put ${r.status})`);

  const reset = await j(await call(EA, "DELETE", `/api/ea-flow/documents/${A.id}/route`));
  ck(reset.document?.route?.every((x) => !x.changed), "reset returns every stage ahead to the board's setting");
  // ---------- Task 4 checks go here ----------
  // ---------- Task 5 checks go here ----------
} finally {
  api?.kill();
  await cleanup();
}

for (const p of pass) console.log("PASS  " + p);
for (const f of fail) console.log("FAIL  " + f);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
