// ============================================================
//   CONNECTED SYSTEMS — the activity log, and what is read from it.
//   ------------------------------------------------------------
//   One row in `connect_calls` for each server-to-server call a connected
//   system made (and for each one-time pass spent). It is what Admin →
//   Integrations shows under Activity and Health, and where "signed copy
//   collected" in a document's timeline comes from.
//
//   NEVER recorded: the key (not even a wrong one), the file, the signature
//   image, the one-time pass. Only what identifies the call and how it ended.
//
//   Calls with a wrong or missing key are counted per caller per hour in
//   `connect_wrong_keys` rather than listed — a stranger hammering the address
//   must not be able to fill the log.
//
//   No HTTP here. Kept 90 days, pruned once a day.
// ============================================================
import { query, queryOne, execute } from "./db.js";
import { deploymentOrg } from "./org.js";
import { hrmsStatus } from "./hrmsConnect.js";
import { signNumbersFor } from "./signRegister.js";

export const KEEP_DAYS = 90;
const DAY = 24 * 3600_000;
const HOUR = 3600_000;
const IST_OFFSET = 5.5 * HOUR;
const WAITING_TOO_LONG_MS = 3 * DAY;

// "Not yet" answers a system gets while it polls — not a failure of any kind.
const NOT_YET = new Set(["not_signed", "not_pending"]);

/** ok | refused | error — the three groups Health counts. */
export function outcomeOf(status, reason = null) {
  const s = Number(status);
  if (s >= 200 && s < 300) return "ok";
  if (s === 409 && NOT_YET.has(String(reason || ""))) return "ok";
  if (s >= 500) return "error";
  return "refused";
}

const clip = (v, n) => (v == null || v === "" ? null : String(v).slice(0, n));

/** Write one call. Never throws: a logging failure must not fail the call it describes. */
export async function recordCall({ slug, callName, status, reason = null, reference = null, signerIts = null,
  requestId = null, tookMs = 0, ip = null, bytesIn = null, at = Date.now() }) {
  try {
    await execute(
      `INSERT INTO connect_calls (org_id, system_slug, at, call_name, status, outcome, reason, reference, signer_its, request_id, took_ms, ip, bytes_in)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [deploymentOrg(), slug, at, clip(callName, 60), Number(status) || 0, outcomeOf(status, reason), clip(reason, 60),
        clip(reference, 191), clip(signerIts, 120), clip(requestId, 64), Math.max(0, Math.round(Number(tookMs) || 0)),
        clip(ip, 64), bytesIn == null ? null : Number(bytesIn)]
    );
  } catch (e) {
    console.error("[integrations] could not record a call:", e.message);
  }
}

/** One more wrong-key attempt from this caller this hour. Never throws. */
export async function countWrongKey(slug, ip, now = Date.now()) {
  try {
    await execute(
      `INSERT INTO connect_wrong_keys (org_id, system_slug, hour_start, ip, attempts, last_at) VALUES (?, ?, ?, ?, 1, ?)
       ON DUPLICATE KEY UPDATE attempts = attempts + 1, last_at = VALUES(last_at)`,
      [deploymentOrg(), slug, Math.floor(now / HOUR) * HOUR, clip(ip, 64) || "unknown", now]
    );
  } catch (e) {
    console.error("[integrations] could not count a wrong key:", e.message);
  }
}

// `run` is the statement runner — the server's own by default; a test passes its connection's.
export async function pruneCalls(now = Date.now(), keepDays = KEEP_DAYS, run = execute) {
  const before = now - keepDays * DAY;
  const a = await run("DELETE FROM connect_calls WHERE at < ?", [before]);
  const b = await run("DELETE FROM connect_wrong_keys WHERE hour_start < ?", [before]);
  return { calls: a.affectedRows || 0, wrongKeys: b.affectedRows || 0 };
}

export function startCallPruning({ everyMs = DAY } = {}) {
  const run = () => pruneCalls().catch((e) => console.error("[integrations] prune failed:", e.message));
  setTimeout(run, 60_000).unref?.();
  setInterval(run, everyMs).unref?.();
}

// ---------- reading ----------
const pageOf = (limit, offset, max = 200) => [Math.min(Math.max(1, Number(limit) || 50), max), Math.max(0, Number(offset) || 0)];
const like = (q) => `%${String(q).replace(/[\\%_]/g, "\\$&")}%`;

const callOut = (c) => ({
  id: Number(c.id), at: Number(c.at), call: c.call_name, status: Number(c.status), outcome: c.outcome, reason: c.reason || null,
  reference: c.reference || null, signerIts: c.signer_its || null, requestId: c.request_id || null,
  tookMs: Number(c.took_ms), ip: c.ip || null, bytesIn: c.bytes_in == null ? null : Number(c.bytes_in),
});

function callFilter(slug, { outcome, q, from, to } = {}) {
  const where = ["org_id = ?", "system_slug = ?"], vals = [deploymentOrg(), slug];
  if (["ok", "refused", "error"].includes(outcome)) { where.push("outcome = ?"); vals.push(outcome); }
  else if (outcome === "failed") where.push("outcome <> 'ok'");
  if (Number(from)) { where.push("at >= ?"); vals.push(Number(from)); }
  if (Number(to)) { where.push("at <= ?"); vals.push(Number(to)); }
  const term = String(q || "").trim();
  if (term) {
    where.push("(reference LIKE ? OR signer_its LIKE ? OR request_id LIKE ? OR reason LIKE ? OR call_name LIKE ?)");
    vals.push(like(term), like(term), like(term), like(term), like(term));
  }
  return { sql: where.join(" AND "), vals };
}

/** The Activity list, newest first. */
export async function listCalls(slug, filters = {}, { max = 200 } = {}) {
  const { sql, vals } = callFilter(slug, filters);
  const [limit, offset] = pageOf(filters.limit, filters.offset, max);
  const total = (await queryOne(`SELECT COUNT(*) AS n FROM connect_calls WHERE ${sql}`, vals)).n;
  // LIMIT/OFFSET are numbers we clamped ourselves — inlined because the driver
  // does not bind them as prepared-statement parameters.
  const rows = await query(`SELECT * FROM connect_calls WHERE ${sql} ORDER BY at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`, vals);
  return { total: Number(total), calls: rows.map(callOut) };
}

/** Wrong-key attempts, newest hour first. */
export async function listWrongKeys(slug, { limit = 50 } = {}) {
  const n = Math.min(Math.max(1, Number(limit) || 50), 200);
  const rows = await query(
    `SELECT hour_start, ip, attempts, last_at FROM connect_wrong_keys WHERE org_id = ? AND system_slug = ?
      ORDER BY hour_start DESC, attempts DESC LIMIT ${n}`, [deploymentOrg(), slug]);
  return rows.map((r) => ({ hourStart: Number(r.hour_start), ip: r.ip, attempts: Number(r.attempts), lastAt: Number(r.last_at) }));
}

const startOfIstDay = (now) => Math.floor((now + IST_OFFSET) / DAY) * DAY - IST_OFFSET;

async function countsSince(slug, since) {
  const rows = await query(
    `SELECT outcome, COUNT(*) AS n, AVG(took_ms) AS avg_ms, MAX(took_ms) AS max_ms
       FROM connect_calls WHERE org_id = ? AND system_slug = ? AND at >= ? GROUP BY outcome`,
    [deploymentOrg(), slug, since]);
  const out = { ok: 0, refused: 0, error: 0, total: 0, avgMs: 0, maxMs: 0 };
  let weighted = 0;
  for (const r of rows) {
    const n = Number(r.n);
    if (r.outcome in out) out[r.outcome] = n;
    out.total += n; weighted += Number(r.avg_ms || 0) * n; out.maxMs = Math.max(out.maxMs, Number(r.max_ms || 0));
  }
  out.avgMs = out.total ? Math.round(weighted / out.total) : 0;
  return out;
}

async function wrongKeysSince(slug, since) {
  const r = await queryOne(
    "SELECT COALESCE(SUM(attempts), 0) AS n FROM connect_wrong_keys WHERE org_id = ? AND system_slug = ? AND last_at >= ?",
    [deploymentOrg(), slug, since]);
  return Number(r.n);
}

const DOC_STATUS_SQL = {
  signed: "r.status IN ('approved', 'approved_pending')",
  rejected: "r.status IN ('rejected', 'changes_requested')",
  cancelled: "r.status = 'withdrawn'",
  pending: "r.status NOT IN ('approved', 'approved_pending', 'rejected', 'changes_requested', 'withdrawn')",
};

async function documentCounts(slug, now) {
  const r = await queryOne(
    `SELECT SUM(${DOC_STATUS_SQL.pending}) AS waiting, SUM(${DOC_STATUS_SQL.signed}) AS signed,
            SUM(${DOC_STATUS_SQL.rejected}) AS rejected, SUM(${DOC_STATUS_SQL.cancelled}) AS cancelled,
            SUM(${DOC_STATUS_SQL.pending} AND hd.created_at < ?) AS waiting_long, COUNT(*) AS total
       FROM hrms_documents hd JOIN requests r ON r.id = hd.request_id
      WHERE hd.system_slug = ? AND r.org_id = ?`,
    [now - WAITING_TOO_LONG_MS, slug, deploymentOrg()]);
  const n = (v) => Number(v || 0);
  return { waiting: n(r.waiting), signed: n(r.signed), rejected: n(r.rejected), cancelled: n(r.cancelled),
    waitingLong: n(r.waiting_long), total: n(r.total) };
}

/** The numbers on a system's row in the list. */
export async function summary(slug, now = Date.now()) {
  const [last, day, docs] = await Promise.all([
    queryOne("SELECT MAX(at) AS at FROM connect_calls WHERE org_id = ? AND system_slug = ?", [deploymentOrg(), slug]),
    countsSince(slug, now - DAY),
    documentCounts(slug, now),
  ]);
  return { lastCallAt: last?.at ? Number(last.at) : null, waiting: docs.waiting, signed: docs.signed,
    refused24h: day.refused, errors24h: day.error };
}

/** The Health section. */
export async function health(slug, now = Date.now()) {
  const [today, week, lastOk, lastCall, wrongToday, wrongWeek, docs] = await Promise.all([
    countsSince(slug, startOfIstDay(now)),
    countsSince(slug, now - 7 * DAY),
    queryOne("SELECT MAX(at) AS at FROM connect_calls WHERE org_id = ? AND system_slug = ? AND status BETWEEN 200 AND 299", [deploymentOrg(), slug]),
    queryOne("SELECT MAX(at) AS at FROM connect_calls WHERE org_id = ? AND system_slug = ?", [deploymentOrg(), slug]),
    wrongKeysSince(slug, startOfIstDay(now)),
    wrongKeysSince(slug, now - 7 * DAY),
    documentCounts(slug, now),
  ]);
  return {
    today, week,
    lastOkAt: lastOk?.at ? Number(lastOk.at) : null,
    lastCallAt: lastCall?.at ? Number(lastCall.at) : null,
    wrongKeys: { today: wrongToday, week: wrongWeek },
    documents: docs,
    keptDays: KEEP_DAYS,
  };
}

/** The Documents section: everything this system sent, newest first, each with its timeline. */
export async function listDocuments(slug, { q, status, limit, offset } = {}) {
  const where = ["hd.system_slug = ?", "r.org_id = ?"], vals = [slug, deploymentOrg()];
  if (DOC_STATUS_SQL[status]) where.push(DOC_STATUS_SQL[status]);
  const term = String(q || "").trim();
  if (term) {
    where.push("(hd.reference LIKE ? OR hd.title LIKE ? OR hd.committee LIKE ? OR u.name LIKE ? OR u.its_id LIKE ?)");
    vals.push(like(term), like(term), like(term), like(term), like(term));
  }
  const from = `FROM hrms_documents hd JOIN requests r ON r.id = hd.request_id JOIN users u ON u.id = hd.signer_user_id`;
  const [lim, off] = pageOf(limit, offset, 100);
  const total = (await queryOne(`SELECT COUNT(*) AS n ${from} WHERE ${where.join(" AND ")}`, vals)).n;
  const rows = await query(
    `SELECT hd.request_id, hd.reference, hd.title, hd.committee, hd.stage, hd.created_at,
            r.status AS request_status, r.rejected_at, r.withdrawn_at,
            u.name AS signer_name, u.its_id AS signer_its,
            (SELECT sg.id FROM request_steps st JOIN request_step_signers sg ON sg.step_id = st.id
              WHERE st.request_id = r.id AND sg.user_id = hd.signer_user_id LIMIT 1) AS signer_row_id,
            (SELECT sg.signed_at FROM request_steps st JOIN request_step_signers sg ON sg.step_id = st.id
              WHERE st.request_id = r.id AND sg.user_id = hd.signer_user_id LIMIT 1) AS signed_at,
            (SELECT MAX(rr.requested_at) FROM request_recommendations rr WHERE rr.request_id = r.id) AS recommended_at,
            (SELECT MIN(h.used_at) FROM hrms_handoffs h WHERE h.request_id = r.id AND h.used_at IS NOT NULL) AS opened_at,
            (SELECT MIN(c.at) FROM connect_calls c WHERE c.request_id = r.id AND c.call_name = 'GET /documents/:id/signed' AND c.status = 200) AS collected_at
       ${from} WHERE ${where.join(" AND ")}
      ORDER BY hd.created_at DESC LIMIT ${lim} OFFSET ${off}`, vals);

  const documents = [];
  for (const d of rows) {
    const st = hrmsStatus(d.request_status);
    const num = (v) => (v == null ? null : Number(v));
    let decidedAt = null;
    if (st === "signed") decidedAt = num(d.signed_at);
    else if (st === "rejected") decidedAt = num(d.rejected_at) || num(d.recommended_at);
    else if (st === "cancelled") decidedAt = num(d.withdrawn_at);
    let signNo = null;
    if (st === "signed" && d.signer_row_id) signNo = (await signNumbersFor(d.request_id)).get(d.signer_row_id) || null;
    documents.push({
      id: d.request_id, reference: d.reference, title: d.title, committee: d.committee || null, stage: d.stage || null,
      signerName: d.signer_name, signerIts: d.signer_its || null, status: st, signNo,
      timeline: { receivedAt: Number(d.created_at), openedAt: num(d.opened_at), decidedAt, collectedAt: num(d.collected_at) },
    });
  }
  return { total: Number(total), documents };
}

/** The Changes section, newest first. */
export async function listChanges(slug, { limit, offset } = {}) {
  const [lim, off] = pageOf(limit, offset, 200);
  const total = (await queryOne("SELECT COUNT(*) AS n FROM connect_audit WHERE org_id = ? AND system_slug = ?", [deploymentOrg(), slug])).n;
  const rows = await query(
    `SELECT id, at, actor_name, action, detail FROM connect_audit WHERE org_id = ? AND system_slug = ?
      ORDER BY at DESC, id DESC LIMIT ${lim} OFFSET ${off}`, [deploymentOrg(), slug]);
  return { total: Number(total), changes: rows.map((r) => ({ id: Number(r.id), at: Number(r.at), by: r.actor_name || null, action: r.action, detail: r.detail || null })) };
}
