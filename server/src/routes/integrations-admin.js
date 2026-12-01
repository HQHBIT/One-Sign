// ============================================================
//   /api/admin/integrations — Admin → Integrations (HQHB only).
//   ------------------------------------------------------------
//   The one place a connected system (HRMS first) is run from: its key, its
//   return addresses, on/off, the hand-over guide, the documents it sent, the
//   activity log, health and the change history.
//
//   WHO: the Super Admin alone (connectedSystems.isSuperAdmin — HQHB box, Admin
//   role, the Super Admin address). Everyone else, including other Admins and
//   every account on any other box, gets 404, as if this did not exist.
//
//   THE KEY: never part of a system's ordinary answer. It is returned only by
//   set-up, "show" and "new key", and the last two ask for the account's
//   password again, so a session left open cannot be used to take a key.
//   Every one of those is written to the change history. Nothing here logs a key.
// ============================================================
import { Router } from "express";
import bcrypt from "bcryptjs";
import { authRequired } from "../auth.js";
import {
  isSuperAdmin, allSystems, systemBySlug, loadSystems, createSystem, updateSystem, rotateKey, stopOldKey,
  revealKey, audit, parseOrigins, canSealKeys, validSlug, slugFromName, RegistryError,
} from "../connectedSystems.js";
import { summary, health, listCalls, listWrongKeys, listDocuments, listChanges } from "../connectLog.js";
import { guideFor } from "../integrationGuide.js";
import { publicBase } from "../hrmsConnect.js";

const router = Router();

// The gate. A scoped HRMS sign-in never reaches here (auth.js refuses it first).
router.use(authRequired, (req, res, next) => (isSuperAdmin(req.user) ? next() : res.status(404).json({ error: "Not found" })));

const fail = (res, e, next) => (e instanceof RegistryError ? res.status(e.status).json({ error: e.code, message: e.message }) : next(e));

// What the screen may know about a system. Never the key or its fingerprints.
function view(s, now = Date.now()) {
  const oldKeyUntil = s.prev_key_hash && Number(s.prev_key_expires_at) > now ? Number(s.prev_key_expires_at) : null;
  return {
    slug: s.slug, name: s.name, enabled: !!Number(s.enabled),
    returnOrigins: parseOrigins(s.return_origins).origins,
    address: `${publicBase()}/api/connect/${s.slug}`,
    hasKey: !!s.key_hash, keyShowable: !!s.key_sealed && canSealKeys(), oldKeyUntil,
    contactName: s.contact_name || "", contactEmail: s.contact_email || "", notes: s.notes || "",
    createdAt: Number(s.created_at), updatedAt: Number(s.updated_at),
  };
}

// The system named in the path, fresh from the database (another admin tab, or
// a start-up import, may have changed it since the last reload).
async function withSystem(req, res, next) {
  try {
    await loadSystems();
    const s = systemBySlug(req.params.slug);
    if (!s) return res.status(404).json({ error: "not_found", message: "No such system" });
    req.system = s;
    next();
  } catch (e) { next(e); }
}

// "Type your password again." The Super Admin is a local account, so it has one.
async function passwordAgain(req, res, next) {
  const ok = typeof req.body?.password === "string" && req.body.password.length > 0
    && !!req.userRow?.password_hash && bcrypt.compareSync(req.body.password, req.userRow.password_hash);
  if (ok) return next();
  await audit(req.system.slug, req.user, "key_refused", "Wrong password").catch(() => {});
  res.status(403).json({ error: "wrong_password", message: "That password is not right." });
}

// ---------- the list ----------
router.get("/", async (req, res, next) => {
  try {
    await loadSystems();
    const systems = [];
    for (const s of allSystems()) systems.push({ ...view(s), ...(await summary(s.slug)) });
    res.json({
      systems,
      // HRMS is offered by name while it is not set up; any other system is added by name.
      canSetUp: systems.some((s) => s.slug === "hrms") ? [] : [{ slug: "hrms", name: "HRMS" }],
      canAdd: true,
      keysCanBeStored: canSealKeys(),
      siteAddress: publicBase(),
    });
  } catch (e) { next(e); }
});

// ---------- set a system up ----------
router.post("/", async (req, res, next) => {
  try {
    const b = req.body || {};
    const name = String(b.name || "").trim();
    // The short name goes into the system's address; made from the name unless given.
    const slug = String(b.slug || "").trim().toLowerCase() || slugFromName(name);
    if (!validSlug(slug)) {
      return res.status(400).json({ error: "bad_slug", message: "The short name must start with a letter and use only small letters, digits and hyphens (2 to 39 characters)." });
    }
    const { system, key } = await createSystem({
      slug, name: name || slug.toUpperCase(), returnOrigins: b.returnOrigins ?? "", actor: req.user,
      contactName: b.contactName, contactEmail: b.contactEmail, notes: b.notes,
    });
    res.status(201).json({ system: view(system), key });
  } catch (e) { fail(res, e, next); }
});

// ---------- one system ----------
router.get("/:slug", withSystem, async (req, res, next) => {
  try { res.json({ ...view(req.system), ...(await summary(req.system.slug)) }); } catch (e) { next(e); }
});

router.patch("/:slug", withSystem, async (req, res, next) => {
  try {
    const b = req.body || {};
    const change = {};
    if (b.name !== undefined) change.name = b.name;
    if (b.returnOrigins !== undefined) change.returnOrigins = Array.isArray(b.returnOrigins) ? b.returnOrigins.join("\n") : b.returnOrigins;
    if (b.enabled !== undefined) change.enabled = !!b.enabled;
    for (const k of ["contactName", "contactEmail", "notes"]) if (b[k] !== undefined) change[k] = b[k];
    res.json(view(await updateSystem(req.system.slug, change, req.user)));
  } catch (e) { fail(res, e, next); }
});

// ---------- the key ----------
router.post("/:slug/key/show", withSystem, passwordAgain, async (req, res, next) => {
  try {
    const key = revealKey(req.system);
    if (!key) {
      return res.status(409).json({ error: "key_not_showable",
        message: "This key was set before keys could be stored for showing. Make a new key to see one." });
    }
    await audit(req.system.slug, req.user, "key_shown", null);
    res.set("Cache-Control", "no-store").json({ key });
  } catch (e) { next(e); }
});

router.post("/:slug/key/new", withSystem, passwordAgain, async (req, res, next) => {
  try {
    const key = await rotateKey(req.system.slug, req.user);
    res.set("Cache-Control", "no-store").json({ key, system: view(systemBySlug(req.system.slug)) });
  } catch (e) { fail(res, e, next); }
});

router.post("/:slug/key/stop-old", withSystem, async (req, res, next) => {
  try { res.json(view(await stopOldKey(req.system.slug, req.user))); } catch (e) { fail(res, e, next); }
});

// ---------- what it sent, what it called ----------
router.get("/:slug/documents", withSystem, async (req, res, next) => {
  try { res.json(await listDocuments(req.system.slug, req.query)); } catch (e) { next(e); }
});

const csvCell = (v) => {
  let s = v == null ? "" : String(v);
  // A cell a spreadsheet would run as a formula is made plain text.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const istStamp = (ms) => new Date(Number(ms) + 5.5 * 3600_000).toISOString().replace("T", " ").slice(0, 19);

router.get("/:slug/calls", withSystem, async (req, res, next) => {
  try {
    if (req.query.format !== "csv") {
      const [list, wrongKeys] = await Promise.all([listCalls(req.system.slug, req.query), listWrongKeys(req.system.slug, { limit: 20 })]);
      return res.json({ ...list, wrongKeys });
    }
    const { calls } = await listCalls(req.system.slug, { ...req.query, limit: 20000, offset: 0 }, { max: 20000 });
    const head = ["When (IST)", "Call", "Result", "Group", "Reason", "Reference", "Signer ITS", "Document", "Took (ms)", "From", "Size (bytes)"];
    const lines = [head.join(",")];
    for (const c of calls) {
      lines.push([istStamp(c.at), c.call, c.status, c.outcome, c.reason, c.reference, c.signerIts, c.requestId, c.tookMs, c.ip, c.bytesIn].map(csvCell).join(","));
    }
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="signflow-${req.system.slug}-activity.csv"`);
    res.send("﻿" + lines.join("\r\n") + "\r\n");
  } catch (e) { next(e); }
});

router.get("/:slug/health", withSystem, async (req, res, next) => {
  try { res.json(await health(req.system.slug)); } catch (e) { next(e); }
});

router.get("/:slug/changes", withSystem, async (req, res, next) => {
  try { res.json(await listChanges(req.system.slug, req.query)); } catch (e) { next(e); }
});

router.get("/:slug/guide", withSystem, (req, res) => {
  res.json(guideFor(req.system, publicBase()));
});

export default router;
