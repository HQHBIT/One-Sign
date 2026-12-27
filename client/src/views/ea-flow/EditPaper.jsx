import { useEffect, useState } from "react";
import { Waypoints, PenLine, RotateCcw } from "lucide-react";
import { api } from "../../api.js";
import { useConfirmation } from "../../lib/useConfirm.jsx";
import { PathCard } from "./FlowPath.jsx";
import { PathEditor } from "./PathEditor.jsx";
import { BoxPlacer } from "./BoxPlacer.jsx";
import { toDraft, fromDraft, rowChanged, rowPayload, draftProblem, paperStations, routeInWords, names } from "./status.js";

// Changing a paper that is already on its way: what the steps still AHEAD of
// it do, and where the people still to sign will sign. The same two editors as
// adding a paper, on the same path — so there is one way to do each thing.
// Steps the paper has reached or passed are shown, and locked.
export function EditPaper({ doc, usual, executives, initialTab = "path", onSaved, onClose }) {
  const confirm = useConfirmation();
  const [tab, setTab] = useState(initialTab);
  const [rows, setRows] = useState(() => toDraft(doc.route));
  const [boxes, setBoxes] = useState(() => ({ ...(doc.plannedBoxes || {}) }));
  const [active, setActive] = useState("");
  const [file, setFile] = useState(null);
  const [failed, setFailed] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let url = null, dead = false;
    api.eaDocumentFileUrl(doc.id)
      .then((u) => { if (dead) { URL.revokeObjectURL(u); return; } url = u; setFile({ name: doc.fileName, ext: doc.fileType === "pdf" ? "pdf" : "xlsx", base64: u }); })
      .catch((e) => setFailed(e.message || "Could not open the document"));
    return () => { dead = true; if (url) URL.revokeObjectURL(url); };
  }, [doc.id]);

  const known = [...executives, ...[...(doc.route || []), ...(usual || [])].flatMap((r) => [r.person, ...(r.people || [])]).filter(Boolean)];
  const route = rows.map((r) => fromDraft(r, known));
  const canPlace = (r) => r.action === "sign" && (r.state === "ahead" || (r.state === "current" && (doc.notSent || doc.request?.status === "rejected")));
  const signers = route.map((r, i) => ({ r, i })).filter(({ r }) => canPlace(r))
    .map(({ r, i }) => ({ stageId: r.stageId, name: r.person?.name || r.stageName, index: i }));
  const unplaced = signers.filter((s) => !(boxes[s.stageId] || []).length);
  // The paper as it would be if this were saved, for the path above.
  const preview = { ...doc, route, plannedBoxes: boxes, next: route.find((r) => r.state === "ahead" && r.action !== "skip") || null };

  useEffect(() => {
    if (!signers.some((s) => s.stageId === active)) setActive((unplaced[0] || signers[0])?.stageId || "");
  }, [signers.map((s) => s.stageId).join(), active]);

  const patch = (stageId, p) => { setErr(""); setRows((rs) => rs.map((r) => (r.stageId === stageId ? { ...r, ...p } : r))); };

  const save = async () => {
    if (busy) return;
    const dirty = rows.filter((r, i) => r.state === "ahead" && rowChanged(r, doc.route[i]));
    const problem = draftProblem(dirty);
    if (problem) { setTab("path"); return setErr(problem); }
    setBusy(true); setErr("");
    try {
      let updated = doc;
      if (dirty.length) updated = await api.eaSetRoute(doc.id, dirty.map(rowPayload));
      // The plan is saved whole: every step that signs, with whatever box it has.
      const plan = Object.fromEntries(rows.filter((r) => r.action === "sign" && (boxes[r.stageId] || []).length).map((r) => [r.stageId, boxes[r.stageId]]));
      if (JSON.stringify(plan) !== JSON.stringify(updated.plannedBoxes || {})) updated = (await api.eaPlanBoxes(doc.id, plan)).document;
      onSaved(updated, "Saved for this paper");
    } catch (e) { setErr(e.message || "Could not save"); setBusy(false); }
  };
  const reset = async () => {
    if (!(await confirm({ title: "Back to the usual steps?", message: "Every step still ahead of this paper goes back to what the flow normally does.", confirmLabel: "Reset" }))) return;
    setBusy(true); setErr("");
    try { onSaved(await api.eaResetRoute(doc.id), "Back to the flow's usual steps"); }
    catch (e) { setErr(e.message || "Could not reset"); setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <PathCard label={`The path for "${doc.title}"`} hint="Steps the paper has reached or passed cannot be changed."
        stations={paperStations(preview)} words={routeInWords(route.filter((r) => r.state !== "passed"))}
        activeId={tab === "boxes" ? active : ""} onPick={tab === "boxes" ? (s) => { if (signers.some((x) => x.stageId === s.id)) setActive(s.id); } : undefined} />

      <section className="card p-4 sm:p-6">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="inline-flex rounded-lg p-0.5" style={{ backgroundColor: "rgba(15,26,46,.06)" }} role="tablist">
            {[["path", Waypoints, "What happens at each step"], ["boxes", PenLine, `Where each person signs${unplaced.length ? ` · ${unplaced.length} to place` : ""}`]].map(([k, Icon, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm"
                style={tab === k ? { backgroundColor: "var(--c-paper)", boxShadow: "0 1px 3px rgba(15,26,46,.12)" } : { opacity: 0.7 }}>
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
          {tab === "path" && <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={reset}><RotateCcw size={13} /> Back to the usual steps</button>}
        </div>

        {tab === "path" ? (
          <PathEditor rows={rows} original={doc.route} usual={usual} executives={executives} onPatch={patch} lockPassed />
        ) : !signers.length ? (
          <p className="text-sm opacity-70">Nobody still to sign this paper, so there is no box to place. Set a step ahead of it to <span className="font-medium">Signs</span> and that person appears here.</p>
        ) : (
          <div className="space-y-2">
            <p className="text-sm opacity-70">Click a name, then the page where they should sign. Drag a box to move it. {doc.currentFile === "signed" ? "This is the copy with the signatures given so far." : ""}</p>
            <BoxPlacer file={file} failed={failed} signers={signers} boxes={boxes} onBoxes={(b) => { setErr(""); setBoxes(b); }} active={active} onActive={setActive} />
          </div>
        )}

        <div className="text-sm mt-3 min-h-[20px]" role="alert" style={{ color: "var(--c-rust)" }}>
          {err || (unplaced.length ? `${names(unplaced)} still ${unplaced.length > 1 ? "need" : "needs"} a signature box before the paper can go on.` : "")}
        </div>
        <div className="flex flex-wrap gap-2 mt-1">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </section>
    </div>
  );
}
