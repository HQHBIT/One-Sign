import { query, execute, queryOne } from "./db.js";
import { notifyUser } from "./notify.js";
import { notifyRouteOfCompletion } from "./workflowComplete.js";
import { advanceAllDone } from "./routes/ea-flow.js";

const WINDOW_MS = parseInt(process.env.APPROVAL_WINDOW_MS || "3600000", 10);

async function tick() {
  const cutoff = Date.now() - WINDOW_MS;
  const rows = await query(
    "SELECT * FROM requests WHERE status = 'approved_pending' AND approved_at <= ?",
    [cutoff]
  );
  if (rows.length === 0) return;

  const nowTs = Date.now();
  for (const r of rows) {
    await execute("UPDATE requests SET status = 'approved', finalized_at = ? WHERE id = ?", [nowTs, r.id]);
    const requestor = await queryOne("SELECT * FROM users WHERE id = ?", [r.requestor_id]);
    const approver  = await queryOne("SELECT * FROM users WHERE id = ?", [r.approver_id]);
    try {
      await notifyUser({
        user: requestor,
        requestId: r.id,
        template: "approved",
        ctx: {
          requestorName: requestor?.name,
          fileName: r.file_name,
          approverName: approver?.name,
          requestId: r.id
        }
      });
    } catch (e) { console.error("[scheduler] email failure", e); }
    notifyRouteOfCompletion(r.id).catch((e) => console.error("[scheduler] route email failure", e));
    console.log(`[scheduler] Finalised request ${r.id}`);
  }
}

export function startScheduler() {
  setInterval(() => { tick().catch(e => console.error("[scheduler]", e)); }, 30_000);
  tick().catch(e => console.error("[scheduler]", e));
  // Document flow (HQHB): a card whose stage is complete moves on by itself —
  // signed, concern given, approved, or read by everyone (owner, 2026-12-24).
  // The first sweep, at start-up, also moves cards that were already complete.
  setInterval(() => { advanceAllDone().catch(e => console.error("[ea-advance]", e)); }, 30_000);
  advanceAllDone().catch(e => console.error("[ea-advance]", e));
  console.log(`[scheduler] Running. Approval window: ${WINDOW_MS / 1000}s`);
}
