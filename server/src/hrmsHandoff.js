// ============================================================
//   HRMS HAND-OFF — sign without signing in again.
//   ------------------------------------------------------------
//   HRMS (server to server, with the shared secret) asks for a one-time pass
//   for ONE document it raised here. The pass rides in the link HRMS opens
//   (…&handoff=<code>): it works once, within two minutes, and is kept here
//   only as a hash. Redeemed, it gives a sign-in limited to that one request
//   for thirty minutes — the screens it needs to review, choose a signature and
//   approve or decline, and nothing else in the person's SignFlow
//   (scopeAllows, checked by authRequired on every signed-in route).
// ============================================================
import crypto from "crypto";
import { execute, queryOne } from "./db.js";

export const PASS_TTL_MS = 2 * 60 * 1000;
export const SCOPE = "hrms_request";
export const SCOPED_TTL = "30m";

const hash = (code) => crypto.createHash("sha256").update(String(code || "")).digest("hex");

let ready = null;
function ensureTable() {
  ready = ready || execute(`CREATE TABLE IF NOT EXISTS hrms_handoffs (
      code_hash   CHAR(64)    NOT NULL PRIMARY KEY,
      request_id  VARCHAR(64) NOT NULL,
      user_id     VARCHAR(64) NOT NULL,
      expires_at  BIGINT      NOT NULL,
      used_at     BIGINT      DEFAULT NULL,
      created_at  BIGINT      NOT NULL,
      INDEX idx_hrms_handoff_request (request_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch((e) => { ready = null; throw e; });
  return ready;
}

/** A fresh one-time pass for this request's signer. Returns the code (never stored as is). */
export async function createPass(requestId, userId, now = Date.now()) {
  await ensureTable();
  const code = crypto.randomBytes(24).toString("base64url");
  await execute(
    "INSERT INTO hrms_handoffs (code_hash, request_id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    [hash(code), requestId, userId, now + PASS_TTL_MS, now]);
  return code;
}

/** Which document a pass is for, without spending it — or null. */
export async function peekPass(code) {
  if (!code || typeof code !== "string" || code.length > 100) return null;
  await ensureTable();
  const row = await queryOne("SELECT request_id FROM hrms_handoffs WHERE code_hash = ?", [hash(code)]);
  return row ? row.request_id : null;
}

/** Spend a pass: { requestId, userId } once, within its two minutes; null otherwise. */
export async function redeemPass(code, now = Date.now()) {
  if (!code || typeof code !== "string" || code.length > 100) return null;
  await ensureTable();
  const h = hash(code);
  const spent = await execute(
    "UPDATE hrms_handoffs SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?", [now, h, now]);
  if (spent.affectedRows !== 1) return null;
  const row = await queryOne("SELECT request_id, user_id FROM hrms_handoffs WHERE code_hash = ?", [h]);
  return row ? { requestId: row.request_id, userId: row.user_id } : null;
}

// What a sign-in limited to request `rid` may reach. Pure, so it is tested on its own.
// Reads that only furnish the screen (teams, notifications…) are answered empty
// by the caller instead of refused, so the app shell loads quietly.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function scopeAllows(method, path, rid) {
  const p = String(path || "").split("?")[0].replace(/\/+$/, "");
  const r = escapeRe(String(rid || ""));
  if (!r) return false;
  if (method === "GET" && p === "/api/auth/me") return true;
  if (method === "GET" && p === "/api/requests") return true; // answered with that one request only
  if (new RegExp("^/api/requests/" + r + "(/.*)?$").test(p)) return true;
  if (method === "GET" && /^\/api\/users\/me\/signatures?(\/.*)?$/.test(p)) return true;
  // Where to go back to afterwards: the app asks /api/connected; an older build asks /api/connect/hrms.
  if (method === "GET" && new RegExp("^/api/(connected|connect/hrms)/return/" + r + "$").test(p)) return true;
  // "What's new" is the person's own seen-list: harmless, and without it a pop-up would cover the file.
  if ((method === "GET" && p === "/api/whats-new") || (method === "POST" && p === "/api/whats-new/seen")) return true;
  return false;
}

/**
 * Shell reads a limited sign-in gets an empty answer to, rather than a refusal —
 * each in the shape the screen reads (client/src/api.js), so nothing breaks.
 */
export const EMPTY_FOR_SCOPED = new Map([
  ["/api/teams", { teams: [] }],
  ["/api/notifications", { unread: 0, notifications: [] }],
  ["/api/folders", { folders: [], placements: {} }],
  ["/api/connect/hrms/mine", []],
  ["/api/connected/mine", []],
  ["/api/ea-cc", { documents: [] }],
  ["/api/ea-flow/inbox", { executives: [], items: [] }],
  ["/api/shz/forwards", { forwards: [] }],
  ["/api/shz/sent", { sent: {}, manzuri: {} }],
]);
