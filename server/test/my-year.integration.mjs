// My 2026: one person's own year.
//
//   node test/my-year.integration.mjs      (from server/, MySQL running)
//
// Verifies: sign-in is required; every figure matches rows made for the test;
// nobody else's documents leak in; undoing one's own approval is not a
// rejection; time to sign starts when the document reached the person; last
// year's documents are left out; it opens by itself once; WAQF does not have it.
// Praise: the right people, only their own place, gone once closed.
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { rankYear, shapeYear } from "../src/myYear.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)), SERVER = path.join(HERE, "..");
config({ path: path.join(SERVER, ".env") });
const PORT = 5300 + Math.floor(Math.random() * 80), BASE = `http://127.0.0.1:${PORT}`, WAQF = `http://127.0.0.1:${PORT + 100}`;
const { initDb, execute } = await import("../src/db.js");
const { signToken } = await import("../src/auth.js");
await initDb();
const startApi = (port, slug) => { const c = spawn(process.execPath, ["src/index.js"], { cwd: SERVER, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PORT: String(port), ORG_SLUG: slug, SENDGRID_API_KEY: "", STORAGE_BUCKET: "" } }); c.log = ""; c.stdout.on("data", d => (c.log += d)); c.stderr.on("data", d => (c.log += d)); return c; };
const waitFor = async (b, c) => { for (let i = 0; i < 180; i++) { try { if ((await fetch(`${b}/api/health`)).ok) return; } catch {} await new Promise(r => setTimeout(r, 300)); } console.log(c.log); throw new Error("API did not start"); };
const pass = [], fail = [], ck = (ok, l) => (ok ? pass : fail).push(l), eq = (a, b, l) => ck(JSON.stringify(a) === JSON.stringify(b), `${l} (${JSON.stringify(a)})`);
const T = Date.now().toString(36), S = `u_my_s_${T}`, A = `u_my_a_${T}`, B = `u_my_b_${T}`, N = `u_my_n_${T}`, TEAM = `t_my_${T}`, U = [S, A, B, N];
const at = (d, h = 10) => Date.parse(`2026-${d}T${String(h).padStart(2, "0")}:00:00+05:30`), H = 3600000;
let k = 0;
const doc = async (o) => { const id = `r_my_${T}_${k++}`; await execute(`INSERT INTO requests (id, requestor_id, file_name, file_path, file_type, target_team_id, marker_json, note, status, created_at, approver_id, approved_at, rejected_at, reject_reason, org_id) VALUES (?,?,'x.pdf','x.pdf','pdf',NULL,'{}','',?,?,?,?,?,?,'hqhb')`, [id, o.by || S, o.status, o.made, o.approver || null, o.approved || null, o.rejected || null, o.reason || null]); return id; };
const route = async (id, signers) => { const st = `st_${id}`; await execute("INSERT INTO request_steps (id, request_id, step_order, team_id, status, created_at) VALUES (?,?,1,NULL,'done',?)", [st, id, at("07-01")]); let i = 0; for (const [u, t] of signers) await execute("INSERT INTO request_step_signers (id, step_id, signer_order, user_id, marker_x, marker_y, marker_w, marker_h, status, signed_at) VALUES (?,?,?,?,0,0,1,1,?,?)", [`${st}_${i}`, st, ++i, u, t ? "signed" : "pending", t || null]); };
const cleanup = async () => { const q = U.map(() => "?").join(); await execute(`DELETE FROM requests WHERE requestor_id IN (${q})`, U); await execute(`DELETE FROM feature_views WHERE user_id IN (${q})`, U); await execute(`DELETE FROM users WHERE id IN (${q})`, U); await execute("DELETE FROM teams WHERE id = ?", [TEAM]); };
const get = async (b, u) => (await fetch(`${b}/api/my-year`, { headers: { Authorization: "Bearer " + signToken(u) } })).json();
let api, waqf;
try {
  await execute("INSERT INTO teams (id, name, org_id) VALUES (?,?,'hqhb')", [TEAM, "My Year Team " + T]).catch(async () => execute("INSERT INTO teams (id, name, created_at) VALUES (?,?,?)", [TEAM, "My Year Team " + T, Date.now()]));
  for (const [u, r] of [[S, "requestor"], [A, "approver"], [B, "approver"], [N, "requestor"]]) await execute("INSERT INTO users (id, email, password_hash, name, role, team_id, created_at, active, org_id) VALUES (?,?,'x',?,?,?,?,1,'hqhb')", [u, `${u}@my.test`, "MY " + u, r, u === S ? TEAM : null, at("05-01")]);
  // 4 signed by A alone: 2 h, 2 h, 30 h, 100 h
  for (const h of [2, 2, 30, 100]) { const id = await doc({ status: "approved", made: at("08-03"), approver: A, approved: at("08-03") + h * H }); await route(id, [[A, at("08-03") + h * H]]); }
  // A took 90 h, then B signed 3 h after it reached them: quick for B, slow for the sender
  const two = await doc({ status: "approved", made: at("09-07"), approver: B, approved: at("09-07") + 93 * H }); await route(two, [[A, at("09-07") + 90 * H], [B, at("09-07") + 93 * H]]);
  await doc({ status: "approved", made: at("10-01"), approver: B, approved: at("10-01") + H });                                  // no route rows: single approver
  await doc({ status: "rejected", made: at("10-02"), approver: B, rejected: at("10-03"), reason: "No budget" });
  await doc({ status: "rejected", made: at("10-02"), approver: B, approved: at("10-02"), rejected: at("10-02", 11), reason: "Withdrawn within 1h window" });
  const back = await doc({ status: "changes_requested", made: at("11-05") }); await route(back, [[B, null]]);
  await execute("INSERT INTO request_recommendations (id, request_id, round, requested_by, requested_at, recommendation) VALUES (?,?,1,?,?,'fix')", [`rr_${T}`, back, B, at("11-06")]);
  await doc({ status: "withdrawn", made: at("11-07") }); await doc({ status: "pending", made: at("12-01") });
  await doc({ status: "approved", made: Date.parse("2025-12-31T23:00:00+05:30"), approver: B, approved: Date.parse("2025-12-31T23:30:00+05:30") });   // last year

  api = startApi(PORT, "hqhb"); await waitFor(BASE, api);          // one at a time: both run the start-up migrations
  waqf = startApi(PORT + 100, "waqf"); await waitFor(WAQF, waqf);
  ck((await fetch(`${BASE}/api/my-year`)).status === 401, "sign-in required");
  let d = await get(BASE, S);
  eq([d.mode, d.total, d.sent, d.signed], ["send", 11, 11, 0], "the sender: 11 sent, last year's left out");
  eq(d.outcome, [["signed", 6], ["withdrawn", 1], ["rejected", 2], ["returned", 1], ["waiting", 1]], "what happened to them");
  eq(d.months, [0, 0, 0, 0, 0, 0, 0, 4, 1, 3, 2, 1], "by month, Indian time"); eq(d.speed, [3, 1, 2], "how quickly they were signed");
  eq(d.usual, 16 * H, "the usual wait is the middle one"); eq(Object.fromEntries(Object.entries(d.days).sort()), { "08-03": 4, "09-07": 1, "10-01": 1, "10-02": 2, "11-05": 1, "11-07": 1, "12-01": 1 }, "day by day");
  eq(d.people, [["MY " + A, 4], ["MY " + B, 2]], "who gave the last signature");
  ck(d.show === true && d.id === "my-2026", "opens by itself the first time");
  d = await get(BASE, A); eq([d.mode, d.total, d.signed], ["sign", 5, 5], "first signer: their five only"); eq(d.speed, [2, 1, 2], "first signer's own speed"); eq(d.people, [["My Year Team " + T, 5]], "who they signed for");
  d = await get(BASE, B); eq(d.outcome, [["signed", 2], ["returned", 1], ["rejected", 1]], "undoing an approval is not a rejection"); eq(d.speed, [2, 0, 0], "second signer's time starts when it reached them");
  d = await get(BASE, N); ck(d.available === false && !d.show, "no documents: no story");
  await fetch(`${BASE}/api/whats-new/seen`, { method: "POST", headers: { Authorization: "Bearer " + signToken(S), "Content-Type": "application/json" }, body: JSON.stringify({ id: "my-2026" }) });
  d = await get(BASE, S); ck(d.show === false && d.available === true, "after watching or skipping it stays in the menu only"); ck((await get(BASE, A)).show === true, "one person skipping does not affect another");
  ck((await get(WAQF, S)).available === false, "not on WAQF");
  const mix = shapeYear({ userId: "me", year: 2026, sent: [1, 2, 3, 4].map(i => ({ id: "s" + i, status: "pending", created_at: at("08-01") })), signed: [1, 2, 3, 4].map(i => ({ request_id: i === 4 ? "s4" : "d" + i, requestor_id: i === 4 ? "me" : "x", team_name: "T", signed_at: at("09-01"), started_at: at("09-01") - H })), });
  eq([mix.mode, mix.total, mix.outcome], ["both", 7, [["signed", 4], ["sent", 3]]], "both: a document sent and signed by the same person counts once");
  // ---- praise ----
  const sg = (who, n, h, by = "x") => Array.from({ length: n }, (_, i) => ({ signer: who, request_id: who + i, requestor_id: by, signed_at: at("09-01") + h * H, started_at: at("09-01") }));
  const people = [...sg("a", 60, 9), ...sg("b", 50, 1), ...sg("c", 40, 5), ...sg("d", 40, 7), ...sg("e", 30, 2), ...sg("f", 21, 3), ...sg("few", 19, 0.1)];
  const r = rankYear({ signed: people, sent: [{ id: "a", n: 25 }] });
  eq([r.get("a"), r.get("b")], [[{ kind: "signed", rank: 1, value: 60 }], [{ kind: "quick", rank: 1, value: H }, { kind: "signed", rank: 2, value: 50 }]], "most signed, quickest, and the best place first");
  eq([r.get("c")[0].rank, r.get("d")[0].rank, r.get("e"), r.get("f")], [3, 3, [{ kind: "quick", rank: 2, value: 2 * H }], [{ kind: "quick", rank: 3, value: 3 * H }]], "equal figures share a place; three places each");
  ck(!r.has("few"), "too few documents: no praise"); ck(!r.get("a").some(x => x.kind === "sent"), "nobody to compare with: no praise");
  eq([...rankYear({ signed: [...sg("a", 60, 1), ...sg("b", 50, 2), ...sg("c", 40, 3)] }).keys()], ["a"], "three people compared: only the first is praised");
  eq(rankYear({ signed: [...sg("a", 30, 5), ...sg("a", 30, 5), ...sg("b", 25, 5, "b"), ...sg("c", 20, 6)] }).get("a"), [{ kind: "signed", rank: 1, value: 30 }, { kind: "quick", rank: 1, value: 5 * H }], "a document signed twice counts once; signing one's own is not timed");
  const praise = async (b, u) => (await fetch(`${b}/api/my-year/praise`, { headers: { Authorization: "Bearer " + signToken(u) } })).json();
  ck((await fetch(`${BASE}/api/my-year/praise`)).status === 401, "praise: sign-in required");
  eq((await praise(BASE, S)).awards, [], "praise: a few documents earn none"); eq(await praise(WAQF, S), { awards: [] }, "praise: not on WAQF");
} catch (e) { fail.push("stopped early: " + (e?.stack || e)); } finally {
  for (const p of pass) console.log("  PASS  " + p); for (const f of fail) console.log("  FAIL  " + f);
  await cleanup().catch(e => console.log("cleanup", e.message)); api?.kill(); waqf?.kill();
  console.log(`\n  ${pass.length} passed, ${fail.length} failed\n`); process.exit(fail.length ? 1 : 0);
}
