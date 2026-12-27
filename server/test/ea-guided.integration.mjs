// The guided "Add a paper" (owner, 2026-12-27): the file goes up WITH its own
// path and every signature box, so it is all settled before anybody is asked.
// And the document says who a step is waiting for and where it has really been.
//
//   node test/ea-guided.integration.mjs      (from server/, MySQL running)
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

const PORT = 5000 + 310 + Math.floor(Math.random() * 9);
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
const EA = `u_gd_ea_${T}`, CEO = `u_gd_ceo_${T}`, CFO = `u_gd_cfo_${T}`, DEP = `u_gd_dep_${T}`, STAFF = `u_gd_st_${T}`;
const hdr = (id, json = true) => ({ Authorization: "Bearer " + signToken(id), ...(json ? { "Content-Type": "application/json" } : {}) });
const call = (id, m, url, body) => fetch(`${BASE}${url}`, { method: m, headers: hdr(id), body: body === undefined ? undefined : JSON.stringify(body) });
const j = async (r) => { try { return await r.json(); } catch { return {}; } };
const BOX = [{ page: 1, x: 10, y: 80, w: 25, h: 8 }];

const pdf = await (async () => { const d = await PDFDocument.create(); d.addPage([595, 842]); return Buffer.from(await d.save()); })();
// The whole of "Add a paper" in one request.
const add = async (boardId, title, { stageId, route, plannedBoxes } = {}) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
  if (route) fd.append("route", typeof route === "string" ? route : JSON.stringify(route));
  if (plannedBoxes) fd.append("plannedBoxes", JSON.stringify(plannedBoxes));
  const r = await fetch(`${BASE}/api/ea-flow/boards/${boardId}/documents`, { method: "POST", headers: hdr(EA, false), body: fd });
  return { status: r.status, body: await j(r) };
};
const row = (id) => queryOne("SELECT * FROM ea_documents WHERE id = ?", [id]);
const count = async (boardId) => Number((await queryOne("SELECT COUNT(*) AS n FROM ea_documents WHERE board_id = ?", [boardId])).n);

const cleanup = async () => {
  await execute("DELETE FROM ea_boards WHERE owner_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM requests WHERE requestor_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM users WHERE id IN (?,?,?,?,?)", [EA, CEO, CFO, DEP, STAFF]).catch(() => {});
};

let api = null;
try {
  await cleanup();
  const hash = bcrypt.hashSync("x", 4);
  for (const [id, role, name] of [[EA, "executive_assistant", "Guide Assistant"], [CEO, "executive", "Guide CEO"], [CFO, "executive", "Guide CFO"], [DEP, "executive", "Guide Deputy"], [STAFF, "requestor", "Guide Staff"]]) {
    await execute("INSERT INTO users (id,email,password_hash,name,role,team_id,created_at,active,org_id) VALUES (?,?,?,?,?,NULL,?,1,'hqhb')",
      [id, `${id}@gd.test`, hash, name, role, now]);
  }
  api = startApi(PORT, { ORG_SLUG: "hqhb" });
  await waitFor(BASE, api);

  // Received → CFO signs → CEO signs → Deputy's concern → Done
  const board = (await j(await call(EA, "POST", "/api/ea-flow/boards", { name: `Guided ${T}` }))).board;
  const stage = async (body) => (await j(await call(EA, "POST", `/api/ea-flow/boards/${board.id}/stages`, body))).stage;
  const RECV = await stage({ name: "Received", kind: "plain" });
  const FIN = await stage({ name: "Finance", kind: "signature", signerId: CFO });
  const TOP = await stage({ name: "CEO", kind: "signature", signerId: CEO });
  const REV = await stage({ name: "Review", kind: "review", signerId: DEP });
  const DONE = await stage({ name: "Done", kind: "plain" });
  ck([RECV, FIN, TOP, REV, DONE].every((s) => s?.id), "the flow is built");
  const move = (id, toStageId) => call(EA, "POST", `/api/ea-flow/documents/${id}/move`, { toStageId });

  // ---------- a paper arrives with its path and its boxes ----------
  // For this paper the CEO only reads, and the Deputy signs instead of giving concern.
  let r = await add(board.id, "Paper A", {
    stageId: RECV.id,
    route: [{ stageId: TOP.id, action: "inform", peopleIds: [CEO] }, { stageId: REV.id, action: "sign", personId: DEP }],
    plannedBoxes: { [FIN.id]: BOX, [REV.id]: BOX },
  });
  const A = r.body.document;
  ck(r.status === 200 && A?.stageId === RECV.id, `added with its path and boxes, waiting at Received (${r.status} ${r.body.error || ""})`);
  const at = (d, id) => d.route.find((x) => x.stageId === id);
  ck(at(A, TOP.id)?.action === "inform" && at(A, TOP.id).people[0]?.id === CEO && at(A, TOP.id).changed, "the CEO reads this paper instead of signing it");
  ck(at(A, REV.id)?.action === "sign" && at(A, REV.id).person?.id === DEP, "the Deputy signs this paper instead of giving concern");
  ck(A.plannedBoxes?.[FIN.id]?.length === 1 && A.plannedBoxes?.[REV.id]?.length === 1 && !A.plannedBoxes?.[TOP.id], "both signatories have their box, the reader has none");
  ck(A.next?.stageId === FIN.id && A.visited?.[RECV.id] > 0 && !A.visited?.[FIN.id], "it knows what comes next and where it has been");
  ck(!(await row(A.id)).request_id, "nobody has been asked yet");
  const boardStage = (await j(await call(EA, "GET", "/api/ea-flow/boards"))).boards.find((x) => x.id === board.id).stages.find((s) => s.id === TOP.id);
  ck(boardStage.kind === "signature", "the flow's own step is untouched");

  // Send: one move, and from there it travels by itself along ITS path.
  r = await move(A.id, FIN.id);
  let b = await j(r);
  ck(r.status === 200 && b.document?.waitingForSignature && (await row(A.id)).request_id, `sent to Finance with no further question (${r.status} ${b.error || ""})`);
  await execute("UPDATE requests SET status = 'approved', finalized_at = ? WHERE id = ?", [Date.now(), (await row(A.id)).request_id]);
  b = await advanceIfDone(A.id);
  ck(b?.moved === TOP.id, "signed: it moves on to the CEO by itself");
  const told = await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ? AND source = 'stage'", [A.id, TOP.id, CEO]);
  ck(!!told && (await row(A.id)).request_id && !(await queryOne("SELECT id FROM ea_movements WHERE document_id = ? AND to_stage_id = ? AND request_id IS NOT NULL", [A.id, TOP.id])),
    "the CEO is shown it to read — no signature is raised there");
  await execute("UPDATE ea_cc_notices SET viewed_at = ? WHERE document_id = ? AND stage_id = ?", [Date.now(), A.id, TOP.id]);
  b = await advanceIfDone(A.id);
  ck(b?.moved === REV.id, "read: it moves on to the Deputy");
  const revReq = await queryOne("SELECT request_id FROM ea_movements WHERE document_id = ? AND to_stage_id = ? ORDER BY moved_at DESC LIMIT 1", [A.id, REV.id]);
  const signer = revReq?.request_id && await queryOne(
    "SELECT sg.user_id FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?", [revReq.request_id]);
  ck(signer?.user_id === DEP, "the Deputy is asked to SIGN, with the box placed at the start");

  // ---------- starting at a step that asks someone ----------
  r = await add(board.id, "Paper B", { stageId: FIN.id, plannedBoxes: { [FIN.id]: BOX, [TOP.id]: BOX } });
  const B = r.body.document;
  ck(r.status === 200 && B?.stageId === FIN.id && B.waitingForSignature, `filed at Finance with every box: the CFO is asked at once (${r.status} ${r.body.error || ""})`);
  ck(B.visited?.[FIN.id] > 0 && !B.visited?.[RECV.id], "Received was never visited, and the paper says so");

  // The first step itself can be changed for a paper that is only now arriving.
  r = await add(board.id, "Paper C", { stageId: RECV.id, route: [{ stageId: RECV.id, action: "concern", personId: DEP }], plannedBoxes: { [FIN.id]: BOX, [TOP.id]: BOX } });
  const C = r.body.document;
  ck(r.status === 200 && C?.holder?.name === "Guide Deputy" && C.holder.asks === "concern" && C.holder.signedOffAt === null,
    `the first step can ask someone, and the paper says who it is waiting for (${r.status} ${r.body.error || ""})`);
  r = await call(DEP, "POST", `/api/ea-cc/${C.id}/signoff`, {});
  b = await j(r);
  ck(r.status === 200 && b.movedTo === "Finance", `their concern moves it on to Finance (${r.status} ${b.movedTo})`);

  // ---------- refusals leave nothing behind ----------
  const before = await count(board.id);
  r = await add(board.id, "Bad box", { stageId: RECV.id, plannedBoxes: { [REV.id]: BOX } });
  ck(r.status === 400 && /does not ask for a signature/.test(r.body.error || ""), `a box for a step that does not sign is refused (${r.status} ${r.body.error})`);
  r = await add(board.id, "Bad person", { stageId: RECV.id, route: [{ stageId: FIN.id, action: "sign", personId: STAFF }] });
  ck(r.status === 400 && /Executive Management/.test(r.body.error || ""), `only Executive Management can be named (${r.status} ${r.body.error})`);
  r = await add(board.id, "No signer", { stageId: RECV.id, route: [{ stageId: REV.id, action: "sign" }] });
  ck(r.status === 400 && /Choose who signs/.test(r.body.error || ""), `a signing step needs a person (${r.status} ${r.body.error})`);
  r = await add(board.id, "Skip last", { stageId: RECV.id, route: [{ stageId: DONE.id, action: "skip" }] });
  ck(r.status === 400 && /last stage/.test(r.body.error || ""), `the last step cannot be skipped (${r.status} ${r.body.error})`);
  r = await add(board.id, "Skipped start", { stageId: FIN.id, route: [{ stageId: FIN.id, action: "skip" }] });
  ck(r.status === 400 && /skips "Finance"/.test(r.body.error || ""), `a paper cannot start at a step it skips (${r.status} ${r.body.error})`);
  r = await add(board.id, "Missing box", { stageId: FIN.id, plannedBoxes: { [FIN.id]: BOX } });
  ck(r.status === 400 && /Guide CEO/.test(r.body.error || ""), `starting at a signature without every later box is refused, naming who (${r.status} ${r.body.error})`);
  r = await add(board.id, "Not a list", { stageId: RECV.id, route: "{\"a\":1}" });
  ck(r.status === 400, `a path that is not a list is refused (${r.status})`);
  r = await add(board.id, "Not JSON", { stageId: RECV.id, route: "[oops" });
  ck(r.status === 400, `an unreadable path is refused (${r.status})`);
  ck((await count(board.id)) === before, "no refused paper was left behind");
  ck(!(await query("SELECT r.document_id FROM ea_document_route r LEFT JOIN ea_documents d ON d.id = r.document_id WHERE d.id IS NULL")).length, "…nor any of its path");

  // ---------- without a path, nothing changes ----------
  r = await add(board.id, "Paper plain", { stageId: RECV.id });
  ck(r.status === 200 && r.body.document.route.every((x) => !x.changed) && !Object.keys(r.body.document.plannedBoxes).length, "an upload with no path behaves exactly as before");
  r = await move(r.body.document.id, FIN.id);
  b = await j(r);
  ck(r.status === 400 && /Signature boxes/.test(b.error || "") && /Guide CFO/.test(b.error || ""), `sending it without boxes is refused, pointing at Signature boxes (${r.status} ${b.error})`);

  // ---------- the route and box endpoints still work on their own ----------
  const D = (await add(board.id, "Paper D", { stageId: RECV.id })).body.document;
  r = await call(EA, "PUT", `/api/ea-flow/documents/${D.id}/route`, { stages: [{ stageId: TOP.id, action: "skip" }] });
  b = await j(r);
  ck(r.status === 200 && at(b.document, TOP.id).action === "skip" && b.document.next.stageId === FIN.id, `changing one step later still works (${r.status})`);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${D.id}/route`, { stages: [{ stageId: RECV.id, action: "sign", personId: CEO }] });
  ck(r.status === 409, `the step the paper is on is still locked once it exists (${r.status})`);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${D.id}/planned-boxes`, { boxesByStage: { [FIN.id]: BOX } });
  b = await j(r);
  ck(r.status === 200 && b.document.plannedBoxes[FIN.id]?.length === 1, `placing a box later still works (${r.status})`);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${D.id}/planned-boxes`, { boxesByStage: { [TOP.id]: BOX } });
  ck(r.status === 400, `a box for the step it now skips is refused (${r.status})`);

  // ---------- a restart with a "Gives concern" step in the flow ----------
  // Start-up used to narrow stage_kind to four kinds before widening it to
  // five; with a review stage present MySQL refused and the server never came
  // up. REV is such a stage, so a second server must start beside the first.
  const again = startApi(PORT + 20, { ORG_SLUG: "hqhb" });
  let up = false;
  try { await waitFor(`http://127.0.0.1:${PORT + 20}`, again); up = true; } catch { /* reported below */ }
  again.kill();
  ck(up, "the server starts with a concern step in a flow" + (up ? "" : " — " + again.log.split("\n").filter((l) => /stage_kind|Error/.test(l)).slice(0, 2).join(" | ")));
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
