import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { Plus, Eye, Download, Send, PenLine, Waypoints, Ellipsis, Stamp, Trash2, FolderInput, BellRing, ArrowRight, Search, X, Megaphone, Inbox, Settings2, Check, CircleAlert } from "lucide-react";
import { api } from "../../api.js";
import { useConfirmation } from "../../lib/useConfirm.jsx";
import { ModalShell } from "../../components/ModalShell.jsx";
import { StageEditor } from "./StageEditor.jsx";
import { SendForReview } from "./SendForReview.jsx";
import { PathCard } from "./FlowPath.jsx";
import { AddPaper } from "./AddPaper.jsx";
import { EditPaper } from "./EditPaper.jsx";
import { fmtWhen } from "./time.js";
import { flowStations, paperStations, paperStatus, statusLine, routeFromStages, routeInWords, stepSentence, missingBoxes, placeableSigners, names } from "./status.js";

const DocPreview = lazy(() => import("../../viewer.jsx").then((m) => ({ default: m.DocPreview })));

// One flow, as a guided screen (owner, 2026-12-27):
//   the path     every step, in order, saying who it is and what happens there
//   the guide    where things stand and the one thing to do next, in a sentence
//   the papers   what needs the assistant first, then what is moving by itself
// Pick a paper and its own journey lights up on the path; pick a step and its
// papers are listed. Papers move on by themselves, so the screen refreshes
// quietly to follow them.
const REFRESH_MS = 30000;

export function FlowBoard({ board, executives, notify, onBoardChanged }) {
  const confirm = useConfirmation();
  const stages = board.stages;
  const [docs, setDocs] = useState(null);
  const [selId, setSelId] = useState(null);       // the paper the guide is about
  const [stepId, setStepId] = useState(null);     // the step whose papers are listed
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);   // { id, tab }
  const [stepsOpen, setStepsOpen] = useState(false);
  const [stageModal, setStageModal] = useState(null);
  const [preview, setPreview] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [moving, setMoving] = useState(null);     // the paper being moved by hand
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);

  const load = (quiet) => api.eaDocuments(board.id).then(setDocs)
    .catch((e) => { if (!quiet) { notify(e.message || "Could not load the papers", "error"); setDocs([]); } });
  useEffect(() => { load(); }, [board.id]);
  // Someone signs, the paper moves: look again every half minute and whenever
  // the assistant comes back to the window — but never under an open editor.
  const still = useRef(false);
  still.current = adding || !!editing || !!stageModal || busy;
  useEffect(() => {
    const again = () => { if (!still.current && document.visibilityState === "visible") { load(true); onBoardChanged(); } };
    const t = setInterval(again, REFRESH_MS);
    const tick = setInterval(() => setTick((n) => n + 1), 60000);
    window.addEventListener("focus", again);
    return () => { clearInterval(t); clearInterval(tick); window.removeEventListener("focus", again); };
  }, [board.id]);

  const sel = (docs || []).find((d) => d.id === selId) || null;
  const put = (updated) => setDocs((ds) => (ds || []).map((d) => (d.id === updated.id ? updated : d)));
  const act = async (fn, failed) => {
    setBusy(true);
    try { await fn(); await onBoardChanged(); }
    catch (e) { notify(e.message || failed, "error"); }
    finally { setBusy(false); }
  };

  // ---- the steps of the flow ----
  const saveStage = async (body) => {
    try {
      if (stageModal.stage) await api.eaUpdateStage(stageModal.stage.id, body);
      else await api.eaAddStage(board.id, body);
      setStageModal(null); await onBoardChanged(); await load(true);
    } catch (e) { notify(e.message || "Could not save the step", "error"); }
  };
  const removeStage = async (s) => {
    if ((docs || []).some((d) => d.stageId === s.id)) return notify("Move its papers to another step first", "error");
    if (!(await confirm({ title: `Delete "${s.name}"?`, message: "The step is empty; nothing else is deleted.", confirmLabel: "Delete step", destructive: true }))) return;
    try { await api.eaDeleteStage(s.id); await onBoardChanged(); await load(true); } catch (e) { notify(e.message || "Could not delete the step", "error"); }
  };
  const shift = async (s, dir) => {
    const ids = stages.map((x) => x.id); const i = ids.indexOf(s.id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { await api.eaOrderStages(board.id, ids); await onBoardChanged(); await load(true); } catch (e) { notify(e.message || "Could not reorder", "error"); }
  };

  // ---- one paper ----
  const openEditor = (doc, tab) => { setMoving(null); setEditing({ id: doc.id, tab }); };
  // Forward means it is on its way and moves by itself from there, so every
  // signatory from the target on needs a box. Say so by opening the boxes,
  // rather than letting the server refuse.
  const moveTo = (doc, stageId) => {
    const route = doc.route || [];
    const to = route.findIndex((r) => r.stageId === stageId), here = route.findIndex((r) => r.state === "current");
    const need = to > here ? missingBoxes(doc).filter((r) => route.indexOf(r) >= to) : [];
    if (need.length) { notify(`Place the signature box for ${names(need.map((r) => r.person || { name: r.stageName }))} first`, "info"); return openEditor(doc, "boxes"); }
    return act(async () => {
      const target = route[to];
      const updated = await api.eaMove(doc.id, { toStageId: stageId });
      put(updated); setMoving(null);
      const s = paperStatus(updated);
      notify(s.tone === "moving" && target ? `Sent. ${s.headline}.` : `${doc.title} moved to ${target?.stageName || "that step"}`, "success");
    }, "Could not move the paper");
  };
  const send = (doc) => act(async () => {
    const updated = await api.eaSend(doc.id, {});
    put(updated);
    notify(`Sent. ${paperStatus(updated).headline}.`, "success");
  }, "Could not send the paper");
  const remind = (doc) => act(async () => {
    const r = await api.eaRemindCc(doc.id);
    put(r.document);
    notify(`Reminded ${r.reminded} ${r.reminded === 1 ? "person" : "people"} about ${doc.title}`, "success");
  }, "Could not send the reminder");
  const sendForReview = async (doc, userIds) => {
    try {
      const r = await api.eaSendForReview(doc.id, userIds);
      put(r.document); setReviewing(null);
      notify(`${doc.title} sent to ${r.sent} ${r.sent === 1 ? "person" : "people"} to read`, "success");
    } catch (e) { notify(e.message || "Could not send it", "error"); }
  };
  // Write down an approval that happened somewhere else — a meeting, a call.
  const approve = (doc) => act(async () => {
    const r = await api.eaApprove(doc.id);
    put(r.document);
    notify(`${doc.title} marked approved here`, "success");
  }, "Could not mark it approved");
  const unapprove = (doc) => act(async () => { put(await api.eaUnapprove(doc.id)); notify(`Approval removed from ${doc.title}`, "success"); }, "Could not undo the approval");
  const removeDoc = async (doc) => {
    if (!(await confirm({ title: `Remove "${doc.title}"?`, message: "The paper and its trail are removed from this flow. Any signature request it raised stays in your requests.", confirmLabel: "Remove", destructive: true }))) return;
    act(async () => { await api.eaDeleteDocument(doc.id); setDocs((ds) => ds.filter((d) => d.id !== doc.id)); setSelId(null); }, "Could not remove the paper");
  };
  const open = async (doc) => {
    try { const url = await api.eaDocumentFileUrl(doc.id); setPreview({ doc, file: { name: doc.fileName, ext: doc.fileType === "pdf" ? "pdf" : "xlsx", base64: url } }); }
    catch (e) { notify(e.message || "Could not open the document", "error"); }
  };
  const download = async (doc) => {
    try {
      const url = await api.eaDocumentFileUrl(doc.id);
      const a = document.createElement("a"); a.href = url; a.download = doc.currentFile === "signed" ? doc.fileName.replace(/(\.[^.]+)$/, ".signed$1") : doc.fileName;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { notify(e.message || "Could not download", "error"); }
  };
  const run = (doc, primary) => {
    if (!primary) return null;
    if (primary.type === "boxes") return openEditor(doc, "boxes");
    if (primary.type === "send") return send(doc);
    if (primary.type === "remind") return remind(doc);
    if (primary.type === "next" && doc.next) return moveTo(doc, doc.next.stageId);
    return null;
  };

  // ---- a flow with no steps yet ----
  if (!stages.length) {
    return (
      <div className="card p-10 text-center">
        <div className="font-display text-2xl mb-2">Set up the steps</div>
        <div className="text-sm opacity-70 max-w-md mx-auto mb-5">Name the steps a paper goes through, in order — for example <em>Received</em>, then each person who signs or reads it, then <em>Done</em>. For each step you say what happens there.</div>
        <button className="btn-primary" onClick={() => setStageModal({ stage: null })}><Plus size={14} /> Add the first step</button>
        {stageModal && <StageEditor stage={stageModal.stage} executives={executives} onSave={saveStage} onClose={() => setStageModal(null)} />}
      </div>
    );
  }

  // ---- adding or changing a paper takes the whole screen below the tabs ----
  if (adding) {
    return (
      <AddPaper board={board} executives={executives} notify={notify} onCancel={() => setAdding(false)}
        onDone={async (doc, message) => {
          setAdding(false); setStepId(null); setSelId(doc.id);
          setDocs((ds) => [doc, ...(ds || []).filter((d) => d.id !== doc.id)]);
          if (message) notify(message, "success");
          await onBoardChanged();
        }} />
    );
  }
  const editDoc = editing && (docs || []).find((d) => d.id === editing.id);
  if (editDoc) {
    return (
      <EditPaper key={editDoc.id} doc={editDoc} usual={routeFromStages(stages)} executives={executives} initialTab={editing.tab} onClose={() => setEditing(null)}
        onSaved={(updated, message) => { put(updated); setEditing(null); setSelId(updated.id); notify(message, "success"); }} />
    );
  }

  const stageOf = (id) => stages.find((s) => s.id === id);
  const usual = routeFromStages(stages);
  const stepRow = stepId ? usual.find((r) => r.stageId === stepId) : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs opacity-60">
          {docs ? `${docs.length} paper${docs.length === 1 ? "" : "s"} in this flow` : "Loading…"}
        </div>
        <div className="flex gap-2">
          <button className="btn-ghost text-xs" aria-pressed={stepsOpen} onClick={() => { setStepsOpen((v) => !v); setSelId(null); }}>
            {stepsOpen ? <><Check size={12} /> Done changing steps</> : <><Settings2 size={12} /> Change the steps</>}
          </button>
          <button className="btn-primary text-xs" onClick={() => { setStepsOpen(false); setAdding(true); }}><Plus size={12} /> Add a paper</button>
        </div>
      </div>

      <PathCard
        label={stepsOpen ? "The usual steps of this flow" : sel ? `Where "${sel.title}" is` : "The flow · every step and what happens there"}
        hint={stepsOpen ? "These are the steps every new paper starts with. You can still change a step for one paper when you add it." : undefined}
        stations={sel && !stepsOpen ? paperStations(sel) : flowStations(stages, docs)}
        words={sel && !stepsOpen ? routeInWords(sel.route.filter((r) => r.state !== "passed")) : routeInWords(usual)}
        pickedId={!sel && !stepsOpen ? stepId : null}
        onPick={(s) => { setSelId(null); setStepId((id) => (id === s.id ? null : s.id)); }}
        editing={stepsOpen}
        onEdit={(s) => setStageModal({ stage: stageOf(s.id) })}
        onShift={(s, dir) => shift(stageOf(s.id), dir)}
        onDelete={(s) => removeStage(stageOf(s.id))}
        onAddStep={() => setStageModal({ stage: null })} />

      <div className="grid gap-4 items-start lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <section className="card p-4 sm:p-6" aria-live="polite">
          {sel
            ? <PaperGuide doc={sel} stages={stages} busy={busy} moving={moving === sel.id}
                onRun={(p) => run(sel, p)} onOpen={() => open(sel)} onDownload={() => download(sel)}
                onEdit={(tab) => openEditor(sel, tab)} onReview={() => setReviewing(sel)}
                onApprove={() => approve(sel)} onUnapprove={() => unapprove(sel)} onRemove={() => removeDoc(sel)}
                onMoving={(on) => setMoving(on ? sel.id : null)} onMove={(stageId) => moveTo(sel, stageId)}
                onRemind={() => remind(sel)} onBack={() => setSelId(null)} />
            : <FlowGuide docs={docs} stepRow={stepRow} total={usual.length} onShow={setSelId} onAll={() => setStepId(null)} onAdd={() => setAdding(true)} />}
        </section>
        <PaperList docs={docs} stepRow={stepRow} selId={selId} onPick={(id) => { setStepsOpen(false); setSelId((cur) => (cur === id ? null : id)); }} onAll={() => setStepId(null)} />
      </div>

      {stageModal && <StageEditor stage={stageModal.stage} executives={executives} onSave={saveStage} onClose={() => setStageModal(null)} />}
      {reviewing && (
        <SendForReview doc={reviewing} executives={executives} already={reviewing.review?.people}
          onSend={(ids) => sendForReview(reviewing, ids)} onClose={() => setReviewing(null)} />
      )}
      {preview && (
        <ModalShell title={preview.doc.title} size="xl" onClose={() => { URL.revokeObjectURL(preview.file.base64); setPreview(null); }}>
          <div className="text-xs opacity-60 mb-3">{preview.doc.fileName}{preview.doc.currentFile === "signed" ? " · signed copy" : ""}</div>
          <Suspense fallback={<div className="p-10 text-sm opacity-50 text-center">Opening…</div>}><DocPreview file={preview.file} /></Suspense>
        </ModalShell>
      )}
    </div>
  );
}

const TONE = {
  you: { label: "Needs you", style: { backgroundColor: "rgba(155,44,44,.10)", color: "var(--c-rust)" } },
  moving: { label: "Moving by itself", style: { backgroundColor: "var(--c-gold-15)", color: "var(--c-gold-deep)" } },
  done: { label: "Complete", style: { backgroundColor: "rgba(45,95,47,.12)", color: "var(--c-forest)" } },
};
const Label = ({ children }) => <div className="text-[10px] tracking-widest uppercase opacity-60" style={{ overflowWrap: "anywhere" }}>{children}</div>;

// The guide when no paper is picked: what needs the assistant, or one step.
function FlowGuide({ docs, stepRow, total, onShow, onAll, onAdd }) {
  if (docs === null) return <div className="text-sm opacity-50">Loading…</div>;
  if (stepRow) {
    const here = docs.filter((d) => d.stageId === stepRow.stageId);
    return (
      <div>
        <Label>Step {stepRow.position + 1} of {total}</Label>
        <h2 className="font-display text-2xl mt-1 mb-1.5">{stepRow.stageName}</h2>
        <p className="text-base">{stepSentence(stepRow, stepRow.position, total)}</p>
        <p className="text-sm opacity-70 mt-1.5">{here.length ? `${here.length} paper${here.length === 1 ? " is" : "s are"} at this step now — listed beside this.` : "No papers are at this step right now."} This is what the step usually does; a single paper can be set differently.</p>
        <div className="flex flex-wrap gap-2 mt-4"><button className="btn-ghost text-sm" onClick={onAll}>Show all papers</button></div>
      </div>
    );
  }
  const st = docs.map((d) => ({ d, s: paperStatus(d) }));
  const you = st.filter((x) => x.s.tone === "you");
  const moving = st.filter((x) => x.s.tone === "moving").length;
  if (!docs.length) {
    return (
      <div>
        <Label>Your guide</Label>
        <h2 className="font-display text-2xl mt-1 mb-1.5">No papers in this flow yet</h2>
        <p className="text-base">Add a paper and it travels along the path above, one step at a time.</p>
        <p className="text-sm opacity-70 mt-1.5">You choose the file, check what each step does, place the signatures, and send it. After that it moves by itself.</p>
        <div className="flex flex-wrap gap-2 mt-4"><button className="btn-primary" onClick={onAdd}><Plus size={14} /> Add a paper</button></div>
      </div>
    );
  }
  return (
    <div>
      <Label>Your guide</Label>
      <h2 className="font-display text-2xl mt-1 mb-1.5">{you.length ? `${you.length} paper${you.length === 1 ? " needs" : "s need"} you` : "Nothing needs you right now"}</h2>
      <p className="text-base">{moving ? `${moving} paper${moving === 1 ? " is" : "s are"} moving by ${moving === 1 ? "itself" : "themselves"}.` : "No papers are on their way at the moment."}</p>
      {you.length > 0 && (
        <div className="mt-3 rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)", backgroundColor: "#fff" }}>
          {you.slice(0, 4).map(({ d, s }) => (
            <button key={d.id} className="w-full text-left px-3 py-2.5 border-b last:border-0 flex items-center gap-3 hover:bg-black/5" style={{ borderColor: "var(--c-ink-08)" }} onClick={() => onShow(d.id)}>
              <CircleAlert size={15} style={{ color: "var(--c-rust)" }} className="shrink-0" />
              <span className="min-w-0 flex-1"><span className="font-medium text-sm block" style={{ overflowWrap: "anywhere" }}>{d.title}</span><span className="text-xs opacity-70">{s.headline}</span></span>
              <ArrowRight size={14} className="opacity-50 shrink-0" />
            </button>
          ))}
        </div>
      )}
      <p className="text-sm opacity-70 mt-3">Pick a paper and its journey lights up on the path above. Pick a step on the path to see the papers waiting there.</p>
      <div className="flex flex-wrap gap-2 mt-4"><button className="btn-primary" onClick={onAdd}><Plus size={14} /> Add a paper</button></div>
    </div>
  );
}

// The guide for one paper: where it is, what happens next, and the one thing
// to do — everything else is a quieter button underneath.
function PaperGuide({ doc, stages, busy, moving, onRun, onOpen, onDownload, onEdit, onReview, onApprove, onUnapprove, onRemove, onMoving, onMove, onRemind, onBack }) {
  const [menu, setMenu] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!menu) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  const s = paperStatus(doc);
  const tone = TONE[s.tone];
  const approvals = doc.approvals || [];
  const canPlace = placeableSigners(doc).length > 0;
  const reviewOwing = doc.review?.canRemind && (!doc.review.remindableAt || Date.now() >= doc.review.remindableAt);
  const item = "w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 text-sm";

  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Label>{doc.title}</Label>
          <div className="text-[11px] opacity-50 truncate">{doc.fileName}{doc.currentFile === "signed" ? " · signed copy" : ""}</div>
        </div>
        <span className="text-[11px] px-2.5 py-1 rounded-full shrink-0 font-medium" style={tone.style}>{tone.label}</span>
      </div>
      <h2 className="font-display text-2xl mt-2 mb-1.5" style={{ overflowWrap: "anywhere" }}>{s.headline}</h2>
      {s.detail && <p className="text-base" style={{ overflowWrap: "anywhere" }}>{s.detail}</p>}
      {s.then && <p className="text-sm opacity-70 mt-1.5">{s.then}</p>}
      {doc.note && <p className="text-sm mt-3 rounded-lg px-3 py-2" style={{ backgroundColor: "var(--c-ink-08)", overflowWrap: "anywhere" }}><span className="opacity-60">Note: </span>{doc.note}</p>}

      {/* What else is true of this paper, wherever it is. */}
      {(approvals.length > 0 || doc.review || doc.management || doc.source) && (
        <div className="flex flex-wrap gap-1.5 mt-3">
          {approvals.map((a) => (
            <span key={a.stageId} className="pill pill-approved" style={{ textTransform: "none", letterSpacing: 0 }} title={a.by ? `by ${a.by}` : undefined}><Stamp size={10} /> Approved at {a.stageName} · {fmtWhen(a.at)}</span>
          ))}
          {doc.review && (
            <span className="pill" style={{ backgroundColor: "var(--c-ink-08)", textTransform: "none", letterSpacing: 0 }}
              title={doc.review.people.map((p) => `${p.name} — ${p.viewedAt ? `read ${fmtWhen(p.viewedAt)}` : "not read"}`).join("\n")}>
              <Eye size={10} /> Also sent to read: {doc.review.viewed} of {doc.review.notified} opened
            </span>
          )}
          {doc.management && (
            <span className="pill" style={{ backgroundColor: "var(--c-ink-08)", textTransform: "none", letterSpacing: 0 }}
              title={doc.management.people.map((p) => `${p.name} — ${p.viewedAt ? `opened ${fmtWhen(p.viewedAt)}` : "not opened"}`).join("\n")}>
              <Megaphone size={10} /> Management told: {doc.management.viewed} of {doc.management.notified} opened
            </span>
          )}
          {doc.source && (
            <span className="pill" style={{ backgroundColor: "var(--c-gold-15)", textTransform: "none", letterSpacing: 0 }}>
              <Inbox size={10} /> From {doc.source.requestorName || "an employee"}
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2 mt-4">
        {s.primary && (
          <button className={s.primary.type === "remind" || s.tone === "moving" ? "btn-ghost" : "btn-gold"} disabled={busy} onClick={() => onRun(s.primary)}>
            {s.primary.type === "boxes" ? <PenLine size={14} /> : s.primary.type === "remind" ? <BellRing size={14} /> : <Send size={14} />} {s.primary.label}
          </button>
        )}
        {reviewOwing && s.primary?.type !== "remind" && (
          <button className="btn-ghost" disabled={busy} onClick={onRemind} title="Remind the people it was also sent to read"><BellRing size={14} /> Remind readers</button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 mt-3 pt-3 relative" style={{ borderTop: "1px solid var(--c-ink-08)" }} ref={ref}>
        <button className="btn-ghost text-xs" onClick={onOpen}><Eye size={13} /> Open</button>
        <button className="btn-ghost text-xs" onClick={onDownload}><Download size={13} /> Download</button>
        {s.tone !== "done" && <button className="btn-ghost text-xs" onClick={() => onEdit("path")} title="What the steps still ahead do, for this paper only"><Waypoints size={13} /> Change its path</button>}
        {canPlace && <button className="btn-ghost text-xs" onClick={() => onEdit("boxes")} title="Where each person signs"><PenLine size={13} /> Signature boxes</button>}
        <button className="btn-ghost text-xs" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><Ellipsis size={13} /> More</button>
        <button className="btn-ghost text-xs ml-auto" onClick={onBack}>Back to all papers</button>
        {menu && (
          <div className="absolute left-0 top-full mt-1 z-20 rounded-lg overflow-hidden" style={{ backgroundColor: "var(--c-paper)", border: "1px solid var(--c-ink-10)", boxShadow: "0 8px 24px rgba(15,26,46,.16)", minWidth: 250 }}>
            <button className={item} onClick={() => { setMenu(false); onReview(); }}><Eye size={13} className="opacity-70" /> Send to someone else to read</button>
            {doc.approvedHere
              ? <button className={item} onClick={() => { setMenu(false); onUnapprove(); }}><Stamp size={13} className="opacity-70" /> Undo "approved" at this step</button>
              : <button className={item} onClick={() => { setMenu(false); onApprove(); }} title="Record an approval given outside SignFlow — in a meeting or on a call"><Stamp size={13} className="opacity-70" /> Mark it approved at this step</button>}
            <button className={item} disabled={doc.waitingForSignature} onClick={() => { setMenu(false); onMoving(true); }}
              title={doc.waitingForSignature ? "It is waiting for a signature and cannot be moved" : undefined}>
              <FolderInput size={13} className="opacity-70" /> Move it to another step…
            </button>
            <button className={`${item} border-t`} style={{ borderColor: "var(--c-ink-10)", color: "var(--c-rust-deep)" }} onClick={() => { setMenu(false); onRemove(); }}><Trash2 size={13} /> Remove from this flow</button>
          </div>
        )}
      </div>

      {moving && (
        <div className="mt-3 rounded-lg p-3" style={{ backgroundColor: "#fff", border: "1px solid var(--c-ink-10)" }}>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="text-sm font-medium">Move it to which step?</div>
            <button className="btn-ghost text-xs px-1.5" aria-label="Cancel moving" onClick={() => onMoving(false)}><X size={12} /></button>
          </div>
          <p className="text-xs opacity-70 mb-2">Papers move by themselves; use this only to correct one. Arriving at a step asks its person, as usual.</p>
          <div className="flex flex-wrap gap-1.5">
            {(doc.route || []).filter((r) => r.stageId !== doc.stageId).map((r) => (
              <button key={r.stageId} className="btn-ghost text-xs" disabled={busy} onClick={() => onMove(r.stageId)}>
                {stages.findIndex((x) => x.id === r.stageId) + 1}. {r.stageName}{r.action === "skip" ? " (skipped)" : ""}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Every paper, sorted by what the assistant has to do about it.
function PaperList({ docs, stepRow, selId, onPick, onAll }) {
  const [q, setQ] = useState("");
  const [showDone, setShowDone] = useState(false);
  if (docs === null) return <section className="card p-6 text-sm opacity-50">Loading…</section>;
  const needle = q.trim().toLowerCase();
  const list = docs
    .filter((d) => !stepRow || d.stageId === stepRow.stageId)
    .filter((d) => !needle || `${d.title} ${d.fileName}`.toLowerCase().includes(needle))
    .map((d) => ({ d, s: paperStatus(d) }));
  const groups = [
    ["you", "Needs you", list.filter((x) => x.s.tone === "you")],
    ["moving", "Moving by itself", list.filter((x) => x.s.tone === "moving")],
    ["done", "Complete", list.filter((x) => x.s.tone === "done").sort((a, b) => b.d.enteredStageAt - a.d.enteredStageAt)],
  ];
  const DONE_SHOWN = 3;

  return (
    <section className="card p-4 sm:p-5" aria-label="Papers">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Label>{stepRow ? `Papers at ${stepRow.stageName}` : "All papers"} · {list.length}</Label>
        {stepRow && <button className="btn-ghost text-xs" onClick={onAll}>Show all papers</button>}
      </div>
      {docs.length > 6 && (
        <label className="flex items-center gap-2 mt-2 rounded-lg px-2.5" style={{ border: "1px solid var(--c-ink-18)", backgroundColor: "#fff" }}>
          <Search size={13} className="opacity-50 shrink-0" />
          <input value={q} placeholder="Find a paper by name" aria-label="Find a paper by name" className="flex-1 text-sm py-1.5 bg-transparent outline-none" style={{ border: 0 }} onChange={(e) => setQ(e.target.value)} />
          {q && <button className="opacity-60" aria-label="Clear" onClick={() => setQ("")}><X size={13} /></button>}
        </label>
      )}
      {!list.length && <p className="text-sm opacity-60 mt-3">{needle ? "No paper matches that name." : stepRow ? "No papers are waiting at this step." : "No papers yet."}</p>}
      {groups.map(([key, title, items]) => {
        if (!items.length) return null;
        const shown = key === "done" && !showDone && !needle ? items.slice(0, DONE_SHOWN) : items;
        return (
          <div key={key} className="mt-3">
            <div className="text-xs font-medium mb-1.5" style={{ color: TONE[key].style.color }}>{title} · {items.length}</div>
            <div className="space-y-1.5">
              {shown.map(({ d, s }) => (
                <button key={d.id} aria-pressed={selId === d.id} onClick={() => onPick(d.id)}
                  className="w-full text-left rounded-xl px-3 py-2.5 flex items-center gap-3"
                  style={{ backgroundColor: "#fff", border: "1px solid", borderColor: selId === d.id ? "var(--c-gold)" : "var(--c-ink-10)", boxShadow: selId === d.id ? "0 0 0 3px var(--c-gold-15)" : "none" }}>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-sm block" style={{ overflowWrap: "anywhere" }}>{d.title}</span>
                    <span className="text-xs opacity-70 block" style={{ overflowWrap: "anywhere" }}>{statusLine(d)}</span>
                  </span>
                  <span className="flex gap-[3px] shrink-0" aria-hidden="true">
                    {(d.route || []).filter((r) => r.action !== "skip").map((r) => (
                      <span key={r.stageId} className="rounded-sm" style={{ width: 14, height: 4,
                        backgroundColor: s.tone === "done" || r.state === "passed" ? "var(--c-forest)" : r.state === "current" ? (s.tone === "you" ? "var(--c-rust)" : "var(--c-gold)") : "var(--c-ink-10)" }} />
                    ))}
                  </span>
                </button>
              ))}
            </div>
            {key === "done" && !needle && items.length > DONE_SHOWN && (
              <button className="text-xs underline opacity-70 mt-2" onClick={() => setShowDone((v) => !v)}>{showDone ? "Show fewer" : `Show all ${items.length} completed`}</button>
            )}
          </div>
        );
      })}
    </section>
  );
}
