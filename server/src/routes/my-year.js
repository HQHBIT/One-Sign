// ============================================================
//   MY YEAR — GET /api/my-year (HQHB only)
//   ------------------------------------------------------------
//   The signed-in person's own year, for the short animated story shown once
//   after sign-in and kept in the profile menu. Read only, and only ever about
//   req.user: there is no way to ask for anybody else's.
//
//   GET /api/my-year/praise: thanks for those who did most. People are compared
//   here, on the server; each is told only their own place, never another's.
// ============================================================
import express from "express";
import { authRequired } from "../auth.js";
import { query, queryOne } from "../db.js";
import { deploymentOrg } from "../org.js";
import { rankYear, shapeYear, yearStart } from "../myYear.js";

const router = express.Router();
const YEAR = 2026;
export const STORY_ID = `my-${YEAR}`;               // remembered in feature_views, like the What's new videos
export const PRAISE_ID = `${STORY_ID}-praise`;     // remembered once the person has closed the card
const AUTO_UNTIL = Date.UTC(YEAR + 1, 1, 1);        // after January it no longer opens by itself

// Signing is one at a time, so a document reached its signer when it was sent, when
// the person before them signed, or when it came back corrected, whichever is last.
const onRouteSql = (whose) => `
  SELECT sg.user_id AS signer, st.request_id, r.requestor_id, t.name AS team_name, sg.signed_at,
         GREATEST(r.created_at,
           COALESCE((SELECT MAX(g2.signed_at) FROM request_step_signers g2 JOIN request_steps s2 ON s2.id = g2.step_id
                      WHERE s2.request_id = st.request_id AND g2.id <> sg.id AND g2.signed_at <= sg.signed_at), 0),
           COALESCE((SELECT MAX(rr.resubmitted_at) FROM request_recommendations rr
                      WHERE rr.request_id = st.request_id AND rr.resubmitted_at <= sg.signed_at), 0)) AS started_at
    FROM request_step_signers sg
    JOIN request_steps st ON st.id = sg.step_id
    JOIN requests r ON r.id = st.request_id
    LEFT JOIN users q ON q.id = r.requestor_id
    LEFT JOIN teams t ON t.id = q.team_id
   WHERE sg.user_id ${whose} AND sg.status = 'signed' AND sg.signed_at >= ? AND sg.signed_at < ?`;
// Team requests signed by one approver have no route rows.
const singleSql = (whose) => `
  SELECT r.approver_id AS signer, r.id AS request_id, r.requestor_id, t.name AS team_name, r.approved_at AS signed_at, r.created_at AS started_at
    FROM requests r LEFT JOIN users q ON q.id = r.requestor_id LEFT JOIN teams t ON t.id = q.team_id
   WHERE r.approver_id ${whose} AND r.status IN ('approved','approved_pending') AND r.approved_at >= ? AND r.approved_at < ?
     AND NOT EXISTS (SELECT 1 FROM request_steps s WHERE s.request_id = r.id)`;

router.get("/", authRequired, async (req, res, next) => {
  try {
    if (deploymentOrg() !== "hqhb") return res.json({ available: false });
    const me = req.user.id, from = yearStart(YEAR), to = yearStart(YEAR + 1);
    const [sent, onRoute, single, rejected, returned, seen] = await Promise.all([
      query(`SELECT r.id, r.status, r.created_at, r.approved_at, r.approver_id, u.name AS approver_name
               FROM requests r LEFT JOIN users u ON u.id = r.approver_id
              WHERE r.requestor_id = ? AND r.created_at >= ? AND r.created_at < ?`, [me, from, to]),
      query(onRouteSql("= ?"), [me, from, to]),
      query(singleSql("= ?"), [me, from, to]),
      // Undoing my own approval inside the hour is also stored as a rejection; it is not one.
      query(`SELECT id, rejected_at AS at FROM requests
              WHERE approver_id = ? AND status = 'rejected' AND rejected_at >= ? AND rejected_at < ?
                AND NOT (requestor_id <=> ?) AND COALESCE(reject_reason, '') <> 'Withdrawn within 1h window'`, [me, from, to, me]),
      query(`SELECT request_id AS id, MAX(requested_at) AS at FROM request_recommendations
              WHERE requested_by = ? AND requested_at >= ? AND requested_at < ? GROUP BY request_id`, [me, from, to]),
      queryOne("SELECT 1 AS y FROM feature_views WHERE user_id = ? AND feature_id = ?", [me, STORY_ID]),
    ]);
    const story = shapeYear({ userId: me, year: YEAR, sent, signed: [...onRoute, ...single], rejected, returned });
    res.set("Cache-Control", "no-store");
    res.json({ ...story, id: STORY_ID, show: story.available && !seen && Date.now() < AUTO_UNTIL });
  } catch (e) { next(e); }
});

// Everybody's figures together, worked out at most once an hour.
const PEOPLE = "IN (SELECT id FROM users WHERE active = 1 AND org_id = 'hqhb' AND role <> 'admin')";
let board = null, boardAt = 0;
function ranking() {
  if (board && Date.now() - boardAt < 3600_000) return board;
  const from = yearStart(YEAR), to = yearStart(YEAR + 1);
  boardAt = Date.now();
  board = Promise.all([
    query(`SELECT requestor_id AS id, COUNT(*) AS n FROM requests WHERE requestor_id ${PEOPLE} AND created_at >= ? AND created_at < ? GROUP BY requestor_id`, [from, to]),
    query(onRouteSql(PEOPLE), [from, to]),
    query(singleSql(PEOPLE), [from, to]),
  ]).then(([sent, onRoute, single]) => rankYear({ sent, signed: [...onRoute, ...single] }));
  board.catch(() => { board = null; });                       // try again on the next visit
  return board;
}

router.get("/praise", authRequired, async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    if (deploymentOrg() !== "hqhb" || Date.now() >= AUTO_UNTIL) return res.json({ awards: [] });
    if (await queryOne("SELECT 1 AS y FROM feature_views WHERE user_id = ? AND feature_id = ?", [req.user.id, PRAISE_ID])) return res.json({ awards: [] });
    res.json({ id: PRAISE_ID, year: YEAR, awards: (await ranking()).get(req.user.id) || [] });
  } catch (e) { next(e); }
});

export default router;
