import { useRef, useState } from "react";
import { Lock, MapPin, RotateCcw, ChevronDown } from "lucide-react";
import { api } from "../../api.js";
import { useConfirmation } from "../../lib/useConfirm.jsx";
import { ModalShell } from "../../components/ModalShell.jsx";
import { withCurrent } from "./time.js";
import { ACTIONS_OFFERED, ACTION_LABEL, needsPerson, takesPerson, routeSentence } from "./route.js";

// Route for this document (owner, 2026-12-22): every stage of the board, as
// THIS paper will meet it. For each stage ahead of the card the assistant
// picks what happens — Sign, Concern, Approve, For information, Skip — and who
// does it, and reads one sentence saying exactly what that means. The board's
// stages are not changed; they are only the defaults.
export function RouteSettings({ doc, executives, onSaved, onClose }) {
  const [rows, setRows] = useState(() => (doc.route || []).map((r) => ({
    ...r, personId: r.person?.id || "", peopleIds: (r.people || []).map((p) => p.id),
  })));
  const [openPeople, setOpenPeople] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const confirm = useConfirmation();
  // Escape reaches this dialog and the confirmation on top of it: while the
  // question is open it must only answer the question, not discard the edits.
  const asking = useRef(false);
  const close = () => { if (!asking.current) onClose(); };

  const known = [...executives, ...(doc.route || []).flatMap((r) => [r.person, ...(r.people || [])]).filter(Boolean)];
  const nameOf = (id) => known.find((x) => x.id === id)?.name || "";
  const patch = (stageId, p) => { setErr(null); setRows((rs) => rs.map((r) => (r.stageId === stageId ? { ...r, ...p } : r))); };
  // The sentence reads the row as it is being edited, names included.
  const view = (r) => ({
    action: r.action,
    person: r.personId ? { id: r.personId, name: nameOf(r.personId) } : null,
    people: r.peopleIds.map((id) => ({ id, name: nameOf(id) })),
  });

  // Only what the assistant changed is checked and sent: an untouched stage
  // that names nobody must not block the save.
  const init = Object.fromEntries((doc.route || []).map((r) => [r.stageId, r]));
  const isDirty = (r) => {
    const o = init[r.stageId];
    if (!o || r.state !== "ahead") return false;
    if (r.action !== o.action) return true;
    if (takesPerson(r.action)) return r.personId !== (o.person?.id || "");
    if (r.action !== "inform") return false;
    const was = new Set((o.people || []).map((p) => p.id));
    return r.peopleIds.length !== was.size || r.peopleIds.some((id) => !was.has(id));
  };

  const save = async () => {
    const dirty = rows.filter(isDirty);
    if (!dirty.length) return onClose();
    const noOne = dirty.find((r) => needsPerson(r.action) && !r.personId);
    if (noOne) return setErr(`Choose who ${noOne.action === "sign" ? "signs" : "gives their concern"} at "${noOne.stageName}"`);
    const noReaders = dirty.find((r) => r.action === "inform" && !r.peopleIds.length);
    if (noReaders) return setErr(`Choose who is shown it at "${noReaders.stageName}"`);
    setBusy(true); setErr(null);
    try {
      const updated = await api.eaSetRoute(doc.id, dirty.map((r) => ({
        stageId: r.stageId, action: r.action,
        personId: takesPerson(r.action) ? (r.personId || null) : null,
        peopleIds: r.action === "inform" ? r.peopleIds : [],
      })));
      onSaved(updated, "Route saved for this document");
    } catch (e) { setErr(e.message || "Could not save the route"); setBusy(false); }
  };
  const reset = async () => {
    asking.current = true;
    const ok = await confirm({ title: "Reset to board defaults?", message: "Put every stage back to the board's settings for this document?", confirmLabel: "Reset" });
    asking.current = false;
    if (!ok) return;
    setBusy(true); setErr(null);
    try { onSaved(await api.eaResetRoute(doc.id), "Back to the board's settings"); }
    catch (e) { setErr(e.message || "Could not reset the route"); setBusy(false); }
  };

  return (
    <ModalShell title="Route for this document" subtitle={`${doc.title} · changes apply to this document only`} size="xl" onClose={close}>
      <div className="space-y-3">
        <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)" }}>
          {rows.map((r, i) => {
            const locked = r.state !== "ahead";
            // A holding step may be what is stored for this paper, not only the
            // board's default; and the card must finish at the last stage, so
            // that one is not offered "Skip".
            const saved = init[r.stageId]?.action;
            const offered = r.defaultAction === "hold" || saved === "hold" || r.action === "hold"
              ? ["hold", ...ACTIONS_OFFERED] : ACTIONS_OFFERED;
            const options = i === rows.length - 1 ? offered.filter((a) => a !== "skip" || saved === "skip") : offered;
            return (
              <div key={r.stageId} className="px-3 py-2.5 border-b last:border-0 grid gap-2 items-start sm:grid-cols-[8rem_minmax(0,1fr)_10rem] lg:grid-cols-[9rem_16rem_10rem_minmax(0,1fr)]"
                style={{ borderColor: "var(--c-ink-08)", opacity: r.state === "passed" ? 0.6 : 1 }}>
                <div className="text-sm font-medium flex items-center gap-1.5 min-w-0">
                  {r.state === "passed" && <Lock size={12} className="opacity-60 shrink-0" aria-label="Passed" />}
                  {r.state === "current" && <MapPin size={12} className="shrink-0" style={{ color: "var(--c-gold)" }} aria-label="The card is here" />}
                  <span className={`truncate ${r.action === "skip" ? "line-through opacity-60" : ""}`}>{r.stageName}</span>
                </div>

                {/* Who: one person, or several for information. */}
                <div className="min-w-0">
                  {locked || !(takesPerson(r.action) || r.action === "inform") ? (
                    <span className="text-sm opacity-70">{r.action === "inform" ? (r.people || []).map((p) => p.name).join(", ") || "—" : r.person?.name || "—"}</span>
                  ) : r.action === "inform" ? (
                    <div>
                      <button type="button" aria-expanded={openPeople === r.stageId} className="text-xs opacity-80 inline-flex items-center gap-1" onClick={() => setOpenPeople(openPeople === r.stageId ? null : r.stageId)}>
                        <ChevronDown size={12} style={{ transform: openPeople === r.stageId ? "none" : "rotate(-90deg)" }} />
                        {r.peopleIds.length ? `${r.peopleIds.length} ${r.peopleIds.length === 1 ? "person" : "people"}` : "Choose people"}
                      </button>
                      {openPeople === r.stageId && (
                        <div className="rounded-lg mt-1.5 max-h-40 overflow-auto" style={{ border: "1px solid var(--c-ink-10)" }}>
                          {withCurrent(executives, r.people || []).map((x) => (
                            <label key={x.id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm cursor-pointer border-b last:border-0" style={{ borderColor: "var(--c-ink-08)" }}>
                              <input type="checkbox" checked={r.peopleIds.includes(x.id)} style={{ accentColor: "var(--c-gold)" }}
                                onChange={() => patch(r.stageId, { peopleIds: r.peopleIds.includes(x.id) ? r.peopleIds.filter((i) => i !== x.id) : [...r.peopleIds, x.id] })} />
                              <span className="truncate">{x.name}{x.earlier && <span className="opacity-50"> · chosen earlier</span>}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <select className="w-full text-sm" value={r.personId} aria-label={`Who at ${r.stageName}`} onChange={(e) => patch(r.stageId, { personId: e.target.value })}>
                      <option value="">{r.action === "approve" ? "Nobody — stamp on arrival" : "Choose…"}</option>
                      {withCurrent(executives, r.person ? [r.person] : []).map((x) => (
                        <option key={x.id} value={x.id}>{x.name}{x.earlier ? " · chosen earlier" : ""}</option>
                      ))}
                    </select>
                  )}
                </div>

                {/* What happens. */}
                <div>
                  {locked ? (
                    <span className="text-sm opacity-70">{ACTION_LABEL[r.action]}</span>
                  ) : (
                    <select className="w-full text-sm" value={r.action} aria-label={`What happens at ${r.stageName}`}
                      onChange={(e) => patch(r.stageId, { action: e.target.value })}>
                      {options.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
                    </select>
                  )}
                </div>

                <div className="text-xs leading-relaxed opacity-80 sm:col-start-2 sm:col-span-2 lg:col-start-auto lg:col-span-1">
                  {r.state === "passed" ? "Passed." : r.state === "current" ? `The card is here now. ${routeSentence(view(r))}` : routeSentence(view(r))}
                  {(r.changed || isDirty(r)) && r.state === "ahead" && <span className="ml-1 pill pill-pending">changed</span>}
                </div>
              </div>
            );
          })}
        </div>

        {err && <div className="text-sm" style={{ color: "var(--c-rust-deep)" }}>{err}</div>}

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs opacity-60 flex-1 min-w-[12rem]">The board's stages stay as they are for every other document. To change the stage the card is on, move it back first.</span>
          <button className="btn-ghost text-sm" disabled={busy} onClick={reset}><RotateCcw size={13} /> Reset to board defaults</button>
          <button className="btn-primary text-sm" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save route"}</button>
        </div>
      </div>
    </ModalShell>
  );
}
