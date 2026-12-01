// ============================================================
//   CONNECTED SYSTEMS — who may send documents here to be signed.
//   ------------------------------------------------------------
//   HQHB only. One row per system (HRMS first) in `connected_systems`, managed
//   from Admin → Integrations by the Super Admin alone. This file is the only
//   reader and writer of that table, and holds no HTTP.
//
//   A system's key is kept twice:
//     • key_hash   — its fingerprint. Incoming calls are checked against this.
//     • key_sealed — the key itself, sealed with the box's encryption key
//                    (confidential.js). Opened only to show it to the Super
//                    Admin. Never stored unsealed, never logged.
//   When a new key is made the old one's fingerprint is honoured for 24 hours,
//   so the other system is not cut off while its owner updates.
//
//   The rows are also held in memory. Two callers cannot wait for a query: the
//   key check on every call, and the "which sites may frame us" header on every
//   response. The copy is reloaded after every change made here and once a
//   minute; each box runs one server process, so a change is in force at once.
// ============================================================
import crypto from "crypto";
import { query, queryOne, execute } from "./db.js";
import { deploymentOrg } from "./org.js";
import { isEnabled as sealingEnabled, encryptBuffer, decryptBuffer } from "./confidential.js";

export const OLD_KEY_GRACE_MS = 24 * 3600_000;

export class RegistryError extends Error {
  constructor(code, message, status = 400) { super(message || code); this.code = code; this.status = status; }
}

// ---------- where this exists, and for whom ----------
export const integrationsHere = () => deploymentOrg() === "hqhb";
export const superAdminEmail = () => String(process.env.INTEGRATIONS_ADMIN_EMAIL || "it@hqhb.in").trim().toLowerCase();
export const isSuperAdmin = (user) => integrationsHere() && !!user && user.role === "admin"
  && String(user.email || "").trim().toLowerCase() === superAdminEmail();

// ---------- keys ----------
export const hashKey = (key) => crypto.createHash("sha256").update(String(key ?? "").trim()).digest("hex");
export const newKey = () => "sfk_" + crypto.randomBytes(32).toString("base64url");
export const canSealKeys = () => sealingEnabled();
const seal = (key) => encryptBuffer(Buffer.from(String(key), "utf8")).toString("base64");

const sameHash = (hexA, hexB) => {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  return crypto.timingSafeEqual(Buffer.from(hexA, "hex"), Buffer.from(hexB, "hex"));
};

/** Does this Authorization header carry the system's key — or its previous key, still in grace? */
export function keyMatches(system, header, now = Date.now()) {
  const raw = String(header || "");
  if (!system || !raw.startsWith("Bearer ")) return false;
  const given = raw.slice(7).trim();
  if (!given) return false;
  const h = hashKey(given);
  // Both compared every time, so the answer takes as long whichever key it was.
  const current = sameHash(h, system.key_hash);
  const previous = sameHash(h, system.prev_key_hash) && Number(system.prev_key_expires_at || 0) > now;
  return current || previous;
}

/** The key, for the Super Admin's eyes. null when it was never sealed or cannot be opened here. */
export function revealKey(system) {
  if (!system?.key_sealed || !canSealKeys()) return null;
  try { return decryptBuffer(Buffer.from(system.key_sealed, "base64")).toString("utf8"); }
  catch { return null; }
}

// ---------- addresses ----------
/** "https://a.org/x, http://b" → { origins: ["https://a.org","http://b"], rejected: [] }. Anything after the host is dropped. */
export function parseOrigins(text) {
  const origins = [], rejected = [];
  for (const part of String(text ?? "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
    let origin = null;
    try {
      const u = new URL(part);
      if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname) origin = u.origin;
    } catch { /* not an address */ }
    if (!origin) rejected.push(part);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return { origins, rejected };
}

export const validSlug = (s) => typeof s === "string" && /^[a-z][a-z0-9-]{1,38}$/.test(s);

/** A short name made from the system's name: "FACTS" → "facts", "Finance App 2" → "finance-app-2". */
export function slugFromName(name) {
  const s = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 39).replace(/-+$/, "");
  return validSlug(s) ? s : "";
}

// The details the other system's owner gave us. Each is optional.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function cleanDetails({ contactName, contactEmail, notes }) {
  const out = {};
  if (contactName !== undefined) out.contact_name = String(contactName ?? "").trim().slice(0, 191) || null;
  if (contactEmail !== undefined) {
    const e = String(contactEmail ?? "").trim().slice(0, 191);
    if (e && !EMAIL.test(e)) throw new RegistryError("bad_email", "That does not look like an email address");
    out.contact_email = e || null;
  }
  if (notes !== undefined) out.notes = String(notes ?? "").trim().slice(0, 4000) || null;
  return out;
}

// ---------- the in-memory copy ----------
let cache = new Map(); // slug → row (this box's organisation only)

export async function loadSystems() {
  if (!integrationsHere()) { cache = new Map(); return cache; }
  const rows = await query("SELECT * FROM connected_systems WHERE org_id = ?", [deploymentOrg()]);
  cache = new Map(rows.map((r) => [r.slug, r]));
  return cache;
}

export function startRegistry({ everyMs = 60_000 } = {}) {
  const timer = setInterval(() => { loadSystems().catch((e) => console.error("[integrations] reload failed:", e.message)); }, everyMs);
  timer.unref?.();
  return timer;
}

export const systemBySlug = (slug) => cache.get(String(slug || "")) || null;
export const allSystems = () => [...cache.values()].sort((a, b) => a.created_at - b.created_at);

/** The sites allowed to show SignFlow inside their own pages: every switched-on system's addresses. */
export function frameOrigins() {
  const out = [];
  for (const s of cache.values()) {
    if (!Number(s.enabled)) continue;
    for (const o of parseOrigins(s.return_origins).origins) if (!out.includes(o)) out.push(o);
  }
  return out;
}

// ---------- the change history ----------
/** One line in a system's Changes list. Never given a key. */
export async function audit(slug, actor, action, detail = null) {
  await execute(
    "INSERT INTO connect_audit (org_id, system_slug, at, actor_id, actor_name, action, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [deploymentOrg(), slug, Date.now(), actor?.id || null, actor?.name || null, action,
      detail == null ? null : String(detail).slice(0, 1000)]
  );
}

// ---------- changes ----------
const uid = () => `cs_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

/**
 * A new system. Returns { system, key }.
 * `key` is given only by the once-only import of HRMS, which must keep the key
 * HRMS already holds; `allowUnsealed` lets that import go ahead on a box with no
 * encryption key (the connection keeps working; the key just cannot be shown).
 */
export async function createSystem({ slug, name, returnOrigins, actor = null, key = null, allowUnsealed = false, action = "set_up",
  contactName, contactEmail, notes }) {
  if (!integrationsHere()) throw new RegistryError("not_here", "Integrations are not available on this site", 404);
  if (!validSlug(slug)) throw new RegistryError("bad_slug", "The short name may use small letters, digits and hyphens only");
  const cleanName = String(name || "").trim().slice(0, 120);
  if (!cleanName) throw new RegistryError("bad_name", "The system needs a name");
  const { origins, rejected } = parseOrigins(returnOrigins);
  if (rejected.length) throw new RegistryError("bad_origin", `Not a web address: ${rejected[0]}`);
  if (await queryOne("SELECT id FROM connected_systems WHERE org_id = ? AND slug = ?", [deploymentOrg(), slug])) {
    throw new RegistryError("exists", "That system is already set up", 409);
  }
  if (!canSealKeys() && !allowUnsealed) {
    throw new RegistryError("no_encryption_key", "This server has no encryption key, so a key cannot be stored safely. Ask DevOps to set CONFIDENTIAL_KEY.", 503);
  }
  const details = cleanDetails({ contactName, contactEmail, notes });
  const theKey = key ? String(key).trim() : newKey();
  const now = Date.now();
  await execute(
    `INSERT INTO connected_systems (id, org_id, slug, name, enabled, key_hash, key_sealed, return_origins, created_by, created_at, updated_at,
                                     contact_name, contact_email, notes)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [uid(), deploymentOrg(), slug, cleanName, hashKey(theKey), canSealKeys() ? seal(theKey) : null,
      origins.join(", "), actor?.id || null, now, now,
      details.contact_name ?? null, details.contact_email ?? null, details.notes ?? null]
  );
  await audit(slug, actor, action, origins.length ? `Return addresses: ${origins.join(", ")}` : "No return address yet");
  await loadSystems();
  return { system: systemBySlug(slug), key: theKey };
}

/** Name, return addresses, on/off, the owner's details. Each change is its own line in the history. */
export async function updateSystem(slug, { name, returnOrigins, enabled, contactName, contactEmail, notes } = {}, actor = null) {
  const cur = await queryOne("SELECT * FROM connected_systems WHERE org_id = ? AND slug = ?", [deploymentOrg(), slug]);
  if (!cur) throw new RegistryError("not_found", "No such system", 404);
  const sets = [], vals = [], changes = [];
  if (name !== undefined) {
    const n = String(name || "").trim().slice(0, 120);
    if (!n) throw new RegistryError("bad_name", "The system needs a name");
    if (n !== cur.name) { sets.push("name = ?"); vals.push(n); changes.push(["renamed", `${cur.name} → ${n}`]); }
  }
  if (returnOrigins !== undefined) {
    const { origins, rejected } = parseOrigins(returnOrigins);
    if (rejected.length) throw new RegistryError("bad_origin", `Not a web address: ${rejected[0]}`);
    const next = origins.join(", ");
    if (next !== cur.return_origins) {
      sets.push("return_origins = ?"); vals.push(next);
      changes.push(["addresses_changed", `${cur.return_origins || "(none)"} → ${next || "(none)"}`]);
    }
  }
  if (enabled !== undefined) {
    const on = enabled ? 1 : 0;
    if (on !== Number(cur.enabled)) { sets.push("enabled = ?"); vals.push(on); changes.push([on ? "switched_on" : "switched_off", null]); }
  }
  const details = cleanDetails({ contactName, contactEmail, notes });
  const touched = Object.keys(details).filter((k) => (details[k] ?? null) !== (cur[k] ?? null));
  if (touched.length) {
    for (const k of touched) { sets.push(`${k} = ?`); vals.push(details[k]); }
    const words = { contact_name: "owner's name", contact_email: "owner's email", notes: "notes" };
    changes.push(["details_changed", touched.map((k) => words[k]).join(", ")]);
  }
  if (sets.length) {
    await execute(`UPDATE connected_systems SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, [...vals, Date.now(), cur.id]);
    for (const [action, detail] of changes) await audit(slug, actor, action, detail);
  }
  await loadSystems();
  return systemBySlug(slug);
}

/** A fresh key. The old one's fingerprint is honoured for 24 hours. Returns the new key. */
export async function rotateKey(slug, actor = null, now = Date.now()) {
  const cur = await queryOne("SELECT * FROM connected_systems WHERE org_id = ? AND slug = ?", [deploymentOrg(), slug]);
  if (!cur) throw new RegistryError("not_found", "No such system", 404);
  if (!canSealKeys()) {
    throw new RegistryError("no_encryption_key", "This server has no encryption key, so a key cannot be stored safely. Ask DevOps to set CONFIDENTIAL_KEY.", 503);
  }
  const key = newKey();
  await execute(
    "UPDATE connected_systems SET key_hash = ?, key_sealed = ?, prev_key_hash = ?, prev_key_expires_at = ?, updated_at = ? WHERE id = ?",
    [hashKey(key), seal(key), cur.key_hash, now + OLD_KEY_GRACE_MS, now, cur.id]
  );
  await audit(slug, actor, "key_made", "The previous key keeps working for 24 hours");
  await loadSystems();
  return key;
}

/** End the old key's 24 hours now. */
export async function stopOldKey(slug, actor = null) {
  const cur = await queryOne("SELECT * FROM connected_systems WHERE org_id = ? AND slug = ?", [deploymentOrg(), slug]);
  if (!cur) throw new RegistryError("not_found", "No such system", 404);
  if (cur.prev_key_hash) {
    await execute("UPDATE connected_systems SET prev_key_hash = NULL, prev_key_expires_at = NULL, updated_at = ? WHERE id = ?", [Date.now(), cur.id]);
    await audit(slug, actor, "old_key_stopped", null);
  }
  await loadSystems();
  return systemBySlug(slug);
}

// ---------- HRMS, moved in once ----------
/**
 * Before this screen existed HRMS's key and addresses lived in the server's
 * settings (HRMS_CONNECT_SECRET, HRMS_RETURN_ORIGINS). On the first start after
 * the upgrade they are copied into a row — same key, same addresses, switched
 * on — so HRMS notices nothing. After that the row is the only source and the
 * settings are ignored. Returns true when it moved them.
 */
export async function importHrmsFromSettings() {
  if (!integrationsHere()) return false;
  const key = String(process.env.HRMS_CONNECT_SECRET || "").trim();
  if (!key) return false;
  if (await queryOne("SELECT id FROM connected_systems WHERE org_id = ? AND slug = 'hrms'", [deploymentOrg()])) return false;
  try {
    await createSystem({
      // Unusable entries were silently skipped before; they still are.
      slug: "hrms", name: "HRMS", returnOrigins: parseOrigins(process.env.HRMS_RETURN_ORIGINS).origins.join(", "),
      key, allowUnsealed: true, action: "imported",
    });
    console.log("[integrations] HRMS connection brought in from the server settings");
    return true;
  } catch (e) {
    // Two processes starting together: the other one made the row.
    if (e?.code === "exists" || e?.code === "ER_DUP_ENTRY") return false;
    throw e;
  }
}
