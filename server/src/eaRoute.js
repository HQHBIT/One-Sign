// ============================================================
//   A ROUTE FOR EACH DOCUMENT  (EA Document flow, HQHB)
//   ------------------------------------------------------------
//   A stage on an assistant's board has a usual person and a usual action.
//   Real papers differ: at the same stage one needs a signature, another only
//   the person's concern (agreement, no signature), a third should skip it, and
//   sometimes a different executive must act (owner, 2026-12-22).
//
//   ea_document_route holds one row per (document, stage) the assistant
//   changed. applyRoute() lays that row over the stage and returns something
//   shaped exactly like an ea_stages row, so every helper that already reads a
//   stage (needsSignature, holderOf, waitsForHolder, …) keeps working when it is
//   handed the EFFECTIVE stage. No row: the stage itself, untouched — every
//   card from before this feature behaves exactly as it did.
// ============================================================
import { query, queryOne } from "./db.js";

// "hold" is a holding step that asks nobody (a plain stage).
export const ROUTE_ACTIONS = ["hold", "sign", "concern", "approve", "inform", "skip"];

const KIND_OF_ACTION = { hold: "plain", sign: "signature", concern: "review", approve: "approval", inform: "cc", skip: "plain" };
const ACTION_OF_KIND = { plain: "hold", signature: "sign", review: "concern", approval: "approve", cc: "inform" };

// Same fallback as ea-flow.js kindOf: a row written before stage_kind existed.
const stageKind = (s) => s?.stage_kind || (s?.requires_signature ? "signature" : "plain");

export const kindForAction = (action) => KIND_OF_ACTION[action] || "plain";
export const defaultAction = (stage) => ACTION_OF_KIND[stageKind(stage)] || "hold";

export function parsePeople(v) {
  try {
    const p = JSON.parse(v || "[]");
    return Array.isArray(p) ? p.filter((x) => typeof x === "string") : [];
  } catch { return []; }
}

/** The stage as THIS document sees it. Never mutates `stage`. */
export function applyRoute(stage, row) {
  if (!stage || !row) return stage;
  if (row.action === "skip") {
    // Dragged onto a skipped stage anyway: it asks nobody.
    return { ...stage, stage_kind: "plain", requires_signature: 0, signer_id: null, route_people: null, skip: true, route_changed: true };
  }
  return {
    ...stage,
    stage_kind: kindForAction(row.action),
    requires_signature: row.action === "sign" ? 1 : 0,
    signer_id: ["sign", "concern", "approve"].includes(row.action) ? (row.person_id || null) : null,
    route_people: row.action === "inform" ? parsePeople(row.people_json) : null,
    skip: false,
    route_changed: true,
  };
}

/** Every row of one document's route, keyed by stage id. */
export async function routeRows(documentId) {
  const rows = await query("SELECT * FROM ea_document_route WHERE document_id = ?", [documentId]);
  return Object.fromEntries(rows.map((r) => [r.stage_id, r]));
}

/** One stage with one document's choice applied. */
export async function effectiveStage(documentId, stage) {
  if (!stage) return stage;
  const row = await queryOne("SELECT * FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [documentId, stage.id]);
  return applyRoute(stage, row);
}
