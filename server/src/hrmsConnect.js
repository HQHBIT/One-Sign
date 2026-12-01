// ============================================================
//   HRMS CONNECTION — the rules, with no HTTP in them.
//   ------------------------------------------------------------
//   HRMS sends a committee's approval file here for one named person to sign
//   (routes/hrms-connect.js).
//
//   Who may call, with which key, and which addresses a person may be sent
//   back to, are no longer settings in this box's .env: they are the system's
//   row in `connected_systems`, managed from Admin → Integrations
//   (connectedSystems.js). HRMS_CONNECT_SECRET and HRMS_RETURN_ORIGINS are read
//   once only, to move an existing connection into that row.
//
//     SIGNFLOW_PUBLIC_URL  — still a setting: this site's own public base, for
//                            the signUrl handed back (falls back to
//                            ONEACCESS_REDIRECT_URL).
// ============================================================
import { query, queryOne, execute } from "./db.js";
import { deploymentOrg } from "./org.js";
import { signNumbersFor } from "./signRegister.js";
import { parseOrigins, frameOrigins } from "./connectedSystems.js";

function originOf(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch { return null; }
}

// True when the URL's origin is one of the system's return addresses, exactly.
export function allowedReturnUrl(value, system) {
  const origin = originOf(value);
  if (!origin || !system) return false;
  return parseOrigins(system.return_origins).origins.includes(origin);
}

// The sites allowed to show SignFlow inside their own pages: the return
// addresses of every connected system that is switched on. Empty = refused.
export function frameAncestors() {
  return frameOrigins();
}

// This site's own public address, without a trailing slash.
export function publicBase() {
  return String(process.env.SIGNFLOW_PUBLIC_URL || "").trim().replace(/\/+$/, "")
    || originOf(process.env.ONEACCESS_REDIRECT_URL) || "https://signflow.umooriqtesadiyah.org";
}

export function signUrlFor(requestId) {
  return `${publicBase()}/?request=${encodeURIComponent(requestId)}&from=hrms`;
}

// ---------- the account HRMS documents are raised by ----------
// Named "HRMS" so the signer sees who sent it. It can never sign in: it is
// inactive (the login refuses inactive accounts), has no ITS id for oneAccess,
// an address in the reserved .invalid domain (so no reset code can reach it),
// and a password hash no password can match. auth_provider 'system' marks it
// for anyone reading the users table.
// One per organisation, so two organisations sharing a database never borrow
// each other's account.
export const systemEmail = () => `hrms-connect-${deploymentOrg() || "default"}@system.invalid`;

const systemId = () => `u_hrms_system_${deploymentOrg() || "default"}`;

export async function hrmsSystemUser() {
  const email = systemEmail();
  // By its fixed id: an account made under an earlier address is still this one.
  const found = await queryOne("SELECT id, name FROM users WHERE id = ?", [systemId()]);
  if (found) return found;
  // INSERT IGNORE: two first documents arriving together must not both fail on
  // the unique email. org_id explicitly — see org.js.
  await execute(
    `INSERT IGNORE INTO users (id, email, password_hash, name, role, auth_provider, active, email_notifications, created_at, org_id)
     VALUES (?, ?, '!no-sign-in', 'HRMS', 'requestor', 'system', 0, 0, ?, ?)`,
    [systemId(), email, Date.now(), deploymentOrg()]
  );
  return await queryOne("SELECT id, name FROM users WHERE id = ?", [systemId()]);
}

// The signer HRMS named, by ITS, among this box's active accounts. A merged-away
// account is never chosen; with duplicates the oldest account wins.
export async function signerByIts(its) {
  return await queryOne(
    `SELECT id, name FROM users
      WHERE its_id = ? AND active = 1 AND org_id = ? AND merged_into IS NULL
      ORDER BY created_at ASC LIMIT 1`,
    [String(its), deploymentOrg()]
  );
}

// ---------- validating what HRMS sends ----------
// Boxes are percent of the page from its top-left, pages from 1 — the shape
// raiseDirectRequest takes. null when any line is unusable.
export function parseLines(raw) {
  let arr;
  try { arr = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return null; }
  if (!Array.isArray(arr) || arr.length === 0 || arr.length > 20) return null;
  const out = [];
  for (const l of arr) {
    const page = Number(l?.page);
    const [x, y, w, h] = ["x", "y", "w", "h"].map(k => Number(l?.[k]));
    if (!Number.isInteger(page) || page < 1) return null;
    if (![x, y, w, h].every(Number.isFinite)) return null;
    if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100.5 || y + h > 100.5) return null;
    out.push({ page, x, y, w, h });
  }
  return out;
}

export const isPdfBytes = (buf) => !!buf && buf.length > 4 && buf.subarray(0, 5).toString("latin1") === "%PDF-";

// ---------- reading a document back ----------
// SignFlow's request status, in the four words HRMS knows. A document sent back
// with "Recommend changes" cannot be revised by HRMS, so it reads as rejected,
// its recommendation as the reason.
export function hrmsStatus(requestStatus) {
  if (requestStatus === "approved" || requestStatus === "approved_pending") return "signed";
  if (requestStatus === "rejected" || requestStatus === "changes_requested") return "rejected";
  if (requestStatus === "withdrawn") return "cancelled";
  return "pending";
}

// The hrms_documents row joined to its request and the signer's own slot —
// only if `slug` is the system that sent it: one system never reads another's.
export async function loadDocument(requestId, slug) {
  return await queryOne(
    `SELECT hd.*, r.status AS request_status, r.reject_reason, r.signed_file_path, r.file_type,
            sg.id AS signer_row_id, sg.signed_at AS signer_signed_at, sg.signature_path AS signer_signature_path,
            u.name AS signer_name
       FROM hrms_documents hd
       JOIN requests r ON r.id = hd.request_id
       JOIN users u ON u.id = hd.signer_user_id
       LEFT JOIN request_steps st ON st.request_id = r.id
       LEFT JOIN request_step_signers sg ON sg.step_id = st.id AND sg.user_id = hd.signer_user_id
      WHERE hd.request_id = ? AND hd.system_slug = ?
      LIMIT 1`,
    [String(requestId), String(slug)]
  );
}

export async function documentView(doc) {
  const status = hrmsStatus(doc.request_status);
  let signNo = null;
  if (status === "signed" && doc.signer_row_id) {
    signNo = (await signNumbersFor(doc.request_id)).get(doc.signer_row_id) || null;
  }
  let rejectReason = null;
  if (doc.request_status === "rejected") rejectReason = doc.reject_reason || "";
  if (doc.request_status === "changes_requested") {
    const rec = await queryOne(
      "SELECT recommendation FROM request_recommendations WHERE request_id = ? ORDER BY round DESC LIMIT 1",
      [doc.request_id]);
    rejectReason = rec?.recommendation || "";
  }
  return {
    id: doc.request_id,
    reference: doc.reference,
    status,
    signedAt: status === "signed" && doc.signer_signed_at ? Number(doc.signer_signed_at) : null,
    signerName: doc.signer_name,
    signNo,
    rejectReason,
  };
}

// The signed-in person's HRMS documents, newest first — one query.
export async function documentsFor(userId) {
  const rows = await query(
    `SELECT hd.request_id, hd.title, hd.committee, hd.stage, hd.hrms_url, hd.created_at,
            r.status AS request_status, sg.signed_at
       FROM hrms_documents hd
       JOIN requests r ON r.id = hd.request_id
       LEFT JOIN request_steps st ON st.request_id = r.id
       LEFT JOIN request_step_signers sg ON sg.step_id = st.id AND sg.user_id = hd.signer_user_id
      WHERE hd.signer_user_id = ?
      ORDER BY hd.created_at DESC
      LIMIT 200`,
    [userId]
  );
  return rows.map(r => {
    const status = hrmsStatus(r.request_status);
    return {
      id: r.request_id, title: r.title, committee: r.committee, stage: r.stage, status,
      createdAt: Number(r.created_at),
      signedAt: status === "signed" && r.signed_at ? Number(r.signed_at) : null,
      hrmsUrl: r.hrms_url || null,
    };
  });
}
