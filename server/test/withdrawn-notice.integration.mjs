// A requestor withdraws a document: every approver it was WAITING with is told —
// in the app and by email — and nobody else is. Runs as HQHB and as WAQF.
//
// Needs MySQL (server/.env or DB_* in the environment). Starts its own servers
// with SendGrid blank, so the emails are logged (not delivered) and read back
// from the emails table.
//
// Usage (from the repo root): node server/test/withdrawn-notice.integration.mjs
import { config } from "dotenv";
config({ path: "server/.env" });
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const TS = Date.now();
const tag = TS.toString(36);

let fail = 0, pass = 0;
const check = (n, c, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && extra ? "  — " + extra : ""}`); c ? pass++ : fail++; };
const tokenFor = (id) => jwt.sign({ sub: id }, JWT_SECRET, { expiresIn: "1h" });

async function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(port), CLIENT_ORIGIN: "http://localhost:5173", SENDGRID_API_KEY: "", STORAGE_BUCKET: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return { base, child }; } catch { /* not up yet */ }
    if (child.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error(`server on ${port} did not start:\n${log.slice(-2000)}`);
}

const db = await mysql.createConnection({ host: process.env.DB_HOST || "localhost", port: +(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root", password: process.env.DB_PASSWORD || "", database: process.env.DB_NAME || "signflow" });

const users = [], teams = [], requests = [];
const mkUser = async (key, org, name) => {
  const id = `u_wd${key}_${tag}`;
  await db.execute("INSERT INTO users (id, email, password_hash, name, role, created_at, org_id, email_notifications, active) VALUES (?, ?, 'x', ?, 'approver', ?, ?, 1, 1)",
    [id, `wd-${key}-${tag}@example.test`, name, TS, org]);
  users.push(id);
  return { id, email: `wd-${key}-${tag}@example.test` };
};
const mkTeam = async (key, org) => {
  const id = `t_wd${key}_${tag}`;
  await db.execute("INSERT INTO teams (id, name, created_at, org_id) VALUES (?, ?, ?, ?)", [id, `WD ${key} ${tag}`, TS, org]);
  teams.push(id);
  return id;
};
const mkRequest = async (key, { requestor, team = null, confidential = 0, status = "pending", org }) => {
  const id = `req_wd${key}_${tag}`;
  await db.execute(
    `INSERT INTO requests (id, requestor_id, file_name, file_path, file_type, target_team_id, marker_json, status, created_at, confidential, org_id)
     VALUES (?, ?, ?, 'none.pdf', 'pdf', ?, '{}', ?, ?, ?, ?)`,
    [id, requestor, `Withdraw test ${key} ${tag}.pdf`, team, status, TS, confidential, org]);
  requests.push(id);
  return id;
};
const step = async (reqId, order, teamId, status, signers) => {
  const id = `st_wd${order}_${reqId}`.slice(0, 64);
  await db.execute("INSERT INTO request_steps (id, request_id, step_order, team_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)", [id, reqId, order, teamId, status, TS]);
  let i = 0;
  for (const [userId, sStatus] of signers) {
    await db.execute(
      `INSERT INTO request_step_signers (id, step_id, signer_order, user_id, page, marker_x, marker_y, marker_w, marker_h, status)
       VALUES (?, ?, ?, ?, 1, 10, 10, 20, 5, ?)`, [`sg_wd${order}${i}_${reqId}`.slice(0, 64), id, i++, userId, sStatus]);
  }
};
const cancel = (base, reqId, as) => fetch(`${base}/api/requests/${reqId}/cancel`, { method: "POST", headers: { Authorization: `Bearer ${tokenFor(as)}` } });
const noticesFor = async (reqId) => (await db.query("SELECT user_id, type, title, body FROM notifications WHERE request_id = ? AND type = 'withdrawn'", [reqId]))[0];
const emailsTo = async (email) => (await db.query("SELECT subject, body, template FROM emails WHERE to_email = ? AND sent_at >= ?", [email, TS]))[0];
const settle = () => new Promise((r) => setTimeout(r, 600)); // notices go out after the answer

let srv;
try {
  for (const org of ["hqhb", "waqf"]) {
    srv = await startServer(6900 + (TS % 50) + (org === "waqf" ? 60 : 0), { ORG_SLUG: org });
    const k = org[0];

    // ---------- a request sent to a team ----------
    const requestor = await mkUser(`${k}req`, org, "WD Requestor");
    const holder = await mkUser(`${k}hod`, org, "WD Authority");
    const bystander = await mkUser(`${k}by`, org, "WD Bystander");
    const team = await mkTeam(`${k}hod`, org);
    await db.execute("INSERT INTO signing_authority (user_id, team_id) VALUES (?, ?), (?, ?)", [holder.id, team, requestor.id, team]);
    const r1 = await mkRequest(`${k}1`, { requestor: requestor.id, team, org });

    check(`${org}: someone else cannot withdraw it`, (await cancel(srv.base, r1, holder.id)).status === 403);
    const res = await cancel(srv.base, r1, requestor.id);
    check(`${org}: the requestor withdraws it`, res.status === 200 && (await res.json()).request?.status === "withdrawn");
    await settle();
    const n1 = await noticesFor(r1);
    check(`${org}: the team's approver gets an in-app notice`, n1.some((n) => n.user_id === holder.id && n.title === `Withdrawn: Withdraw test ${k}1 ${tag}.pdf`
      && /WD Requestor withdrew it/.test(n.body)), JSON.stringify(n1));
    check(`${org}: … and nobody else does (not the requestor, who also holds authority; not a bystander)`,
      n1.length === 1 && !n1.some((n) => n.user_id === requestor.id || n.user_id === bystander.id));
    const e1 = await emailsTo(holder.email);
    check(`${org}: the approver is emailed, naming the document, team and requestor`, e1.length === 1 && e1[0].template === "withdrawn"
      && e1[0].subject === `Withdrawn: Withdraw test ${k}1 ${tag}.pdf` && e1[0].body.includes(`WD ${k}hod ${tag}`)
      && e1[0].body.includes("WD Requestor") && e1[0].body.includes("Nothing is needed from you"), JSON.stringify(e1.map((x) => x.subject)));
    check(`${org}: the bystander gets no email`, (await emailsTo(bystander.email)).length === 0);
    check(`${org}: withdrawing it again is refused, and tells nobody twice`, (await cancel(srv.base, r1, requestor.id)).status === 400
      && (await settle(), (await noticesFor(r1)).length === 1));

    // ---------- a route: only the step it was waiting at ----------
    const s1 = await mkUser(`${k}s1`, org, "WD Signer One");
    const s1b = await mkUser(`${k}s1b`, org, "WD Signer One B");
    const s0 = await mkUser(`${k}s0`, org, "WD Signer Done");
    const s2 = await mkUser(`${k}s2`, org, "WD Signer Two");
    const r2 = await mkRequest(`${k}2`, { requestor: requestor.id, org });
    await step(r2, 1, team, "done", [[s0.id, "signed"]]);
    await step(r2, 2, team, "active", [[s1.id, "pending"], [s1b.id, "signed"]]);
    await step(r2, 3, team, "pending", [[s2.id, "pending"]]);
    await cancel(srv.base, r2, requestor.id);
    await settle();
    const n2 = (await noticesFor(r2)).map((n) => n.user_id);
    check(`${org}: route — the signer it was waiting with is told`, n2.includes(s1.id), JSON.stringify(n2));
    check(`${org}: route — not who already signed, nor a later step never told of it`, n2.length === 1
      && !n2.includes(s0.id) && !n2.includes(s1b.id) && !n2.includes(s2.id), JSON.stringify(n2));

    // ---------- confidential: never named ----------
    const r3 = await mkRequest(`${k}3`, { requestor: requestor.id, team, confidential: 1, org });
    await cancel(srv.base, r3, requestor.id);
    await settle();
    const n3 = await noticesFor(r3);
    const e3 = (await emailsTo(holder.email)).filter((x) => x.template === "confidential_withdrawn");
    check(`${org}: confidential — told in the app without the document's name`, n3.length === 1 && n3[0].user_id === holder.id
      && !JSON.stringify(n3).includes(`Withdraw test ${k}3`) && n3[0].title === "Withdrawn: a confidential document", JSON.stringify(n3));
    check(`${org}: confidential — emailed without the document's name`, e3.length === 1
      && e3[0].subject === "A confidential document sent to you was withdrawn" && !e3[0].body.includes(`Withdraw test ${k}3`), JSON.stringify(e3.map((x) => x.subject)));

    // ---------- returned for changes: whoever asked for them ----------
    const r4 = await mkRequest(`${k}4`, { requestor: requestor.id, team, status: "changes_requested", org });
    await db.execute(
      "INSERT INTO request_recommendations (id, request_id, round, requested_by, requested_at, recommendation) VALUES (?, ?, 1, ?, ?, 'Fix page 2')",
      [`rr_wd${k}_${tag}`, r4, holder.id, TS]);
    await cancel(srv.base, r4, requestor.id);
    await settle();
    const n4 = (await noticesFor(r4)).map((n) => n.user_id);
    check(`${org}: returned for changes — the approver who asked for them is told`, n4.length === 1 && n4[0] === holder.id, JSON.stringify(n4));

    // ---------- an approver switched off is not emailed, still told in the app ----------
    await db.execute("UPDATE users SET email_notifications = 0 WHERE id = ?", [holder.id]);
    const before = (await emailsTo(holder.email)).length;
    const r5 = await mkRequest(`${k}5`, { requestor: requestor.id, team, org });
    await cancel(srv.base, r5, requestor.id);
    await settle();
    check(`${org}: emails switched off — in-app only`, (await noticesFor(r5)).length === 1 && (await emailsTo(holder.email)).length === before);

    srv.child.kill(); srv = null;
  }
} catch (e) {
  fail++;
  console.error("FAILED:", e);
} finally {
  srv?.child.kill();
  for (const id of requests) {
    await db.execute("DELETE FROM notifications WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM request_recommendations WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE sg FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM request_steps WHERE request_id = ?", [id]).catch(() => {});
    await db.execute("DELETE FROM requests WHERE id = ?", [id]).catch(() => {});
  }
  for (const id of users) {
    const [[u]] = await db.query("SELECT email FROM users WHERE id = ?", [id]).catch(() => [[null]]);
    if (u) await db.execute("DELETE FROM emails WHERE to_email = ?", [u.email]).catch(() => {});
    await db.execute("DELETE FROM notifications WHERE user_id = ?", [id]).catch(() => {});
  }
  if (teams.length) await db.query("DELETE FROM signing_authority WHERE team_id IN (?)", [teams]).catch(() => {});
  if (users.length) await db.query("DELETE FROM users WHERE id IN (?)", [users]).catch(() => {});
  if (teams.length) await db.query("DELETE FROM teams WHERE id IN (?)", [teams]).catch(() => {});
  await db.end();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
