// ============================================================
//   THE EXECUTIVE ASSISTANT'S DOCUMENT FLOW  (HQHB only)
//   ------------------------------------------------------------
//   An assistant keeps boards. A board is an ordered list of stages the
//   assistant names; documents are uploaded into the first stage and moved
//   from stage to stage. Every move writes one ea_movements row — that trail
//   is the whole basis of the dashboard's "how long did it sit where".
//
//   A stage may call for an executive's signature. Moving a document INTO such
//   a stage raises an ordinary direct request from the assistant to that
//   executive (raiseDirectRequest — the same path as New request → direct), so
//   signing, notifications and the signed copy work exactly as they always
//   have. The document cannot leave that stage until the request is approved,
//   and from then on the signed copy is the document's current file, so a
//   later signature stage signs the already-signed paper.
//
//   Everything is scoped to the owning assistant: another assistant's board,
//   stage or document answers 404, not 403, so nothing is confirmed. The whole
//   router is absent on any deployment other than HQHB.
// ============================================================
import { Router } from "express";
import multer from "multer";
import { query, queryOne, execute, hydrateUser } from "../db.js";
import { authRequired, requireRole, SIGNER_ROLES } from "../auth.js";
import { deploymentOrg } from "../org.js";
import { readStored, writeStored, deleteStored } from "../filestore.js";
import { raiseDirectRequest, DirectRequestError } from "./requests.js";
import { UPLOAD_CEILING_BYTES, uploadSizeError } from "../uploadLimits.js";
import { sendEmail } from "../email.js";
import { MAX_ATTACH_BYTES, onRequestFinalised } from "../workflowComplete.js";
import { ROUTE_ACTIONS, applyRoute, routeRows, defaultAction, parsePeople } from "../eaRoute.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: UPLOAD_CEILING_BYTES } });
const uid = (p) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
const MAX_NAME = 60, MAX_TITLE = 120;
const tidy = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
// Signature boxes arrive as JSON on a multipart upload and as a real array on a
// JSON move. Accept either, and never throw on malformed input — enterStage
// already refuses an empty list with a message the assistant can act on.
function parseBoxes(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string" || !v.trim()) return [];
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch { return []; }
}

// A JSON value sent as one field of a multipart upload. null when absent or
// unreadable, so the caller can tell "not sent" from "sent, and wrong".
function parseJsonField(v) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch { return undefined; }
}

// Boxes laid out ahead of time, as { stageId: [box, …] }. Always an object, so
// callers can index it without checking — a document with no plan simply has
// nothing under any stage.
function plannedBoxesFor(doc) {
  if (!doc?.planned_boxes_json) return {};
  try {
    const p = JSON.parse(doc.planned_boxes_json);
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch { return {}; }
}

// One box is only a box if it carries four numbers. Checked on the way IN, so a
// plan can never be stored in a shape that would fail days later, at the moment
// the card finally reaches the stage.
// Forget the boxes planned for stages that no longer sign: they would still be
// counted, and would make the next save of the whole plan be refused.
async function dropPlannedBoxes(doc, stageIds) {
  const planned = plannedBoxesFor(doc);
  const stale = stageIds.filter((id) => planned[id]);
  if (!stale.length) return;
  for (const id of stale) delete planned[id];
  await execute("UPDATE ea_documents SET planned_boxes_json = ? WHERE id = ?",
    [Object.keys(planned).length ? JSON.stringify(planned) : null, doc.id]);
}
const validBox = (b) => ["x", "y", "w", "h"].every((k) => typeof b?.[k] === "number");

// The feature exists on HQHB deployments only. Checked before authentication
// so a WAQF box does not even reveal that the routes are there.
const hqhbOnly = (req, res, next) => (deploymentOrg() === "hqhb" ? next() : res.status(404).end());
router.use(hqhbOnly, authRequired, requireRole("executive_assistant"));

// ---------- lookups, always scoped to the signed-in assistant ----------
const myBoard = (uid_, id) => queryOne("SELECT * FROM ea_boards WHERE id = ? AND owner_id = ?", [id, uid_]);
const myStage = (uid_, id) => queryOne(
  "SELECT s.* FROM ea_stages s JOIN ea_boards b ON b.id = s.board_id WHERE s.id = ? AND b.owner_id = ?", [id, uid_]);
const myDoc = (uid_, id) => queryOne(
  "SELECT d.* FROM ea_documents d JOIN ea_boards b ON b.id = d.board_id WHERE d.id = ? AND b.owner_id = ?", [id, uid_]);
const boardStages = (boardId) => query("SELECT * FROM ea_stages WHERE board_id = ? ORDER BY position ASC", [boardId]);
// Who the Document flow may name — to sign, to be copied, or to review: the
// Executive Management, i.e. users with the Executive role. Not every Approver
// (owner, 2026-10-31: "only the executive management names and not all the
// staff"), and not only the executives this assistant is linked to (being
// linked is the separate right to act ON BEHALF of someone).
//
// A stage set up before this rule may still name an Approver. It keeps working
// — `stillSignable` below admits any signer role for a person ALREADY on the
// stage — but nobody new outside Executive Management can be chosen.
// No email on the wire: the pickers show names only (privacy.js).
// (The wire name stays `executives` — historical, and the client reads it.)
const signableExecutives = () => query(
  "SELECT id, name, role FROM users WHERE role = 'executive' AND active = 1 ORDER BY name");
const signableExecutive = (execId) => queryOne(
  "SELECT id, name, role FROM users WHERE id = ? AND role = 'executive' AND active = 1", [execId]);
const ROLE_PLACEHOLDERS = SIGNER_ROLES.map(() => "?").join(",");
const stillSignable = (id) => queryOne(
  `SELECT id, name, role FROM users WHERE id = ? AND role IN (${ROLE_PLACEHOLDERS}) AND active = 1`,
  [id, ...SIGNER_ROLES]);

// What a stage asks of its person. stage_kind is authoritative; the fallback to
// requires_signature covers a row written by the previous build during a deploy,
// before the backfill has run.
const kindOf = (s) => s?.stage_kind || (s?.requires_signature ? "signature" : "plain");
const needsSignature = (s) => kindOf(s) === "signature";
const isCc = (s) => kindOf(s) === "cc";
// A step whose job IS the approval. Reaching it marks the paper Approved and
// records the moment; nobody is asked to sign, no request is raised, and
// nothing is drawn onto the document itself.
const isApproval = (s) => kindOf(s) === "approval";
// Read and sign off: the named person must say they have read it, and that is
// recorded against them. Nothing is drawn on the paper, nothing stamped.
const isReview = (s) => kindOf(s) === "review";
// The one person a stage names. Signature stages have always had one; review
// and approval stages may now have one too, and approval without one keeps its
// original behaviour of stamping on arrival and asking nobody.
const holderOf = (s) => (["signature", "review", "approval"].includes(kindOf(s)) ? (s?.signer_id || null) : null);
// Does this stage wait for its holder before the card moves on? A review
// always does; an approval only once somebody is named, so boards built before
// approvals could name anyone are unaffected.
const waitsForHolder = (s) => isReview(s) || (isApproval(s) && !!holderOf(s));
// Whether to email the person this stage names. Older rows have no column
// value yet, and silence would be the wrong default for a board that has
// always notified.
// What the client sent for the email switch, or what the stage already had.
// Absent means unchanged, not off — a client that knows nothing of the switch
// must never turn it off by saying nothing.
const notifyFrom = (body, current) =>
  (body?.notifyHolder === undefined ? (current ? (notifiesHolder(current) ? 1 : 0) : 1) : (body.notifyHolder ? 1 : 0));

const notifiesHolder = (s) => s?.notify_holder === undefined || s?.notify_holder === null || !!Number(s.notify_holder);

// Everyone a CC stage copies, in a stable order. Empty for any other kind.
// Inactive people drop out here rather than being told about documents.
const ccRecipients = (stageId) => query(
  `SELECT u.id, u.name, u.role FROM ea_stage_cc c JOIN users u ON u.id = c.user_id
    WHERE c.stage_id = ? AND u.active = 1 ORDER BY u.name`, [stageId]);

// The executives a stage tells when a document reaches it (any kind of stage).
const managementRecipients = (stageId) => query(
  `SELECT u.id, u.name, u.role FROM ea_stage_management m JOIN users u ON u.id = m.user_id
    WHERE m.stage_id = ? AND u.active = 1 ORDER BY u.name`, [stageId]);
const notifiesManagement = (s) => !!Number(s?.notify_management || 0);

async function stageOut(s) {
  const signer = s.signer_id ? await queryOne("SELECT id, name FROM users WHERE id = ?", [s.signer_id]) : null;
  const cc = isCc(s) ? await ccRecipients(s.id) : [];
  const management = notifiesManagement(s) ? await managementRecipients(s.id) : [];
  return {
    id: s.id, boardId: s.board_id, name: s.name, position: s.position,
    kind: kindOf(s),
    // Kept so an older client still understands a signature stage.
    requiresSignature: needsSignature(s),
    // `signer` is the ONE person who signs; `ccPeople` is the many who are
    // merely shown it. A CC stage reports its first recipient as `signer` too,
    // so a client from before this change names somebody rather than nobody.
    signer: signer ? { id: signer.id, name: signer.name } : (cc[0] ? { id: cc[0].id, name: cc[0].name } : null),
    ccPeople: cc.map((u) => ({ id: u.id, name: u.name, role: u.role })),
    // The one person this stage names, whatever kind it is — the board shows
    // "Shabbar BS · Signs" from this rather than guessing per kind.
    holder: holderOf(s) && signer ? { id: signer.id, name: signer.name } : null,
    notifyHolder: notifiesHolder(s),
    // Whether a card has to wait here. The board greys "Move to…" on it.
    waitsForHolder: waitsForHolder(s),
    // Executive Management told when a document arrives here.
    notifyManagement: notifiesManagement(s),
    managementPeople: management.map((u) => ({ id: u.id, name: u.name, role: u.role })),
  };
}

// The request a card raised at its latest signature stage, if any.
async function requestFor(d) {
  if (!d.request_id) return null;
  const r = await queryOne("SELECT * FROM requests WHERE id = ?", [d.request_id]);
  if (!r) return null;
  const sg = await queryOne(
    `SELECT u.name FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id JOIN users u ON u.id = sg.user_id
      WHERE st.request_id = ? ORDER BY sg.signer_order LIMIT 1`, [r.id]);
  return { id: r.id, status: r.status, rejectReason: r.reject_reason || null, signerName: sg?.name || null, signedFilePath: r.signed_file_path || null };
}
const isSigned = (rq) => !!(rq && rq.status === "approved" && rq.signedFilePath);

// ============================================================
//   Files for Senior Executive Management
// ============================================================
// Everything an employee has sent for signature to an executive this assistant
// supports — the executives come from the assistant's Delegation links (with
// view access), never a fixed list. The request still goes to the executive
// exactly as before; this is the assistant's view of it, and a card put on a
// board from here (source_request_id) follows it. Confidential documents stay
// out, as everywhere else an assistant looks.
async function myExecutives(assistantId) {
  return query(
    `SELECT u.id, u.name FROM executive_assistants ea JOIN users u ON u.id = ea.executive_id
      WHERE ea.assistant_id = ? AND u.active = 1 AND (ea.can_view IS NULL OR ea.can_view = 1 OR ea.can_dashboard = 1)
      ORDER BY u.name`, [assistantId]);
}

// Pending, non-confidential requests on which any of `execIds` is asked to
// sign — the same test the executive tab uses (assist.js) — leaving out the
// ones this assistant's own boards raised (those are already cards).
async function inboxRequests(assistantId, execIds, onlyId = null) {
  if (!execIds.length) return [];
  const ph = execIds.map(() => "?").join(",");
  return query(
    `SELECT DISTINCT r.* FROM requests r
       LEFT JOIN request_steps st ON st.request_id = r.id
       LEFT JOIN request_step_signers sg ON sg.step_id = st.id
      WHERE r.status = 'pending' AND (r.confidential IS NULL OR r.confidential = 0)
        ${onlyId ? "AND r.id = ?" : ""}
        AND (sg.user_id IN (${ph}) OR r.approver_id IN (${ph})
             OR (r.target_team_id IS NOT NULL AND EXISTS (
                   SELECT 1 FROM signing_authority sa WHERE sa.team_id = r.target_team_id AND sa.user_id IN (${ph}))))
        AND NOT EXISTS (SELECT 1 FROM ea_documents d JOIN ea_boards b ON b.id = d.board_id
                         WHERE d.request_id = r.id AND b.owner_id = ?)
      ORDER BY r.created_at DESC LIMIT 300`,
    [...(onlyId ? [onlyId] : []), ...execIds, ...execIds, ...execIds, assistantId]);
}

// Who sent it, whom they asked (every step, in order), and whose turn it is —
// names only, never addresses.
async function requestSummary(r, myExecIds = []) {
  const requestor = await queryOne("SELECT name FROM users WHERE id = ?", [r.requestor_id]);
  const steps = await query("SELECT id, step_order, status FROM request_steps WHERE request_id = ? ORDER BY step_order", [r.id]);
  const signers = steps.length ? await query(
    `SELECT sg.step_id, sg.signer_order, sg.status, u.id AS user_id, u.name FROM request_step_signers sg
       JOIN request_steps st ON st.id = sg.step_id JOIN users u ON u.id = sg.user_id
      WHERE st.request_id = ? ORDER BY st.step_order, sg.signer_order`, [r.id]) : [];
  const team = r.target_team_id ? await queryOne("SELECT name FROM teams WHERE id = ?", [r.target_team_id]) : null;
  const awaiting = signers.find((s) => s.status === "pending");
  const signed = signers.filter((s) => s.status === "signed").map((s) => s.name);
  return {
    requestId: r.id, status: r.status, fileName: r.file_name, fileType: r.file_type,
    requestType: r.request_type || null, createdAt: Number(r.created_at),
    requestorName: requestor?.name || null, teamName: team?.name || null,
    steps: steps.map((st) => ({
      order: st.step_order, status: st.status,
      signers: signers.filter((s) => s.step_id === st.id)
        .map((s) => ({ name: s.name, status: s.status, mine: myExecIds.includes(s.user_id) })),
    })),
    awaiting: awaiting?.name || null,
    signedBy: signed,
  };
}
const isWaiting = (rq) => !!(rq && (rq.status === "pending" || rq.status === "approved_pending"));

// A review or held-approval stage is satisfied when the person it names has
// signed off on this visit. The notice is the record of the ask, so it is also
// the record of the answer.
async function holderSignedOff(doc, stage) {
  const holderId = holderOf(stage);
  if (!holderId) return true;
  const n = await queryOne(
    "SELECT signed_off_at FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ? AND source = ?",
    [doc.id, stage.id, holderId, "stage"]);
  return !!n?.signed_off_at;
}

// ---------- a route for each document ----------
// The people a document's own route shows something to, still active.
const routePeople = (ids) => (ids.length
  ? query(`SELECT id, name, role FROM users WHERE active = 1 AND id IN (${ids.map(() => "?").join(",")}) ORDER BY name`, ids)
  : Promise.resolve([]));

// What a stage does when nobody has changed it for this document.
async function stageDefaults(s) {
  const action = defaultAction(s);
  return {
    action,
    personId: ["sign", "concern", "approve"].includes(action) ? (holderOf(s) || null) : null,
    peopleIds: action === "inform" ? (await ccRecipients(s.id)).map((u) => u.id) : [],
  };
}
const choiceOfRow = (row) => ({ action: row.action, personId: row.person_id || null, peopleIds: parsePeople(row.people_json) });
const sameChoice = (a, b) => a.action === b.action && (a.personId || null) === (b.personId || null)
  && [...a.peopleIds].sort().join() === [...b.peopleIds].sort().join();

// What routeOut needs, read once per request however many cards are listed:
// each stage's defaults, every document's route rows, and the people named.
const marks = (list) => list.map(() => "?").join(",");
async function routeContext(stages, documentIds) {
  const rowsByDoc = new Map(documentIds.map((id) => [id, {}]));
  if (documentIds.length) {
    const found = await query(
      `SELECT * FROM ea_document_route WHERE document_id IN (${marks(documentIds)})`, documentIds);
    for (const r of found) rowsByDoc.get(r.document_id)[r.stage_id] = r;
  }
  const defaults = new Map(await Promise.all(stages.map(async (s) => [s.id, await stageDefaults(s)])));
  const choices = [...defaults.values(), ...[...rowsByDoc.values()].flatMap((rows) => Object.values(rows).map(choiceOfRow))];
  const ids = [...new Set(choices.flatMap((c) => [c.personId, ...c.peopleIds]).filter(Boolean))];
  // Inactive people are read too: a single named person is shown even when
  // deactivated; readers are filtered to the active ones in routeOut. The map
  // keeps the database's name order.
  const users = ids.length
    ? await query(`SELECT id, name, active FROM users WHERE id IN (${marks(ids)}) ORDER BY name`, ids) : [];
  return { defaults, rowsByDoc, people: new Map(users.map((u) => [u.id, u])) };
}

// Every stage, in order, as this document will meet it. `state` says whether
// the assistant may still change it: only stages AHEAD of the card can be —
// arriving at a stage is the moment its person is asked.
function routeOut(d, stages, ctx) {
  const rows = ctx.rowsByDoc.get(d.id) || {};
  const here = stages.find((s) => s.id === d.stage_id);
  const herePos = here ? Number(here.position) : -1;
  const out = [];
  for (const s of stages) {
    const row = rows[s.id] || null;
    const choice = row ? choiceOfRow(row) : ctx.defaults.get(s.id);
    const person = choice.personId ? ctx.people.get(choice.personId) : null;
    const wanted = new Set(choice.action === "inform" ? choice.peopleIds : []);
    const people = wanted.size ? [...ctx.people.values()].filter((u) => wanted.has(u.id) && Number(u.active) === 1) : [];
    const pos = Number(s.position);
    out.push({
      stageId: s.id, stageName: s.name, position: pos,
      action: choice.action, defaultAction: defaultAction(s), changed: !!row,
      person: person ? { id: person.id, name: person.name } : null,
      people: people.map((u) => ({ id: u.id, name: u.name })),
      state: s.id === d.stage_id ? "current" : pos < herePos ? "passed" : "ahead",
    });
  }
  return out;
}

// `shared` is the route context of a whole list; a single document builds its own.
async function docOut(d, stageById, shared) {
  const rq = await requestFor(d);
  const stages = stageById
    ? Object.values(stageById).sort((a, b) => Number(a.position) - Number(b.position))
    : await boardStages(d.board_id);
  const raw = stageById?.[d.stage_id] || stages.find((s) => s.id === d.stage_id)
    || await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
  const ctx = shared || await routeContext(stages, [d.id]);
  // The stage as THIS paper meets it — its route may differ from the board's.
  const stage = applyRoute(raw, ctx.rowsByDoc.get(d.id)?.[raw?.id]);
  const route = routeOut(d, stages, ctx);
  const by = await queryOne("SELECT name FROM users WHERE id = ?", [d.created_by]);
  // Has THIS visit to a signature stage asked anybody yet? The card's request
  // may belong to an earlier stage — or the stage may only have been set to
  // "Signs" after the card arrived — and then nobody here has been asked.
  const askedHere = needsSignature(stage) ? !!(await arrivalIn(d))?.request_id : false;
  const approvals = await approvalsFor(d.id);
  return {
    id: d.id, boardId: d.board_id, stageId: d.stage_id, title: d.title, note: d.note || "",
    fileName: d.file_name, fileType: d.file_type, createdAt: Number(d.created_at), createdBy: by?.name || null,
    enteredStageAt: Number(d.entered_stage_at), completedAt: d.completed_at ? Number(d.completed_at) : null,
    // Shown on the card only while the card sits on a signature stage; the
    // signed copy stays the current file wherever the card goes afterwards.
    request: askedHere && rq ? { id: rq.id, status: rq.status, rejectReason: rq.rejectReason, signerName: rq.signerName } : null,
    currentFile: isSigned(rq) ? "signed" : "original",
    waitingForSignature: askedHere && isWaiting(rq),
    // On a signature stage that has not asked anyone: the board offers "Send".
    notSent: needsSignature(stage) && !askedHere,
    // On a CC stage the card is never held; what the assistant wants to see is
    // whether the person has actually opened it yet.
    cc: isCc(stage) ? await ccStateFor(d.id, stage.id) : null,
    // On a concern or approval step that names somebody: whether THIS visit's
    // ask has been opened and answered — the guide says who it is waiting for.
    holder: waitsForHolder(stage) ? await holderStateFor(d, stage) : null,
    // Sent for review by hand, independent of any stage — it stays with the
    // card as it moves, because the ask was about the paper, not the step.
    review: await reviewStateFor(d.id),
    // Executive Management told the document is complete, and who has opened it.
    management: await managementStateFor(d.id),
    // Boxes laid out ahead of time, so the board can show how much of the
    // paper is already prepared and the editor can reopen the same layout.
    plannedBoxes: plannedBoxesFor(d),
    // Put on the board from "Files for Senior Executive Management": the
    // employee's request this card follows — who sent it, whose turn it is.
    source: d.source_request_id ? await sourceFor(d.source_request_id) : null,
    // Every stage this paper has been approved at. The WHOLE trail, not just
    // this stage's stamp: the point of marking a stage approved is that the
    // stages after it can see it happened, and when.
    approvals: approvals,
    approvedHere: approvals.some((a) => a.stageId === d.stage_id),
    // Every stage this paper has actually been AT, with when it last arrived.
    // A stage behind the card that is not here was jumped over, not done.
    visited: await visitedFor(d),
    // Who does what at each stage for this paper, and what happens next.
    route,
    next: route.find((r) => r.state === "ahead" && r.action !== "skip") || null,
  };
}

async function sourceFor(requestId) {
  const r = await queryOne("SELECT * FROM requests WHERE id = ?", [requestId]);
  return r ? requestSummary(r) : null;
}

// Tell someone a document is waiting for their eyes at a CC stage.
//
// The notice row is what makes this reportable and what grants them access to
// read the file; the email is a courtesy on top. A re-entry into the same stage
// refreshes the notice and clears viewed_at, because it is a fresh ask about a
// document that may since have been signed by someone else.
//
// The email is deliberately not awaited: a card must still move when SendGrid
// is slow or unconfigured, exactly as the rest of the app treats notification.
// notify false records the ask without emailing: the stage still appears in
// that person's list, they are simply not told by email. The record and the
// notification are separate things, and the switch only governs the second.
async function noticeCc({ doc, stage, person, at, source = "stage", notify = true, asks = null }) {
  if (source === "adhoc") {
    // Belongs to the document rather than a stage, so the unique key cannot
    // catch a repeat — refresh by hand, which is also what makes sending the
    // same person a second time an "ask again" instead of a duplicate row.
    const existing = await queryOne(
      "SELECT id FROM ea_cc_notices WHERE document_id = ? AND user_id = ? AND stage_id IS NULL", [doc.id, person.id]);
    if (existing) {
      await execute("UPDATE ea_cc_notices SET notified_at = ?, viewed_at = NULL WHERE id = ?", [at, existing.id]);
    } else {
      await execute(
        `INSERT INTO ea_cc_notices (id, document_id, stage_id, user_id, notified_at, viewed_at, source)
         VALUES (?, ?, NULL, ?, ?, NULL, 'adhoc')`,
        [uid("eacc"), doc.id, person.id, at]);
    }
  } else {
    await execute(
      `INSERT INTO ea_cc_notices (id, document_id, stage_id, user_id, notified_at, viewed_at, source)
       VALUES (?, ?, ?, ?, ?, NULL, 'stage')
       ON DUPLICATE KEY UPDATE notified_at = VALUES(notified_at), viewed_at = NULL, signed_off_at = NULL`,
      [uid("eacc"), doc.id, stage.id, person.id, at]);
  }
  if (!notify) return;
  const to = await queryOne("SELECT email, name FROM users WHERE id = ?", [person.id]);
  if (!to?.email) return;
  sendEmail({
    to: to.email,
    template: "ea_cc_notice",
    // A one-off review has no stage to name; the email simply says it was
    // shared to read, which is all the reader needs to know either way.
    ctx: { name: to.name, title: doc.title, stageName: source === "adhoc" ? "" : stage?.name, documentId: doc.id, asks },
  }).catch(() => {});
}

// The same 24 hours a request reminder waits. One number and one habit: an
// assistant should not have to learn that nudging a reader works differently
// from nudging a signer.
const CC_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Everyone told to look at this document at this stage, and whether they have.
// A list because a CC stage copies several people, and "two of five have read
// it" is the thing the assistant actually needs to know.
function summariseNotices(rows) {
  if (!rows.length) return null;
  const people = rows.map((n) => ({
    name: n.name, notifiedAt: Number(n.notified_at), viewedAt: n.viewed_at ? Number(n.viewed_at) : null,
    remindedAt: n.reminded_at ? Number(n.reminded_at) : null, reminders: Number(n.reminder_count || 0),
  }));
  const unread = people.filter((p) => !p.viewedAt);
  // When the next nudge is allowed, worked out here so the button can SAY so
  // rather than the assistant discovering it from a refusal.
  const lastReminder = unread.reduce((m, p) => Math.max(m, p.remindedAt || 0), 0);
  return {
    people, notified: people.length, viewed: people.length - unread.length,
    canRemind: unread.length > 0,
    remindableAt: lastReminder ? lastReminder + CC_REMINDER_COOLDOWN_MS : 0,
  };
}

const NOTICE_COLUMNS = `n.notified_at, n.viewed_at, n.reminded_at, n.reminder_count, u.name`;

async function ccStateFor(documentId, stageId) {
  // source = 'stage' only: a one-off review must not be counted as the CC
  // stage having done its job.
  return summariseNotices(await query(
    `SELECT ${NOTICE_COLUMNS} FROM ea_cc_notices n JOIN users u ON u.id = n.user_id
      WHERE n.document_id = ? AND n.stage_id = ? AND n.source = 'stage' ORDER BY u.name`,
    [documentId, stageId]));
}

async function visitedFor(d) {
  const rows = await query(
    "SELECT to_stage_id, MAX(moved_at) AS at FROM ea_movements WHERE document_id = ? GROUP BY to_stage_id", [d.id]);
  const out = Object.fromEntries(rows.map((r) => [r.to_stage_id, Number(r.at)]));
  // The stage it is on always counts, whatever the trail says.
  if (!out[d.stage_id]) out[d.stage_id] = Number(d.entered_stage_at) || 0;
  return out;
}

// The one person a concern / approval step names, and where their answer
// stands on this visit. An answer from an earlier visit does not count: a card
// moved back asks again.
async function holderStateFor(d, stage) {
  const n = await queryOne(
    `SELECT n.notified_at, n.viewed_at, n.signed_off_at, u.name FROM ea_cc_notices n JOIN users u ON u.id = n.user_id
      WHERE n.document_id = ? AND n.stage_id = ? AND n.user_id = ? AND n.source = 'stage'`,
    [d.id, stage.id, holderOf(stage)]);
  if (!n) return null;
  const since = Number(d.entered_stage_at) || 0;
  const done = n.signed_off_at && Number(n.signed_off_at) >= since ? Number(n.signed_off_at) : null;
  return {
    name: n.name, asks: isReview(stage) ? "concern" : "approve",
    notifiedAt: Number(n.notified_at), viewedAt: n.viewed_at ? Number(n.viewed_at) : null, signedOffAt: done,
  };
}

// One-off reviews follow the DOCUMENT, so they are read without a stage and
// stay on the card wherever it goes.
async function reviewStateFor(documentId) {
  return summariseNotices(await query(
    `SELECT ${NOTICE_COLUMNS} FROM ea_cc_notices n JOIN users u ON u.id = n.user_id
      WHERE n.document_id = ? AND n.source = 'adhoc' ORDER BY u.name`, [documentId]));
}

// Executive Management told at a "notify on arrival" stage. Read for the
// DOCUMENT: once told, it stays on the card wherever it goes.
async function managementStateFor(documentId) {
  return summariseNotices(await query(
    `SELECT ${NOTICE_COLUMNS} FROM ea_cc_notices n JOIN users u ON u.id = n.user_id
      WHERE n.document_id = ? AND n.source = 'completion' ORDER BY u.name`, [documentId]));
}

// Tell each chosen executive that a document has reached this stage — which,
// on the last stage, is "the document is complete". The notice puts it in their
// "For your information" list and lets them open it; the email carries the
// current file when it fits. Re-arriving refreshes the notice and emails again.
//
// A notice that already exists for the same person at the same stage for
// another reason (they are also this stage's CC reader or holder) is left as it
// is — that ask stands — and they are still emailed that the document arrived.
async function noticeManagement({ doc, stage, at }) {
  const people = await managementRecipients(stage.id);
  if (!people.length) return;
  const fresh = (await queryOne("SELECT * FROM ea_documents WHERE id = ?", [doc.id])) || doc;
  let attachment = null;
  try {
    const { bytes, signed } = await currentBytes(fresh);
    if (bytes && bytes.length <= MAX_ATTACH_BYTES) {
      const isPdf = fresh.file_type === "pdf";
      const base = String(fresh.file_name || "document").replace(/\.[^.]+$/, "");
      attachment = {
        bytes, type: isPdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename: `${base}${signed ? ".signed" : ""}.${isPdf ? "pdf" : "xlsx"}`,
      };
    }
  } catch { /* no attachment: the email still says it is in SignFlow */ }
  const from = await queryOne("SELECT u.name FROM ea_boards b JOIN users u ON u.id = b.owner_id WHERE b.id = ?", [doc.board_id]);
  for (const person of people) {
    await execute(
      `INSERT INTO ea_cc_notices (id, document_id, stage_id, user_id, notified_at, viewed_at, source)
       VALUES (?, ?, ?, ?, ?, NULL, 'completion')
       ON DUPLICATE KEY UPDATE
         notified_at = IF(source = 'completion', VALUES(notified_at), notified_at),
         viewed_at   = IF(source = 'completion', NULL, viewed_at)`,
      [uid("eacc"), doc.id, stage.id, person.id, at]);
    const to = await queryOne("SELECT email, name FROM users WHERE id = ?", [person.id]);
    if (!to?.email) continue;
    sendEmail({
      to: to.email,
      template: "ea_completion_notice",
      ctx: { name: to.name, title: doc.title, stageName: stage.name, fromName: from?.name || "", documentId: doc.id,
        attached: !!attachment },
      attachments: attachment ? [attachment] : undefined,
    }).catch(() => {});
  }
}

// Every stage this paper has been approved at, oldest first.
//
// Read for the DOCUMENT and not for its current stage: an approval is usually
// the reason a card moved on at all, so the stage it arrives at is exactly
// where it needs to be visible. The stage's name is read now rather than stored
// at the time, so a renamed stage reads by its current name everywhere.
async function approvalsFor(documentId) {
  const rows = await query(
    `SELECT a.stage_id, a.approved_at, s.name AS stage_name, u.name AS by_name
       FROM ea_approvals a
       JOIN ea_stages s ON s.id = a.stage_id
       LEFT JOIN users u ON u.id = a.approved_by
      WHERE a.document_id = ? ORDER BY a.approved_at ASC`, [documentId]);
  return rows.map((a) => ({
    stageId: a.stage_id, stageName: a.stage_name, at: Number(a.approved_at), by: a.by_name || null,
  }));
}

// GET /executives — everyone a signature stage may name.
router.get("/executives", async (req, res, next) => {
  try { res.json({ executives: await signableExecutives() }); } catch (e) { next(e); }
});

// ============================================================
//   boards
// ============================================================
router.get("/boards", async (req, res, next) => {
  try {
    const boards = await query("SELECT * FROM ea_boards WHERE owner_id = ? ORDER BY created_at", [req.user.id]);
    const out = [];
    for (const b of boards) {
      const stages = await boardStages(b.id);
      const counts = await query("SELECT stage_id, COUNT(*) AS n FROM ea_documents WHERE board_id = ? GROUP BY stage_id", [b.id]);
      const countBy = Object.fromEntries(counts.map((c) => [c.stage_id, Number(c.n)]));
      out.push({ id: b.id, name: b.name, createdAt: Number(b.created_at),
        stages: await Promise.all(stages.map(async (s) => ({ ...(await stageOut(s)), count: countBy[s.id] || 0 }))),
        documentCount: Object.values(countBy).reduce((a, n) => a + n, 0) });
    }
    res.json({ boards: out });
  } catch (e) { next(e); }
});

function validName(name, res, what = "board") {
  if (!name) { res.status(400).json({ error: `Give the ${what} a name` }); return false; }
  if (name.length > MAX_NAME) { res.status(400).json({ error: `Keep the ${what} name under ${MAX_NAME} characters` }); return false; }
  return true;
}

router.post("/boards", async (req, res, next) => {
  try {
    const name = tidy(req.body?.name);
    if (!validName(name, res)) return;
    if (await queryOne("SELECT id FROM ea_boards WHERE owner_id = ? AND name = ?", [req.user.id, name]))
      return res.status(409).json({ error: `You already have a board called "${name}"` });
    const id = uid("eab");
    await execute("INSERT INTO ea_boards (id, owner_id, org_id, name, created_at) VALUES (?, ?, ?, ?, ?)", [id, req.user.id, deploymentOrg(), name, Date.now()]);
    res.json({ board: { id, name, stages: [], documentCount: 0 } });
  } catch (e) { next(e); }
});

router.put("/boards/:id", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const name = tidy(req.body?.name);
    if (!validName(name, res)) return;
    const clash = await queryOne("SELECT id FROM ea_boards WHERE owner_id = ? AND name = ? AND id <> ?", [req.user.id, name, b.id]);
    if (clash) return res.status(409).json({ error: `You already have a board called "${name}"` });
    await execute("UPDATE ea_boards SET name = ? WHERE id = ?", [name, b.id]);
    res.json({ board: { id: b.id, name } });
  } catch (e) { next(e); }
});

// A board goes only when nothing is on it — its documents are someone's papers.
router.delete("/boards/:id", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const n = await queryOne("SELECT COUNT(*) AS n FROM ea_documents WHERE board_id = ?", [b.id]);
    if (Number(n.n) > 0) return res.status(409).json({ error: "Remove or finish its documents first" });
    await execute("DELETE FROM ea_boards WHERE id = ?", [b.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// ============================================================
//   stages
// ============================================================
// Reads a stage's kind and its person off a body, checking the person is one we
// are allowed to name. Returns { kind, requiresSignature, signerId } or an error
// string. THE ONLY writer of requires_signature — see the note on the column in
// db.js: stage_kind is the truth, that column is a compatibility shadow for a
// server still running the previous build mid-deploy.
const STAGE_KINDS = ["plain", "signature", "cc", "approval", "review"];
// Replaces a stage's CC list wholesale. Rewriting rather than diffing keeps
// "who is copied" a single statement of fact; the notices already sent are
// untouched, because being told about a document is a thing that happened.
async function setStageCc(stageId, userIds) {
  await execute("DELETE FROM ea_stage_cc WHERE stage_id = ?", [stageId]);
  for (const uid_ of userIds) {
    await execute("INSERT IGNORE INTO ea_stage_cc (stage_id, user_id) VALUES (?, ?)", [stageId, uid_]);
  }
}
// The "tell Executive Management" switch and its list. Unsent fields keep what
// the stage already has, so an older client editing a stage cannot switch it off.
async function managementSettings(body, current = null) {
  const on = body.notifyManagement === undefined ? notifiesManagement(current) : !!body.notifyManagement;
  if (!on) return { on: false, ids: [] };
  let ids = body.managementUserIds;
  if (ids === undefined) ids = current ? (await managementRecipients(current.id)).map((u) => u.id) : [];
  const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
  if (!unique.length) return "Tick who in Executive Management should be told";
  const already = new Set(current ? (await managementRecipients(current.id)).map((u) => u.id) : []);
  for (const id of unique) {
    const ok = already.has(id) ? await stillSignable(id) : await signableExecutive(id);
    if (!ok) return "Choose from the Executive Management";
  }
  return { on: true, ids: unique };
}
async function setStageManagement(stageId, userIds) {
  await execute("DELETE FROM ea_stage_management WHERE stage_id = ?", [stageId]);
  for (const id of userIds) {
    await execute("INSERT IGNORE INTO ea_stage_management (stage_id, user_id) VALUES (?, ?)", [stageId, id]);
  }
}

async function signatureSettings(req, body, current = null) {
  // An older client sends requiresSignature and knows nothing of kinds; a newer
  // one sends kind. Accept both, and let kind win when it is given.
  let kind = body.kind === undefined
    ? (body.requiresSignature === undefined ? kindOf(current) : (body.requiresSignature ? "signature" : "plain"))
    : String(body.kind);
  if (!STAGE_KINDS.includes(kind)) return "Choose what this stage asks for";
  // Neither of these asks anything of anybody, so neither names a person. An
  // approval stage is written with requires_signature 0 like any other: the
  // whole point is that nothing is signed there.
  if (kind === "plain") return { kind, requiresSignature: 0, signerId: null, ccUserIds: [] };

  // An approval stage MAY name the person who approves. Without one it behaves
  // exactly as it always has: arriving stamps the card and asks nobody. With
  // one, the card waits for them.
  if (kind === "approval") {
    const who = body.signerId === undefined ? (current?.signer_id || null) : (body.signerId || null);
    if (who) {
      const ok = who === current?.signer_id ? await stillSignable(who) : await signableExecutive(who);
      if (!ok) return "Choose from the Executive Management";
    }
    return { kind, requiresSignature: 0, signerId: who, ccUserIds: [] };
  }

  // A CC stage copies MANY people; a signature stage has exactly one signer,
  // because the request it raises has exactly one signer. Different shapes on
  // purpose rather than one field pretending to serve both.
  if (kind === "cc") {
    let ids = body.ccUserIds;
    // Accept the single-person shapes too: an older client sends signerId, and
    // a stage made before CC stages could hold a list still has one.
    if (ids === undefined) {
      ids = body.signerId !== undefined
        ? (body.signerId ? [body.signerId] : [])
        : (current ? (await ccRecipients(current.id)).map((u) => u.id) : []);
    }
    const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))];
    if (!unique.length) return "Choose who should see the document at this stage";
    // Someone already copied here may stay; anyone added must be an executive.
    const already = new Set(current ? (await ccRecipients(current.id)).map((u) => u.id) : []);
    for (const id of unique) {
      const ok = already.has(id) ? await stillSignable(id) : await signableExecutive(id);
      if (!ok) return "Choose from the Executive Management";
    }
    return { kind, requiresSignature: 0, signerId: null, ccUserIds: unique };
  }

  // signature and review both name exactly one person; only signature asks
  // for a signature on the page.
  const signerId = body.signerId === undefined ? current?.signer_id : (body.signerId || null);
  if (!signerId) {
    return kind === "review"
      ? "Choose whose concern is needed at this stage"
      : "Choose whose signature this stage needs";
  }
  // The stage's existing signer may stay; a new one must be an executive.
  const ok = signerId === current?.signer_id ? await stillSignable(signerId) : await signableExecutive(signerId);
  if (!ok) return "Choose from the Executive Management";
  return { kind, requiresSignature: kind === "signature" ? 1 : 0, signerId, ccUserIds: [] };
}

router.post("/boards/:id/stages", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const name = tidy(req.body?.name);
    if (!validName(name, res, "stage")) return;
    if (await queryOne("SELECT id FROM ea_stages WHERE board_id = ? AND name = ?", [b.id, name]))
      return res.status(409).json({ error: `This board already has a stage called "${name}"` });
    const sig = await signatureSettings(req, req.body || {});
    if (typeof sig === "string") return res.status(400).json({ error: sig });
    const mgmt = await managementSettings(req.body || {});
    if (typeof mgmt === "string") return res.status(400).json({ error: mgmt });
    const last = await queryOne("SELECT COALESCE(MAX(position), 0) AS p FROM ea_stages WHERE board_id = ?", [b.id]);
    const id = uid("eas");
    await execute("INSERT INTO ea_stages (id, board_id, name, position, stage_kind, requires_signature, signer_id, notify_holder, notify_management, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, b.id, name, Number(last.p) + 1, sig.kind, sig.requiresSignature, sig.signerId, notifyFrom(req.body, null), mgmt.on ? 1 : 0, Date.now()]);
    await setStageCc(id, sig.ccUserIds);
    await setStageManagement(id, mgmt.ids);
    res.json({ stage: { ...(await stageOut(await queryOne("SELECT * FROM ea_stages WHERE id = ?", [id]))), count: 0 } });
  } catch (e) { next(e); }
});

router.put("/stages/:id", async (req, res, next) => {
  try {
    const s = await myStage(req.user.id, req.params.id);
    if (!s) return res.status(404).json({ error: "Not found" });
    const name = req.body?.name === undefined ? s.name : tidy(req.body.name);
    if (!validName(name, res, "stage")) return;
    const clash = await queryOne("SELECT id FROM ea_stages WHERE board_id = ? AND name = ? AND id <> ?", [s.board_id, name, s.id]);
    if (clash) return res.status(409).json({ error: `This board already has a stage called "${name}"` });
    const sig = await signatureSettings(req, req.body || {}, s);
    if (typeof sig === "string") return res.status(400).json({ error: sig });
    const mgmt = await managementSettings(req.body || {}, s);
    if (typeof mgmt === "string") return res.status(400).json({ error: mgmt });
    await execute("UPDATE ea_stages SET name = ?, stage_kind = ?, requires_signature = ?, signer_id = ?, notify_holder = ?, notify_management = ? WHERE id = ?",
      [name, sig.kind, sig.requiresSignature, sig.signerId, notifyFrom(req.body, s), mgmt.on ? 1 : 0, s.id]);
    await setStageCc(s.id, sig.ccUserIds);
    await setStageManagement(s.id, mgmt.ids);
    const n = await queryOne("SELECT COUNT(*) AS n FROM ea_documents WHERE stage_id = ?", [s.id]);
    res.json({ stage: { ...(await stageOut(await queryOne("SELECT * FROM ea_stages WHERE id = ?", [s.id]))), count: Number(n.n) } });
  } catch (e) { next(e); }
});

// A card completes only on reaching the last stage, so whichever stage is last
// after stages move or go cannot stay skipped for any document: it falls back
// to the board's own setting.
const clearSkipOnLastStage = (boardId) => execute(
  `DELETE FROM ea_document_route WHERE action = 'skip'
      AND stage_id = (SELECT id FROM ea_stages WHERE board_id = ? ORDER BY position DESC LIMIT 1)`, [boardId]);

router.delete("/stages/:id", async (req, res, next) => {
  try {
    const s = await myStage(req.user.id, req.params.id);
    if (!s) return res.status(404).json({ error: "Not found" });
    const n = await queryOne("SELECT COUNT(*) AS n FROM ea_documents WHERE stage_id = ?", [s.id]);
    if (Number(n.n) > 0) return res.status(409).json({ error: "Move its documents to another stage first" });
    await execute("DELETE FROM ea_stages WHERE id = ?", [s.id]);
    // Close the gap so positions stay 1..n.
    const rest = await boardStages(s.board_id);
    for (let i = 0; i < rest.length; i++) await execute("UPDATE ea_stages SET position = ? WHERE id = ?", [i + 1, rest[i].id]);
    await clearSkipOnLastStage(s.board_id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// PUT /boards/:id/stages/order { stageIds } — the full list, in the new order.
router.put("/boards/:id/stages/order", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const ids = Array.isArray(req.body?.stageIds) ? req.body.stageIds.map(String) : null;
    const current = (await boardStages(b.id)).map((s) => s.id);
    if (!ids || ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id)))
      return res.status(400).json({ error: "Send every stage of the board, once, in the new order" });
    for (let i = 0; i < ids.length; i++) await execute("UPDATE ea_stages SET position = ? WHERE id = ?", [i + 1, ids[i]]);
    await clearSkipOnLastStage(b.id);
    res.json({ stages: await Promise.all((await boardStages(b.id)).map(stageOut)) });
  } catch (e) { next(e); }
});

// ============================================================
//   documents
// ============================================================
router.get("/boards/:id/documents", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const stages = await boardStages(b.id);
    const stageById = Object.fromEntries(stages.map((s) => [s.id, s]));
    const docs = await query("SELECT * FROM ea_documents WHERE board_id = ? ORDER BY entered_stage_at ASC", [b.id]);
    const ctx = await routeContext(stages, docs.map((d) => d.id));
    res.json({ documents: await Promise.all(docs.map((d) => docOut(d, stageById, ctx))) });
  } catch (e) { next(e); }
});

// POST /boards/:id/documents  multipart: file, title, note — into the first stage.
router.post("/boards/:id/documents", upload.single("file"), async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const stages = await boardStages(b.id);
    const first = stages[0];
    if (!first) return res.status(400).json({ error: "Add a stage to the board first" });
    // A document may be filed straight into the stage it is actually at —
    // papers do not always arrive at the beginning. No stageId still means the
    // first stage, so every existing caller behaves exactly as before.
    const wanted = String(req.body?.stageId || "").trim();
    const landing = wanted ? stages.find((s) => s.id === wanted) : first;
    if (!landing) return res.status(400).json({ error: "Choose a stage on this board" });
    // The guided "Add a paper" sends the paper's own path and every signature
    // box WITH the file (owner, 2026-12-27), so what each step does and where
    // each person signs are settled before anybody is asked. Both are optional:
    // without them the board's own stages apply, as they always have.
    const routeList = parseJsonField(req.body?.route);
    if (routeList !== null && !Array.isArray(routeList)) return res.status(400).json({ error: "Send the steps to change as a list" });
    const plan = parseJsonField(req.body?.plannedBoxes);
    if (plan !== null && (typeof plan !== "object" || Array.isArray(plan))) return res.status(400).json({ error: "Send the boxes for each stage" });
    const file = req.file;
    if (!file) return res.status(400).json({ error: "file is required" });
    const tooBig = uploadSizeError(file);
    if (tooBig) return res.status(413).json({ error: tooBig });
    const ext = (file.originalname.split(".").pop() || "").toLowerCase();
    if (!["pdf", "xlsx", "xls"].includes(ext)) return res.status(400).json({ error: "Only PDF or Excel accepted" });
    const fileType = ext === "pdf" ? "pdf" : "xlsx";
    const title = tidy(req.body?.title) || tidy(file.originalname.replace(/\.[^.]+$/, ""));
    if (title.length > MAX_TITLE) return res.status(400).json({ error: `Keep the title under ${MAX_TITLE} characters` });
    const note = String(req.body?.note || "").trim().slice(0, 2000);
    const id = uid("ead");
    const storedName = await writeStored("documents", `${id}.${ext}`, file.buffer,
      { contentType: ext === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const now = Date.now();
    // Created in the FIRST stage and then entered into the landing stage, even
    // when they are the same. enterStage is what raises a signature request and
    // sends a CC notice, so routing the creation through it is what stops an
    // upload into a signature stage from sitting there with nobody asked.
    await execute(
      `INSERT INTO ea_documents (id, board_id, stage_id, title, note, file_name, file_path, file_type, request_id, created_by, created_at, entered_stage_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)`,
      [id, b.id, first.id, title, note, file.originalname, storedName, fileType, req.user.id, now, now]);
    let doc = await queryOne("SELECT * FROM ea_documents WHERE id = ?", [id]);
    // Nothing has been asked of anyone until enterStage succeeds, so a refusal
    // on the way there leaves no half-made card behind.
    const discard = async (bad) => {
      await execute("DELETE FROM ea_document_route WHERE document_id = ?", [id]);
      await execute("DELETE FROM ea_documents WHERE id = ?", [id]);
      await deleteStored("documents", storedName).catch(() => {});
      return res.status(bad.status).json({ error: bad.error });
    };
    // Not yet anywhere, so every stage — the first included — may be changed.
    if (routeList) {
      const bad = await applyRouteChanges({ d: doc, list: routeList, stages, herePos: -1, userId: req.user.id });
      if (bad) return discard(bad);
    }
    if (plan) {
      const bad = await savePlannedBoxes({ d: doc, body: plan, stages });
      if (bad) return discard(bad);
      doc = await queryOne("SELECT * FROM ea_documents WHERE id = ?", [id]);
    }
    const rows = await routeRows(id);
    // The landing stage as THIS paper meets it.
    const to = applyRoute(landing, rows[landing.id]);
    if (to.skip) return discard({ status: 400, error: `This document skips "${landing.name}" — choose the step it starts at` });
    const boxes = parseBoxes(req.body?.boxes);
    // Filed straight into a signature stage IS sending it, and from there it
    // moves on by itself — so every later signatory needs a box first.
    if (needsSignature(to)) {
      const later = await stagesWithoutBoxes(doc, stages, rows, Number(landing.position), boxes.length ? { [landing.id]: boxes } : {});
      const missing = await missingBoxesError(later.filter((s) => s.id !== landing.id));
      if (missing) {
        return discard({ status: 400, error: `${missing.replace(/ — open "Signature boxes".*$/, "")} — file it into an earlier stage, place every signature box, then send it.` });
      }
    }
    // `from: null` — a card being created has skipped nothing, however far
    // along the board it is filed.
    const bad = await enterStage({ doc, from: null, to, boxes, actor: req.user, at: now });
    if (bad) return discard(bad);
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [id])) });
  } catch (e) { next(e); }
});

// The card's current bytes: the signed copy once its latest request is
// approved, the upload otherwise.
export async function currentBytes(d) {
  const rq = await requestFor(d);
  if (isSigned(rq)) return { bytes: await readStored("signed", rq.signedFilePath), signed: true };
  // A card following an employee's request shows that request's signed copy
  // once the executive has signed it.
  if (d.source_request_id) {
    const src = await queryOne("SELECT status, signed_file_path FROM requests WHERE id = ?", [d.source_request_id]);
    if (src?.signed_file_path && !/\.json$/i.test(src.signed_file_path)) {
      return { bytes: await readStored("signed", src.signed_file_path), signed: true };
    }
  }
  return { bytes: await readStored("documents", d.file_path), signed: false };
}

// ---------- GET /inbox — Files for Senior Executive Management ----------
router.get("/inbox", async (req, res, next) => {
  try {
    const execs = await myExecutives(req.user.id);
    const ids = execs.map((e) => e.id);
    const rows = await inboxRequests(req.user.id, ids);
    // Which of these are already cards on one of this assistant's boards.
    const placed = rows.length ? await query(
      `SELECT d.id, d.source_request_id, b.id AS board_id, b.name AS board_name, s.name AS stage_name
         FROM ea_documents d JOIN ea_boards b ON b.id = d.board_id JOIN ea_stages s ON s.id = d.stage_id
        WHERE b.owner_id = ? AND d.source_request_id IN (${rows.map(() => "?").join(",")})`,
      [req.user.id, ...rows.map((r) => r.id)]) : [];
    const items = [];
    for (const r of rows) {
      const p = placed.find((x) => x.source_request_id === r.id);
      items.push({
        ...(await requestSummary(r, ids)),
        onBoard: p ? { documentId: p.id, boardId: p.board_id, boardName: p.board_name, stageName: p.stage_name } : null,
      });
    }
    res.json({ executives: execs, items });
  } catch (e) { next(e); }
});

// ---------- POST /inbox/:requestId/board { boardId, stageId } ----------
// Put an employee's request on one of this assistant's boards, as a card that
// follows it. Into a stage that does not itself ask for a signature: asking
// another executive to sign is moving the card to a signing stage afterwards,
// where the box is placed — the same as for any card.
router.post("/inbox/:requestId/board", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, String(req.body?.boardId || ""));
    if (!b) return res.status(400).json({ error: "Choose one of your boards" });
    const stages = await boardStages(b.id);
    const landing = stages.find((s) => s.id === String(req.body?.stageId || "")) || stages.find((s) => !needsSignature(s));
    if (!landing) return res.status(400).json({ error: "Add a stage to the board first" });
    if (needsSignature(landing)) {
      return res.status(400).json({ error: `"${landing.name}" asks for a signature — put it in another stage, then move it there when it should be signed` });
    }
    const execs = await myExecutives(req.user.id);
    const [r] = await inboxRequests(req.user.id, execs.map((e) => e.id), req.params.requestId);
    if (!r) return res.status(404).json({ error: "This document is not among the files sent to your executives" });
    const already = await queryOne(
      `SELECT b.name FROM ea_documents d JOIN ea_boards b ON b.id = d.board_id WHERE b.owner_id = ? AND d.source_request_id = ?`,
      [req.user.id, r.id]);
    if (already) return res.status(409).json({ error: `Already on your board "${already.name}"` });

    // The card keeps its own copy of the file as it stands now; it shows the
    // signed copy once the executive signs (currentBytes).
    const bytes = r.signed_file_path && !/\.json$/i.test(r.signed_file_path)
      ? await readStored("signed", r.signed_file_path)
      : await readStored("documents", r.file_path);
    const ext = r.file_type === "pdf" ? "pdf" : "xlsx";
    const id = uid("ead");
    const storedName = await writeStored("documents", `${id}.${ext}`, bytes,
      { contentType: ext === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const now = Date.now();
    const title = tidy(String(r.file_name || "Document").replace(/\.[^.]+$/, "")).slice(0, MAX_TITLE) || "Document";
    await execute(
      `INSERT INTO ea_documents (id, board_id, stage_id, title, note, file_name, file_path, file_type, request_id, created_by, created_at, entered_stage_at, completed_at, source_request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?)`,
      [id, b.id, stages[0].id, title, String(r.note || "").slice(0, 2000), r.file_name, storedName, r.file_type, req.user.id, now, now, r.id]);
    const doc = await queryOne("SELECT * FROM ea_documents WHERE id = ?", [id]);
    const bad = await enterStage({ doc, from: null, to: landing, boxes: null, actor: req.user, at: now });
    if (bad) {
      await execute("DELETE FROM ea_documents WHERE id = ?", [id]);
      await deleteStored("documents", storedName).catch(() => {});
      return res.status(bad.status).json({ error: bad.error });
    }
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [id])) });
  } catch (e) { next(e); }
});

router.get("/documents/:id/file", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const { bytes } = await currentBytes(d);
    res.setHeader("Content-Type", d.file_type === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(d.file_name)}`);
    res.send(bytes);
  } catch (e) { next(e); }
});

router.put("/documents/:id", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const title = req.body?.title === undefined ? d.title : tidy(req.body.title);
    if (!title || title.length > MAX_TITLE) return res.status(400).json({ error: `Give the document a title under ${MAX_TITLE} characters` });
    const note = req.body?.note === undefined ? d.note : String(req.body.note || "").trim().slice(0, 2000);
    await execute("UPDATE ea_documents SET title = ?, note = ? WHERE id = ?", [title, note, d.id]);
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// Removing a card removes the upload and its trail; a request it raised is a
// real request and stays. Not while an executive is being asked to sign it.
router.delete("/documents/:id", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const rq = await requestFor(d);
    if (isWaiting(rq)) return res.status(409).json({ error: `Waiting for ${rq.signerName || "the signatory"} to sign — withdraw that request first` });
    await execute("DELETE FROM ea_documents WHERE id = ?", [d.id]);
    deleteStored("documents", d.file_path).catch(() => {});
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// POST /documents/:id/move { toStageId, boxes? }
// Entering a signature stage needs the signature box(es) and raises the request;
// leaving one needs the request to be settled.
// Entering a stage has to mean the same thing however the card got there — by
// being dragged, by "Move to…", or by being uploaded straight into it. One
// helper, used by the move route and the upload route both, so a signature can
// never be raised on one path and quietly skipped on the other.
//
// Returns an { status, error } object to refuse, or null when it has done the
// work. `from` is null for a card that is only now being created.
// `at` matters more than it looks: the dashboard measures a card's total life
// from created_at but its per-stage dwell from movement timestamps, so if a
// card is created at one instant and its first movement written at the next,
// the two disagree by however long the insert took. The upload route passes
// the timestamp it already used, which keeps them identical.
// Where to fix a stage that can no longer ask anybody.
const fixHint = (s) => (s?.route_changed ? "edit the route for this document" : "edit the stage");

// Asks a signature stage's signatory to sign this card: raises the ordinary
// direct request (which is what puts it in their queue and emails them).
// Returns { raised } or { status, error }. Shared by entering a stage and by
// "Send" for a card that is already sitting in one.
async function raiseSignature({ doc, to, boxes, actor }) {
  // Boxes supplied now win; otherwise fall back to ones planned in advance
  // for this stage. That fallback IS the point of planning them: the card
  // reaches the stage and simply goes, without stopping to ask again.
  const planned = plannedBoxesFor(doc)[to.id];
  const list = Array.isArray(boxes) && boxes.length ? boxes
    : (Array.isArray(planned) ? planned : []);
  if (!list.length || list.some((b) => ["x", "y", "w", "h"].some((k) => typeof b?.[k] !== "number")))
    return { status: 400, error: "Place the signature box on the document first" };
  // A stage already set up keeps its signer, even one chosen before the
  // signatory list was narrowed to Executive Management.
  const signer = to.signer_id && await stillSignable(to.signer_id);
  if (!signer) return { status: 400, error: `This stage's signatory is no longer available — ${fixHint(to)}` };
  const { bytes } = await currentBytes(doc);
  const ext = doc.file_type === "pdf" ? "pdf" : "xlsx";
  try {
    const raised = await raiseDirectRequest({
      user: actor,
      file: { buffer: bytes, originalname: doc.file_name },
      ext, fileType: doc.file_type, note: doc.note || "",
      signers: [{ userId: signer.id, boxes: list.map((b) => ({ page: Number(b.page) || 1, x: b.x, y: b.y, w: b.w, h: b.h })), dateFields: [] }],
      requestType: "document",
      // Final the moment they sign: the card moves on as soon as its stage is
      // done, and a 1-hour window would hold it there for an hour (owner,
      // 2026-12-24: "documents flowing upon completion of the tasks").
      instantApproval: 1,
      retain: false, // the card keeps reading this request's signed copy
    });
    return { raised };
  } catch (e) {
    if (e instanceof DirectRequestError) return { status: e.status, error: e.message };
    throw e;
  }
}

// The move that brought the card into the stage it is in now — whose
// request_id says whether this visit has asked anybody to sign yet.
const arrivalIn = (doc) => queryOne(
  "SELECT id, request_id FROM ea_movements WHERE document_id = ? AND to_stage_id = ? ORDER BY moved_at DESC LIMIT 1",
  [doc.id, doc.stage_id]);

async function enterStage({ doc, from, to, boxes, actor, at }) {
  let raised = null;

  if (needsSignature(to)) {
    const r = await raiseSignature({ doc, to, boxes, actor });
    if (!r.raised) return r;
    raised = r.raised;
  }

  const stages = await boardStages(doc.board_id);
  const now = at || Date.now();

  if (isCc(to)) {
    // Everyone on the stage, not the first of them. A stage whose people have
    // all been deactivated would silently copy nobody, so that is refused —
    // the assistant should know the stage no longer does anything.
    // This paper's own readers when its route names them; else the stage's.
    const people = to.route_people ? await routePeople(to.route_people) : await ccRecipients(to.id);
    if (!people.length) return { status: 400, error: `Nobody on this stage can be shown the document any more — ${fixHint(to)}` };
    for (const person of people) await noticeCc({ doc, stage: to, person, at: now, notify: notifiesHolder(to) });
  }

  // A stage that NAMES somebody and waits for them: review always, approval
  // once a holder is named. The person is asked through the same notice the CC
  // reader already uses, so there is one inbox and one read-state, not two.
  if (waitsForHolder(to)) {
    const holderId = holderOf(to);
    const person = holderId ? await queryOne("SELECT id, name, email FROM users WHERE id = ? AND active = 1", [holderId]) : null;
    if (!person) {
      return { status: 400, error: `The person this stage names is no longer active — ${fixHint(to)}` };
    }
    await noticeCc({ doc, stage: to, person, at: now, notify: notifiesHolder(to), asks: isReview(to) ? "concern" : "approve" });
  }

  if (isApproval(to) && !holderOf(to)) {
    // Nobody is named, so arriving IS the decision — the behaviour this stage
    // has always had, kept exactly so boards built before approvals could name
    // anyone do not suddenly stall waiting for a person who does not exist.
    //
    // A card sent back and round again re-approves: the stamp says when this
    // stage last passed it, which is the question the trail is asked.
    await execute(
      `INSERT INTO ea_approvals (id, document_id, stage_id, approved_at, approved_by) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE approved_at = VALUES(approved_at), approved_by = VALUES(approved_by)`,
      [uid("eaa"), doc.id, to.id, now, actor.id]);
  }

  // Which stages did the card jump straight over? Only a FORWARD move skips
  // anything — going back is revisiting, not skipping — and only the stages
  // strictly between the two. Without this a skipped stage is indistinguishable
  // from one the card simply has not reached yet.
  const fromPos = from ? Number(from.position) : null;
  const toPos = Number(to.position);
  const skipped = fromPos !== null && toPos > fromPos
    ? stages.filter((s) => Number(s.position) > fromPos && Number(s.position) < toPos).map((s) => s.id)
    : [];

  const last = stages.at(-1);
  await execute(
    "UPDATE ea_documents SET stage_id = ?, entered_stage_at = ?, request_id = COALESCE(?, request_id), completed_at = ? WHERE id = ?",
    [to.id, now, raised?.id || null, last && last.id === to.id ? now : null, doc.id]);
  await execute(
    `INSERT INTO ea_movements (id, document_id, from_stage_id, to_stage_id, moved_at, moved_by, request_id, skipped_stage_ids)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [uid("eam"), doc.id, from?.id || null, to.id, now, actor.id, raised?.id || null,
      skipped.length ? JSON.stringify(skipped) : null]);

  // Arrived. Now tell Executive Management, if this stage says to — after the
  // move is written, so "it reached this stage" is already true when they look.
  if (notifiesManagement(to)) await noticeManagement({ doc, stage: to, at: now });
  return null;
}

// ---------- every box placed before the card goes ----------
// The card moves on by itself (below), so it must never arrive at a signature
// stage with nowhere to put the signature. Owner, 2026-12-24: the assistant
// cannot send it on until every signatory still ahead has a box.
// `fromPos`: the first stage that counts. `extra`: boxes handed in with this
// very request, keyed by stage id (a move's own boxes count for its target).
async function stagesWithoutBoxes(d, stages, rows, fromPos, extra = {}) {
  const planned = plannedBoxesFor(d);
  const has = (id) => (Array.isArray(extra[id]) && extra[id].length) || (Array.isArray(planned[id]) && planned[id].length);
  return stages
    .filter((s) => Number(s.position) >= fromPos)
    .map((s) => applyRoute(s, rows[s.id]))
    .filter((s) => needsSignature(s) && !has(s.id));
}

async function missingBoxesError(list) {
  if (!list.length) return null;
  const names = [];
  for (const s of list) {
    const u = s.signer_id ? await queryOne("SELECT name FROM users WHERE id = ?", [s.signer_id]) : null;
    names.push(u?.name || s.name);
  }
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Place the signature box for ${who} first — open "Signature boxes" on the paper. Every signatory needs a box before it is sent, because the paper moves on by itself.`;
}

// ---------- moving on by itself ----------
// Owner, 2026-12-24: "the document should be moved once that action for that
// particular stage is completed". A stage is complete when:
//   Signs    — this visit's signature request is fully signed (approved);
//   Concern  — the named person gave their concern on this visit;
//   Approves — the named person approved on this visit;
//   Reads    — everyone shown it on this visit has opened it.
// A stage nobody acts on ("a step on the way", or an approval naming nobody)
// is never complete: the card waits there for the assistant (owner's choice).
// "This visit" matters: a card moved back to a stage asks again, and an answer
// from the earlier visit must not wave it straight through.
async function stageDone(d, stage) {
  if (!stage || stage.skip) return false;
  const since = Number(d.entered_stage_at) || 0;
  if (needsSignature(stage)) {
    const arrival = await arrivalIn(d);
    if (!arrival?.request_id) return false;
    const rq = await queryOne("SELECT status FROM requests WHERE id = ?", [arrival.request_id]);
    return rq?.status === "approved";
  }
  if (waitsForHolder(stage)) {
    const n = await queryOne(
      "SELECT signed_off_at FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ? AND source = 'stage'",
      [d.id, stage.id, holderOf(stage)]);
    return !!n?.signed_off_at && Number(n.signed_off_at) >= since;
  }
  if (isCc(stage)) {
    const r = await queryOne(
      `SELECT COUNT(*) AS asked, SUM(viewed_at IS NOT NULL) AS seen FROM ea_cc_notices
        WHERE document_id = ? AND stage_id = ? AND source = 'stage' AND notified_at >= ?`,
      [d.id, stage.id, since]);
    return Number(r?.asked) > 0 && Number(r.seen) === Number(r.asked);
  }
  return false;
}

async function advanceOnce(docId) {
  const d = await queryOne("SELECT * FROM ea_documents WHERE id = ?", [docId]);
  if (!d || d.completed_at) return null;
  const stages = await boardStages(d.board_id);
  const rows = await routeRows(d.id);
  const i = stages.findIndex((s) => s.id === d.stage_id);
  if (i < 0 || i === stages.length - 1) return null;
  const here = applyRoute(stages[i], rows[stages[i].id]);
  if (!(await stageDone(d, here))) return null;
  // The next stage this paper actually visits: skipped ones are passed over
  // (and recorded as skipped by enterStage).
  const nextRaw = stages.slice(i + 1).find((s) => rows[s.id]?.action !== "skip");
  if (!nextRaw) return null;
  const next = applyRoute(nextRaw, rows[nextRaw.id]);
  // Sending is refused without every box, but a stage can be set to "Signs"
  // after the card left. Then it waits here for the assistant to place one.
  if ((await stagesWithoutBoxes(d, [nextRaw], rows, -Infinity)).length) return { waiting: "box", stageId: next.id };
  // The assistant who owns the board is who asks the next signatory, exactly
  // as when they move the card by hand.
  const owner = await queryOne(
    "SELECT u.* FROM ea_boards b JOIN users u ON u.id = b.owner_id WHERE b.id = ? AND u.active = 1", [d.board_id]);
  if (!owner) return null;
  const bad = await enterStage({ doc: d, from: here, to: next, boxes: null, actor: await hydrateUser(owner) });
  if (bad) {
    console.warn(`[ea-advance] ${d.id} stays at "${here.name}": ${bad.error}`);
    return { waiting: "error", error: bad.error };
  }
  console.log(`[ea-advance] ${d.id} "${here.name}" done -> "${next.name}"`);
  return { moved: next.id };
}

// One at a time per card: the reader's click and the scheduler's sweep can
// arrive together, and two of them must not both move it.
const advancing = new Map();
export function advanceIfDone(docId) {
  if (deploymentOrg() !== "hqhb" || !docId) return Promise.resolve(null);
  const prev = advancing.get(docId) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => advanceOnce(docId));
  const tail = run.catch(() => {}).finally(() => { if (advancing.get(docId) === tail) advancing.delete(docId); });
  advancing.set(docId, tail);
  return run;
}

// A signature finished anywhere moves its card on at once; the sweep below is
// the safety net.
onRequestFinalised.add(async (requestId) => {
  const docs = await query("SELECT id FROM ea_documents WHERE request_id = ? AND completed_at IS NULL", [requestId]);
  for (const { id } of docs) await advanceIfDone(id);
});

// Every unfinished card — run by the scheduler, so a signature finished by any
// route (the signing screen, an email link, the 1-hour window closing) moves
// the card within a tick, and cards already complete at release move too.
export async function advanceAllDone() {
  if (deploymentOrg() !== "hqhb") return;
  const docs = await query("SELECT id FROM ea_documents WHERE completed_at IS NULL");
  for (const { id } of docs) {
    try { await advanceIfDone(id); } catch (e) { console.error("[ea-advance]", id, e.message); }
  }
}

// ---------- a route for each document ----------
// GET: every stage as this paper will meet it.
router.get("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const stages = await boardStages(d.board_id);
    res.json({ route: routeOut(d, stages, await routeContext(stages, [d.id])) });
  } catch (e) { next(e); }
});

// Checks and stores what some stages do for ONE paper. Stages not listed keep
// their current choice; a choice equal to the stage's own setting is stored as
// "no change". `herePos` is the position of the stage the card is on — only
// stages after it may change. A paper that is only now being created has not
// been anywhere, so its caller passes -1 and every stage is open to it.
// Returns { status, error } to refuse, or null once written.
async function applyRouteChanges({ d, list, stages, herePos, userId }) {
  if (list.length > stages.length) return { status: 400, error: "Too many stages in one request" };
  const rows = await routeRows(d.id);
  const writes = [];
  const seen = new Set();
  for (const item of list) {
    const s = stages.find((x) => x.id === String(item?.stageId || ""));
    if (!s) return { status: 400, error: "Choose a stage on this board" };
    if (seen.has(s.id)) return { status: 400, error: `"${s.name}" is listed twice` };
    seen.add(s.id);
    const action = String(item?.action || "");
    if (!ROUTE_ACTIONS.includes(action)) return { status: 400, error: `Choose what happens at "${s.name}"` };
    const wantsPerson = ["sign", "concern", "approve"].includes(action);
    // Blank or non-string ids name nobody, so they never count as a choice.
    const personId = typeof item?.personId === "string" ? item.personId.trim() : "";
    const peopleIds = action === "inform" && Array.isArray(item?.peopleIds)
      ? [...new Set(item.peopleIds.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()))] : [];
    if (peopleIds.length > 50) return { status: 400, error: `Choose at most 50 people at "${s.name}"` };
    const choice = { action, personId: wantsPerson && personId ? personId : null, peopleIds };
    const defaults = await stageDefaults(s);
    const current = rows[s.id] ? choiceOfRow(rows[s.id]) : defaults;
    if (sameChoice(choice, current)) continue;

    // Only stages ahead of the card. Arriving is when its person is asked.
    if (Number(s.position) <= herePos) {
      return { status: 409, error: s.id === d.stage_id
        ? `The card is at "${s.name}" now — move it back to change this stage`
        : `"${s.name}" is behind the card — move it back to change this stage` };
    }
    // The card completes only on reaching the board's last stage.
    if (action === "skip" && s.id === stages[stages.length - 1].id) {
      return { status: 400, error: `"${s.name}" is the last stage — a document must finish there, so it cannot be skipped` };
    }
    if ((action === "sign" || action === "concern") && !choice.personId) {
      return { status: 400, error: `Choose who ${action === "sign" ? "signs" : "gives their concern"} at "${s.name}"` };
    }
    if (action === "inform" && !choice.peopleIds.length) {
      return { status: 400, error: `Choose who is shown it at "${s.name}"` };
    }
    // Executive Management only (owner, 2026-10-31) — except the person the
    // stage itself already names, who keeps working ("chosen earlier").
    const grandfathered = new Set([defaults.personId, ...defaults.peopleIds].filter(Boolean));
    for (const id of [choice.personId, ...choice.peopleIds].filter(Boolean)) {
      if (grandfathered.has(id) ? !(await stillSignable(id)) && !(await signableExecutive(id)) : !(await signableExecutive(id))) {
        return { status: 400, error: `Only Executive Management can be named at "${s.name}"` };
      }
    }
    writes.push({ s, choice, isDefault: sameChoice(choice, defaults) });
  }

  const at = Date.now();
  for (const { s, choice, isDefault } of writes) {
    if (isDefault) {
      await execute("DELETE FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [d.id, s.id]);
    } else {
      await execute(
        `INSERT INTO ea_document_route (document_id, stage_id, action, person_id, people_json, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE action = VALUES(action), person_id = VALUES(person_id), people_json = VALUES(people_json),
                                 updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)`,
        [d.id, s.id, choice.action, choice.personId, choice.action === "inform" ? JSON.stringify(choice.peopleIds) : null, at, userId]);
    }
  }
  await dropPlannedBoxes(d, writes.filter((w) => w.choice.action !== "sign").map((w) => w.s.id));
  return null;
}

// PUT { stages: [{ stageId, action, personId?, peopleIds? }] } — change what
// some stages do for THIS paper.
router.put("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const list = Array.isArray(req.body?.stages) ? req.body.stages : null;
    if (!list) return res.status(400).json({ error: "Send the stages to change" });
    const stages = await boardStages(d.board_id);
    const here = stages.find((s) => s.id === d.stage_id);
    const bad = await applyRouteChanges({ d, list, stages, herePos: here ? Number(here.position) : -1, userId: req.user.id });
    if (bad) return res.status(bad.status).json({ error: bad.error });
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// DELETE — every stage AHEAD of the card back to the board's own setting.
// Stages already passed keep their record of what was done there.
router.delete("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const here = await queryOne("SELECT position FROM ea_stages WHERE id = ?", [d.stage_id]);
    await execute(
      `DELETE r FROM ea_document_route r JOIN ea_stages s ON s.id = r.stage_id
        WHERE r.document_id = ? AND s.position > ?`, [d.id, here ? Number(here.position) : -1]);
    // Ahead of the card, each stage is now the board's own again.
    const herePos = here ? Number(here.position) : -1;
    await dropPlannedBoxes(d, (await boardStages(d.board_id))
      .filter((s) => Number(s.position) > herePos && !needsSignature(s)).map((s) => s.id));
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// ---------- lay out every signature box up front ----------
// A paper that three people must sign has three boxes to place. Asked for one
// at a time, days apart, the assistant never sees them together and cannot tell
// whether the third will land on top of the second. This places them all on one
// view of the page, and each stage uses its own when the card arrives.
//
// The whole plan is replaced on every save: it is a layout, and a layout is
// stated as a whole rather than accumulated.
// Returns { status, error } to refuse, or null once the plan is stored.
async function savePlannedBoxes({ d, body, stages }) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { status: 400, error: "Send the boxes for each stage" };
  }
  const rows = await routeRows(d.id);
  const out = {};
  for (const [stageId, boxes] of Object.entries(body)) {
    const stage = stages.find((s) => s.id === stageId);
    // Only a signature stage has anything to do with a box. Refusing rather
    // than ignoring, so a plan can never silently lose part of itself.
    if (!stage) return { status: 400, error: "Choose a stage on this board" };
    if (!needsSignature(applyRoute(stage, rows[stage.id]))) {
      return { status: 400, error: `"${stage.name}" does not ask for a signature on this document` };
    }
    const list = Array.isArray(boxes) ? boxes : [];
    if (list.some((b) => !validBox(b))) return { status: 400, error: "A signature box is missing its position" };
    // An empty list means "no plan for this stage" — the card will ask when
    // it gets there, exactly as before.
    if (list.length) {
      out[stageId] = list.map((b) => ({
        page: Number(b.page) || 1, x: b.x, y: b.y, w: b.w, h: b.h,
      }));
    }
  }
  await execute("UPDATE ea_documents SET planned_boxes_json = ? WHERE id = ?",
    [Object.keys(out).length ? JSON.stringify(out) : null, d.id]);
  return null;
}

router.put("/documents/:id/planned-boxes", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const bad = await savePlannedBoxes({ d, body: req.body?.boxesByStage, stages: await boardStages(d.board_id) });
    if (bad) return res.status(bad.status).json({ error: bad.error });
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// ---------- send this one paper to someone to READ ----------
// A CC stage copies everyone who passes through it, which is right for a step
// that always needs an extra pair of eyes and wrong for "this particular paper
// should be seen by Taha". Making a stage for a one-off distorts the board.
//
// Deliberately NOT tied to the stage the card happens to be on: the ask is
// about the document, so it stays with it as it moves.
router.post("/documents/:id/review", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const ids = [...new Set((Array.isArray(req.body?.userIds) ? req.body.userIds : []).map(String).filter(Boolean))];
    if (!ids.length) return res.status(400).json({ error: "Choose who should review it" });

    const people = [];
    for (const id of ids) {
      const person = await signableExecutive(id);
      if (!person) return res.status(400).json({ error: "Choose from the Executive Management" });
      people.push(person);
    }

    const now = Date.now();
    for (const person of people) await noticeCc({ doc: d, stage: null, person, at: now, source: "adhoc" });
    res.json({ sent: people.length, document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// ---------- nudge whoever has not opened it ----------
// A CC stage never holds the card, which is the point of it — and also why a
// document can sit read by nobody while the board looks perfectly healthy. The
// assistant can ask again.
//
// Only the people who have NOT opened it are written to. Reminding someone who
// already read the paper is how a reminder becomes noise that gets filtered.
router.post("/documents/:id/cc-remind", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const raw = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
    const stage = applyRoute(raw, (await routeRows(d.id))[raw?.id]);

    // Everyone still owing a read on THIS card: the people its current CC
    // stage copied, and anyone it was sent to for review by hand. One button,
    // because an assistant chasing a document does not care which of the two
    // routes asked them.
    //
    // Notices from a CC stage the card has since LEFT are not chased: that ask
    // belonged to a step the paper has moved past.
    const unread = await query(
      `SELECT n.*, u.email, u.name FROM ea_cc_notices n JOIN users u ON u.id = n.user_id
        WHERE n.document_id = ? AND n.viewed_at IS NULL AND u.active = 1
          AND (n.source = 'adhoc' OR (n.source = 'stage' AND n.stage_id = ?))`,
      [d.id, isCc(stage) ? stage.id : ""]);
    if (!unread.length) return res.status(400).json({ error: "Nobody is waiting to read this one" });

    // Cooldown measured per NOTICE, so adding a sixth person to a stage does
    // not have to wait out a reminder the other five were sent.
    const now = Date.now();
    const due = unread.filter((n) => !n.reminded_at || now - Number(n.reminded_at) >= CC_REMINDER_COOLDOWN_MS);
    if (!due.length) {
      const soonest = Math.min(...unread.map((n) => Number(n.reminded_at)));
      const hrs = Math.ceil((CC_REMINDER_COOLDOWN_MS - (now - soonest)) / 3600000);
      return res.status(429).json({ error: `Next reminder allowed in ${hrs} hour(s)` });
    }

    for (const n of due) {
      await execute("UPDATE ea_cc_notices SET reminded_at = ?, reminder_count = reminder_count + 1 WHERE id = ?", [now, n.id]);
      if (!n.email) continue;
      sendEmail({
        to: n.email,
        template: "ea_cc_notice",
        // The same template, told it is a second ask: one place holds the
        // wording for "please read this", whether it is the first time or not.
        // A one-off review has no stage to name, so it is not given one.
        ctx: {
          name: n.name, title: d.title, documentId: d.id, reminder: true,
          stageName: n.source === "adhoc" ? "" : (stage?.name || ""),
        },
      }).catch(() => {});
    }
    res.json({ reminded: due.length, document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

router.post("/documents/:id/move", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const to = await myStage(req.user.id, String(req.body?.toStageId || ""));
    if (!to || to.board_id !== d.board_id) return res.status(400).json({ error: "Choose a stage on this board" });
    if (to.id === d.stage_id) return res.status(400).json({ error: "The document is already there" });
    const from = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
    // Both stages as THIS paper meets them.
    const rows = await routeRows(d.id);
    const fromHere = applyRoute(from, rows[from?.id]);
    const toThere = applyRoute(to, rows[to.id]);
    const rq = await requestFor(d);

    // A signature stage still holds the card until it is signed. A CC stage
    // never does — being asked to read something is not a gate.
    if (needsSignature(fromHere) && isWaiting(rq)) {
      return res.status(409).json({ error: `Waiting for ${rq.signerName || "the signatory"} to sign` });
    }
    // The same hold, for a stage that asks someone to read and sign off, or to
    // approve. A card does not leave until they have.
    if (waitsForHolder(fromHere) && !(await holderSignedOff(d, fromHere))) {
      const who = await queryOne("SELECT name FROM users WHERE id = ?", [holderOf(fromHere)]);
      return res.status(409).json({ error: `Waiting for ${who?.name || "the person named here"} at "${from.name}"` });
    }

    // Forward means it is on its way, and from here it moves on by itself, so
    // every signatory from the target onward needs a box first. Going back is
    // revisiting and is never blocked.
    const boxes = parseBoxes(req.body?.boxes);
    if (Number(to.position) > Number(from?.position ?? -Infinity)) {
      const stages = await boardStages(d.board_id);
      const missing = await missingBoxesError(
        await stagesWithoutBoxes(d, stages, rows, Number(to.position), boxes.length ? { [to.id]: boxes } : {}));
      if (missing) return res.status(400).json({ error: missing });
    }

    const bad = await enterStage({ doc: d, from: fromHere, to: toThere, boxes, actor: req.user });
    if (bad) return res.status(bad.status).json({ error: bad.error });
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// POST /documents/:id/send { boxes? } — ask the signatory of the stage the card
// is ALREADY in. Entering a stage is what used to be the only trigger, so a card
// that was there before the stage was set to "Signs" (or whose boxes were placed
// afterwards) sat in it and nobody was ever asked (owner, 2026-10-31).
router.post("/documents/:id/send", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const raw = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
    const rows = await routeRows(d.id);
    const stage = applyRoute(raw, rows[raw?.id]);
    if (!needsSignature(stage)) return res.status(400).json({ error: `"${stage?.name}" does not ask for a signature — move the card to a stage that does` });
    const arrival = await arrivalIn(d);
    if (arrival?.request_id) {
      const rq = await requestFor({ request_id: arrival.request_id });
      // Rejected or withdrawn may be asked again; anything else already went.
      if (rq && !["rejected", "withdrawn"].includes(rq.status)) {
        return res.status(409).json({ error: isWaiting(rq) ? `Already sent — waiting for ${rq.signerName || "the signatory"} to sign` : "Already signed at this stage" });
      }
    }
    // Every signatory from here on needs a box: after this one signs, the card
    // moves on by itself.
    const sendBoxes = parseBoxes(req.body?.boxes);
    const missing = await missingBoxesError(await stagesWithoutBoxes(
      d, await boardStages(d.board_id), rows, Number(raw.position), sendBoxes.length ? { [raw.id]: sendBoxes } : {}));
    if (missing) return res.status(400).json({ error: missing });
    const r = await raiseSignature({ doc: d, to: stage, boxes: sendBoxes, actor: req.user });
    if (!r.raised) return res.status(r.status).json({ error: r.error });
    await execute("UPDATE ea_documents SET request_id = ? WHERE id = ?", [r.raised.id, d.id]);
    // Recorded on the arrival, so this visit now counts as asked.
    if (arrival) await execute("UPDATE ea_movements SET request_id = ? WHERE id = ?", [r.raised.id, arrival.id]);
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// ---------- approved at this stage ----------
// Marking a card approved writes down a decision that happened somewhere else —
// in a meeting, on paper, over the phone. It is NOT a signature: a signature
// stage still asks its signatory and still holds the card until they sign.
//
// The stamp is per (document, stage), so the trail travels with the card and
// the stage it moves to can see who approved it before, and when.
//
// The reply names the stage that comes next, because approving is almost always
// the moment a card is ready to move on — but moving it is a second decision,
// and the client asks before taking it.
router.post("/documents/:id/approve", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const stage = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
    if (!stage) return res.status(400).json({ error: "This card is not on a stage" });
    const already = await queryOne("SELECT approved_at FROM ea_approvals WHERE document_id = ? AND stage_id = ?", [d.id, stage.id]);
    if (already) return res.status(409).json({ error: `Already marked approved at "${stage.name}"` });

    const at = Date.now();
    await execute(
      "INSERT INTO ea_approvals (id, document_id, stage_id, approved_at, approved_by) VALUES (?, ?, ?, ?, ?)",
      [uid("eaa"), d.id, stage.id, at, req.user.id]);

    // What the card could do next. A signature stage that is still waiting
    // holds the card whatever anybody approves, so say so rather than offering
    // a move the move route would refuse.
    const stages = await boardStages(d.board_id);
    const rows = await routeRows(d.id);
    const next = stages.find((s) => Number(s.position) > Number(stage.position) && rows[s.id]?.action !== "skip") || null;
    const rq = await requestFor(d);
    const here = applyRoute(stage, rows[stage.id]);
    let heldBy = needsSignature(here) && isWaiting(rq) ? (rq.signerName || "the signatory") : null;
    if (!heldBy && waitsForHolder(here) && !(await holderSignedOff(d, here))) {
      heldBy = (await queryOne("SELECT name FROM users WHERE id = ?", [holderOf(here)]))?.name || "the person named here";
    }
    res.json({
      document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])),
      approvedAt: at,
      nextStage: next ? { id: next.id, name: next.name, kind: kindOf(applyRoute(next, rows[next.id])) } : null,
      heldBy,
    });
  } catch (e) { next(e); }
});

// Undo the stamp for the stage the card is on. A mis-click should not be a
// permanent part of the record; the trail is the assistant's own account of
// what happened, and they are the one correcting it.
router.delete("/documents/:id/approve", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const gone = await execute("DELETE FROM ea_approvals WHERE document_id = ? AND stage_id = ?", [d.id, d.stage_id]);
    if (!gone?.affectedRows) return res.status(404).json({ error: "This card is not marked approved here" });
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// ============================================================
//   dashboard — where each document sat, and for how long
// ============================================================
// Everything here is derived from ea_movements: a card's time in a stage runs
// from the move that brought it there to the next move (or now). A completed
// card's clock stops at completed_at, so its final stage shows no dwell time.
router.get("/boards/:id/dashboard", async (req, res, next) => {
  try {
    const b = await myBoard(req.user.id, req.params.id);
    if (!b) return res.status(404).json({ error: "Not found" });
    const stages = await boardStages(b.id);
    const docs = await query("SELECT * FROM ea_documents WHERE board_id = ? ORDER BY created_at ASC", [b.id]);
    const now = Date.now();
    const perStage = Object.fromEntries(stages.map((s) => [s.id, {
      id: s.id, name: s.name, kind: kindOf(s), requiresSignature: needsSignature(s),
      count: 0, sumMs: 0, spells: 0, maxMs: 0, oldestMs: 0,
      // A stage can be reported on for being passed over as much as for being
      // sat in — "nobody ever stops here" is a finding about the flow.
      skippedCount: 0, ccNotified: 0, ccViewed: 0,
      // How many papers were signed off here. A stage everything passes through
      // unapproved is a different finding from one that approves everything.
      approvedCount: 0,
    }]));
    // Every CC notice on this board, read once rather than per card.
    const notices = await query(
      // Stage notices only. A one-off review is a decision about one paper, not
      // evidence that a stage is doing its job — counting it under a stage
      // would overstate how well the flow itself works.
      `SELECT n.*, u.name AS user_name FROM ea_cc_notices n
         JOIN ea_documents d ON d.id = n.document_id
         JOIN users u ON u.id = n.user_id
        WHERE d.board_id = ? AND n.source = 'stage' ORDER BY u.name`, [b.id]);
    const noticesByDoc = {};
    for (const n of notices) {
      (noticesByDoc[n.document_id] ||= []).push(n);
      const agg = perStage[n.stage_id];
      if (agg) { agg.ccNotified += 1; if (n.viewed_at) agg.ccViewed += 1; }
    }
    // Every approval on this board, read once rather than per card.
    const stamps = await query(
      `SELECT a.document_id, a.stage_id, a.approved_at, u.name AS by_name
         FROM ea_approvals a
         JOIN ea_documents d ON d.id = a.document_id
         LEFT JOIN users u ON u.id = a.approved_by
        WHERE d.board_id = ? ORDER BY a.approved_at ASC`, [b.id]);
    const stampsByDoc = {};
    for (const a of stamps) {
      (stampsByDoc[a.document_id] ||= []).push(a);
      const agg = perStage[a.stage_id];
      if (agg) agg.approvedCount += 1;
    }
    const out = [];
    for (const d of docs) {
      const moves = await query("SELECT * FROM ea_movements WHERE document_id = ? ORDER BY moved_at ASC, id ASC", [d.id]);
      const end = d.completed_at ? Number(d.completed_at) : now;
      const dwell = Object.fromEntries(stages.map((s) => [s.id, 0]));
      const skipped = new Set();
      for (let i = 0; i < moves.length; i++) {
        const start = Number(moves[i].moved_at);
        const stop = i + 1 < moves.length ? Number(moves[i + 1].moved_at) : end;
        const ms = Math.max(0, stop - start);
        if (dwell[moves[i].to_stage_id] !== undefined) dwell[moves[i].to_stage_id] += ms;
        const agg = perStage[moves[i].to_stage_id];
        if (agg) { agg.sumMs += ms; agg.spells += 1; agg.maxMs = Math.max(agg.maxMs, ms); }
        for (const id of parseBoxes(moves[i].skipped_stage_ids)) {
          if (typeof id === "string") skipped.add(id);
        }
      }
      // Counted per DOCUMENT, not per move: a card that skipped a stage twice
      // is still one paper that went around it.
      for (const id of skipped) { const agg = perStage[id]; if (agg) agg.skippedCount += 1; }
      const cur = perStage[d.stage_id];
      if (cur) { cur.count += 1; if (!d.completed_at) cur.oldestMs = Math.max(cur.oldestMs, now - Number(d.entered_stage_at)); }
      const rq = await requestFor(d);
      out.push({
        id: d.id, title: d.title, fileName: d.file_name, createdAt: Number(d.created_at), completedAt: d.completed_at ? Number(d.completed_at) : null,
        currentStageId: d.stage_id, enteredStageAt: Number(d.entered_stage_at), totalMs: Math.max(0, end - Number(d.created_at)),
        stages: stages.map((s) => {
          const stamp = (stampsByDoc[d.id] || []).find((a) => a.stage_id === s.id);
          return {
            stageId: s.id, ms: dwell[s.id], skipped: skipped.has(s.id),
            approvedAt: stamp ? Number(stamp.approved_at) : null,
            approvedBy: stamp?.by_name || null,
          };
        }),
        skippedStageIds: [...skipped],
        cc: (noticesByDoc[d.id] || []).map((n) => ({
          stageId: n.stage_id, name: n.user_name, notifiedAt: Number(n.notified_at), viewedAt: n.viewed_at ? Number(n.viewed_at) : null,
        })),
        signerName: rq?.signerName || null, requestStatus: rq?.status || null,
      });
    }
    res.json({
      board: { id: b.id, name: b.name },
      stages: stages.map((s) => {
        const a = perStage[s.id];
        return {
          id: s.id, name: s.name, kind: a.kind, requiresSignature: a.requiresSignature,
          count: a.count, avgMs: a.spells ? Math.round(a.sumMs / a.spells) : 0, maxMs: a.maxMs, oldestMs: a.oldestMs,
          skippedCount: a.skippedCount, ccNotified: a.ccNotified, ccViewed: a.ccViewed,
          approvedCount: a.approvedCount,
        };
      }),
      documents: out,
    });
  } catch (e) { next(e); }
});

export default router;
