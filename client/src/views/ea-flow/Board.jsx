import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { Plus, Ellipsis, Pencil, Trash2, ChevronLeft, ChevronRight, PenLine, Stamp, Clock, Eye, Download, FolderInput, FileText, FileSpreadsheet, CircleCheck, CircleAlert, Hourglass, GripVertical, BellRing, ArrowRight, ArrowLeft, ArrowDown, Send, Inbox, Megaphone, Settings2 } from "lucide-react";
import { api } from "../../api.js";
import { useConfirmation } from "../../lib/useConfirm.jsx";
import { ModalShell } from "../../components/ModalShell.jsx";
import { Tile } from "../../components/Tile.jsx";
import { BackHeader } from "../../components/BackHeader.jsx";
import { StageEditor } from "./StageEditor.jsx";
import { AddDocument } from "./AddDocument.jsx";
import { PlaceSignature } from "./PlaceSignature.jsx";
import { SendForReview } from "./SendForReview.jsx";
import { PlanSignatures } from "./PlanSignatures.jsx";
import { RouteSettings } from "./RouteSettings.jsx";
import { ACTION_LABEL, routeFor, routeStages } from "./route.js";
import { fmtDuration, fmtWhen, stageColour, ccNames } from "./time.js";
import { flowRows, perRowFor } from "./flowLayout.js";

const DocPreview = lazy(() => import("../../viewer.jsx").then(m => ({ default: m.DocPreview })));
const DRAG = "text/x-ea-document";

// One board: a column per stage, a card per document. Drag a card onto a
// column, or use Move to… (the only way on a phone). Every move goes through
// `move`, which knows when a destination needs a signature first.
// `layout`: "tiles" (the default) opens the board like the main dashboard — a
// tile per stage, each opening its documents on their own page — so the board
// never grows into long side-by-side columns (owner, 2026-10-31). "columns" is
// the drag-and-drop path view.
export function Board({ board, executives, notify, onBoardChanged, layout = "tiles" }) {
  const [openStageId, setOpenStageId] = useState(null);
  const confirm = useConfirmation();
  const [docs, setDocs] = useState(null);
  const [stageModal, setStageModal] = useState(null);   // { stage } | { stage: null }
  // null when closed; otherwise { stageId } saying which column opened it, so
  // the dialog starts on the stage the assistant pointed at.
  const [adding, setAdding] = useState(null);
  const [placing, setPlacing] = useState(null);         // { doc, stage }
  const [preview, setPreview] = useState(null);         // { doc, file }
  const [menuFor, setMenuFor] = useState(null);         // stage id with ⋯ open
  const [tick, setTick] = useState(0);                  // re-render the "in stage for" chips
  const menuRef = useRef(null);

  const stages = board.stages;
  const load = () => api.eaDocuments(board.id).then(setDocs).catch((e) => { notify(e.message || "Could not load the board", "error"); setDocs([]); });
  useEffect(() => { load(); }, [board.id]);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 60000); return () => clearInterval(t); }, []);
  useEffect(() => {
    if (!menuFor) return;
    const close = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuFor(null); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuFor]);

  // ---- stages ----
  const saveStage = async (body) => {
    try {
      if (stageModal.stage) await api.eaUpdateStage(stageModal.stage.id, body);
      else await api.eaAddStage(board.id, body);
      setStageModal(null); await onBoardChanged();
    } catch (e) { notify(e.message || "Could not save the stage", "error"); }
  };
  const removeStage = async (s) => {
    setMenuFor(null);
    if (s.count > 0) return notify("Move its documents to another stage first", "error");
    if (!(await confirm({ title: `Delete "${s.name}"?`, message: "The stage is empty; nothing else is deleted.", confirmLabel: "Delete stage", destructive: true }))) return;
    try { await api.eaDeleteStage(s.id); await onBoardChanged(); } catch (e) { notify(e.message || "Could not delete the stage", "error"); }
  };
  const shift = async (s, dir) => {
    setMenuFor(null);
    const ids = stages.map((x) => x.id); const i = ids.indexOf(s.id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try { await api.eaOrderStages(board.id, ids); await onBoardChanged(); } catch (e) { notify(e.message || "Could not reorder", "error"); }
  };

  // ---- documents ----
  // Lay out every signature box up front, on one view of the page.
  const [planning, setPlanning] = useState(null);
  // The route panel for one card: who does what at each stage, for that paper.
  const [routing, setRouting] = useState(null);

  // Share ONE paper with people to read, without making a stage for it.
  const [reviewing, setReviewing] = useState(null);
  const sendForReview = async (doc, userIds) => {
    try {
      const r = await api.eaSendForReview(doc.id, userIds);
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? r.document : d)));
      setReviewing(null);
      notify(`${doc.title} sent to ${r.sent} ${r.sent === 1 ? "person" : "people"} to read`, "success");
    } catch (e) { notify(e.message || "Could not send it for review", "error"); }
  };

  // Ask again, for whoever still owes this card a read — the people its CC
  // stage copied and anyone it was sent to for review.
  // The server decides who that is and whether the cooldown has passed; this
  // only reports what it did.
  const [reminding, setReminding] = useState(null);
  const remind = async (doc) => {
    setReminding(doc.id);
    try {
      const r = await api.eaRemindCc(doc.id);
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? r.document : d)));
      notify(`Reminded ${r.reminded} ${r.reminded === 1 ? "person" : "people"} about ${doc.title}`, "success");
    } catch (e) { notify(e.message || "Could not send the reminder", "error"); }
    finally { setReminding(null); }
  };

  const addDoc = async ({ file, title, note, stageId, boxes }) => {
    const landing = stages.find((s) => s.id === stageId) || stages[0];
    try {
      await api.eaAddDocument(board.id, { file, title, note, stageId, boxes });
      setAdding(null);
      notify(`${title || file.name} added to ${landing.name}`, "success");
      await load(); await onBoardChanged();
    } catch (e) { notify(e.message || "Could not add the document", "error"); }
  };
  const move = async (doc, stage, boxes) => {
    if (stage.id === doc.stageId) return;
    // What THIS paper does at that stage — its route may differ from the board.
    const r = routeFor(doc, stage.id);
    const signs = r ? r.action === "sign" : (stage.kind === "signature" || (!stage.kind && stage.requiresSignature));
    const target = r ? { ...stage, signer: r.person || null, ccPeople: r.people || [] } : stage;
    // Already laid out for this stage? Then the card just goes. Asking again
    // for a box that has been decided is the thing pre-placing them removes.
    const planned = doc.plannedBoxes?.[stage.id]?.length > 0;
    if (signs && !boxes && !planned) { setPlacing({ doc, stage: target }); return; }
    try {
      const updated = await api.eaMove(doc.id, { toStageId: stage.id, boxes });
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? updated : d)));
      setPlacing(null);
      const action = r ? r.action : null;
      notify(
        signs ? `Sent to ${target.signer?.name || "the signatory"} to sign`
          : action === "concern" ? `${target.signer?.name || "The reviewer"} has been asked for their concern`
            : (action ? action === "inform" : stage.kind === "cc") ? `${ccNames(target)} ${(target.ccPeople?.length ?? 1) > 1 ? "have" : "has"} been told to read ${doc.title}`
              : `${doc.title} moved to ${stage.name}`,
        "success");
      await onBoardChanged();
    } catch (e) {
      if (placing) throw e; // the placement modal shows it inline
      notify(e.message || "Could not move the document", "error");
    }
  };
  // Ask the signatory of the stage the card is ALREADY in — for a card that was
  // there before the stage was set to "Signs", or one sent back after a
  // rejection. Uses the planned box, or asks for one first.
  const send = async (doc, boxes) => {
    const stage = stages.find((s) => s.id === doc.stageId);
    if (!stage) return;
    const r = routeFor(doc, stage.id);
    const target = r ? { ...stage, signer: r.person || null } : stage;
    if (!boxes && !(doc.plannedBoxes?.[stage.id]?.length > 0)) { setPlacing({ doc, stage: target, send: true }); return; }
    try {
      const updated = await api.eaSend(doc.id, { boxes });
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? updated : d)));
      setPlacing(null);
      notify(`Sent to ${target.signer?.name || "the signatory"} to sign`, "success");
      await onBoardChanged();
    } catch (e) {
      if (placing) throw e;
      notify(e.message || "Could not send the document", "error");
    }
  };
  // Write down that this paper was approved at the stage it is sitting on, then
  // ask whether it should move on — approving and moving are two decisions, and
  // a paper is sometimes approved but not yet ready to travel.
  const [approving, setApproving] = useState(null);
  const approve = async (doc) => {
    const here = stages.find((s) => s.id === doc.stageId);
    setApproving(doc.id);
    try {
      const r = await api.eaApprove(doc.id);
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? r.document : d)));
      notify(`${doc.title} marked approved at ${here?.name || "this stage"}`, "success");
      await onBoardChanged();
      // A signature stage holds the card until it is signed, whoever approves
      // it — so do not offer a move the move route would refuse.
      if (r.heldBy) return notify(`It stays here until ${r.heldBy} signs`, "info");
      const next = r.nextStage && stages.find((s) => s.id === r.nextStage.id);
      if (!next) return;
      const go = await confirm({
        title: `Move it on to "${next.name}"?`,
        message: `${doc.title} is approved at ${here?.name || "this stage"}. The approval and the time it was given stay on the card wherever it goes.`,
        confirmLabel: `Move to ${next.name}`,
        cancelLabel: "Leave it here",
      });
      if (go) await move(r.document, next);
    } catch (e) { notify(e.message || "Could not mark it approved", "error"); }
    finally { setApproving(null); }
  };
  const unapprove = async (doc) => {
    try {
      const updated = await api.eaUnapprove(doc.id);
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? updated : d)));
      notify(`Approval removed from ${doc.title}`, "success");
      await onBoardChanged();
    } catch (e) { notify(e.message || "Could not undo the approval", "error"); }
  };

  const removeDoc = async (doc) => {
    if (!(await confirm({ title: `Remove "${doc.title}"?`, message: "The card and its trail are removed from this board. Any signature request it raised stays in your requests.", confirmLabel: "Remove", destructive: true }))) return;
    try { await api.eaDeleteDocument(doc.id); setDocs((ds) => ds.filter((d) => d.id !== doc.id)); await onBoardChanged(); }
    catch (e) { notify(e.message || "Could not remove the document", "error"); }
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

  if (!stages.length) {
    return (
      <div className="card p-10 text-center">
        <div className="font-display text-2xl mb-2">Set up the stages</div>
        <div className="text-sm opacity-60 max-w-md mx-auto mb-5">Name the steps a document goes through on this board — for example <em>Received</em>, <em>With the CEO</em>, <em>Signed</em>, <em>Filed</em>. A stage can ask an executive to sign.</div>
        <button className="btn-primary" onClick={() => setStageModal({ stage: null })}><Plus size={14} /> Add the first stage</button>
        {stageModal && <StageEditor stage={stageModal.stage} executives={executives} onSave={saveStage} onClose={() => setStageModal(null)} />}
      </div>
    );
  }

  const cardProps = {
    stages, tick, onMove: move, onOpen: open, onDownload: download, onRemove: removeDoc,
    onRemind: remind, onReview: (d) => setReviewing(d), onPlan: (d) => setPlanning(d), onSend: send,
    onApprove: approve, onUnapprove: unapprove, approving,
    onRoute: (d) => setRouting(d),
  };
  const docsIn = (s) => (docs || []).filter((d) => d.stageId === s.id);
  // What a stage asks for, in the same words as the stage editor.
  const asks = (s) => (s.kind === "cc" ? `${ccNames(s)} ${(s.ccPeople?.length ?? 1) > 1 ? "are" : "is"} shown it`
    : (s.kind === "signature" || s.requiresSignature) ? `${s.signer?.name || "Someone"} signs`
      : s.kind === "approval" ? "Marked approved here — nothing signed"
        : "A step on the way")
    + (s.notifyManagement ? ` · tells ${(s.managementPeople || []).length} in Executive Management` : "");
  const openStage = layout === "tiles" ? stages.find((s) => s.id === openStageId) : null;

  return (
    <div>
      {layout === "tiles" && openStage ? (
        // ---- one stage, on its own page (as Approved requests is) ----
        (() => {
          const i = stages.indexOf(openStage);
          const list = docsIn(openStage);
          return (
            <div>
              <BackHeader back={() => setOpenStageId(null)} title={`${i + 1}. ${openStage.name}`}
                step={`${list.length} document${list.length === 1 ? "" : "s"} · ${asks(openStage)}`}
                actions={<button className="btn-primary text-xs" onClick={() => setAdding({ stageId: openStage.id })}><Plus size={12} /> Add document</button>} />
              <div className="mt-5 grid gap-3 lg:grid-cols-2">
                {list.length === 0 && (
                  <div className="card p-8 text-sm opacity-50 text-center lg:col-span-2">Nothing in this stage right now.</div>
                )}
                {list.map((d) => <Card key={d.id} doc={d} stage={openStage} {...cardProps} reminding={reminding === d.id} />)}
              </div>
            </div>
          );
        })()
      ) : (
      <>
      <div className="flex items-center justify-between gap-2 flex-wrap mb-4">
        <div className="text-xs opacity-50">
          {docs ? `${docs.length} document${docs.length === 1 ? "" : "s"} on this board` : "Loading…"}
          {layout === "tiles" ? " · open a stage to see its documents" : " · drag a card onto a stage, or use Move to…"}
        </div>
        <div className="flex gap-2">
          <button className="btn-ghost text-xs" onClick={() => setStageModal({ stage: null })}><Plus size={12} /> Stage</button>
          <button className="btn-primary text-xs" onClick={() => setAdding({ stageId: stages[0]?.id })}><Plus size={12} /> Add document</button>
        </div>
      </div>

      {layout === "tiles" ? (
        // ---- the board as a dashboard: a tile per stage, in order ----
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          {stages.map((s, i) => {
            const list = docsIn(s);
            const waiting = list.filter((d) => d.waitingForSignature || d.notSent).length;
            return (
              <Tile key={s.id} color={stageColour(i)}
                icon={s.kind === "cc" ? Eye : s.kind === "approval" ? Stamp : (s.kind === "signature" || s.requiresSignature) ? PenLine : FileText}
                title={`${i + 1}. ${s.name}`}
                desc={`${asks(s)}${waiting ? ` · ${waiting} awaiting a signature` : ""}`}
                badge={list.length}
                onClick={() => setOpenStageId(s.id)} />
            );
          })}
        </div>
      ) : (
      /* The stages as a path: three to a row with → between them, ↓ at the end
         of a row, the next row running back the other way (flowLayout.js).
         It replaced a strip that scrolled sideways and hid half the board. */
      <FlowGrid count={stages.length} renderStage={(i) => {
        const s = stages[i];
        return (
          <StageColumn key={s.id} stage={s} index={i} total={stages.length} colour={stageColour(i)}
            docs={(docs || []).filter((d) => d.stageId === s.id)} stages={stages} tick={tick}
            menuOpen={menuFor === s.id} menuRef={menuFor === s.id ? menuRef : null}
            onMenu={() => setMenuFor(menuFor === s.id ? null : s.id)}
            onEdit={() => { setMenuFor(null); setStageModal({ stage: s }); }}
            onDelete={() => removeStage(s)} onShift={(dir) => shift(s, dir)}
            onDrop={(docId) => { const d = (docs || []).find((x) => x.id === docId); if (d) move(d, s); }}
            // Papers arrive at whichever step they are actually at, so every
            // column can start one — not only the first.
            onAddHere={() => setAdding({ stageId: s.id })}
            onMove={move} onOpen={open} onDownload={download} onRemove={removeDoc}
            onRemind={remind} onReview={(d) => setReviewing(d)} onPlan={(d) => setPlanning(d)} onRoute={(d) => setRouting(d)} onSend={send}
            onApprove={approve} onUnapprove={unapprove} approving={approving} reminding={reminding} />
        );
      }} />
      )}
      </>
      )}

      {stageModal && <StageEditor stage={stageModal.stage} executives={executives} onSave={saveStage} onClose={() => setStageModal(null)} />}
      {adding && <AddDocument stages={stages} initialStageId={adding.stageId} onAdd={addDoc} onClose={() => setAdding(null)} />}
      {planning && (
        <PlanSignatures doc={planning} stages={routeStages(planning, stages)} executives={executives}
          // What each stage asks for is now THIS paper's route, so the dialog
          // refreshes from the document it just changed — the board is untouched.
          onStagesChanged={(updated) => {
            setDocs((ds) => ds.map((d) => (d.id === updated.id ? updated : d)));
            setPlanning(updated);
          }}
          // "Save and send": setting the boxes is when the assistant means it to
          // go — so it goes, to the stage it is in or the next one that signs.
          onSaved={async (updated, next) => {
            setDocs((ds) => ds.map((d) => (d.id === updated.id ? updated : d))); setPlanning(null);
            if (next?.send) return send(updated);
            if (next?.moveTo) return move(updated, next.moveTo);
            notify("Signature layout saved", "success");
          }}
          onClose={() => setPlanning(null)} />
      )}
      {routing && (
        <RouteSettings key={routing.id} doc={routing} executives={executives}
          onSaved={(updated, message) => {
            setDocs((ds) => ds.map((d) => (d.id === updated.id ? updated : d)));
            setRouting(null);
            notify(message, "success");
          }}
          onClose={() => setRouting(null)} />
      )}
      {reviewing && (
        <SendForReview doc={reviewing} executives={executives} already={reviewing.review?.people}
          onSend={(ids) => sendForReview(reviewing, ids)} onClose={() => setReviewing(null)} />
      )}
      {placing && <PlaceSignature doc={placing.doc} stage={placing.stage} onConfirm={(boxes) => (placing.send ? send(placing.doc, boxes) : move(placing.doc, placing.stage, boxes))} onClose={() => setPlacing(null)} />}
      {preview && (
        <ModalShell title={preview.doc.title} onClose={() => { URL.revokeObjectURL(preview.file.base64); setPreview(null); }}>
          <div className="text-xs opacity-50 mb-3">{preview.doc.fileName}{preview.doc.currentFile === "signed" ? " · signed copy" : ""}</div>
          <Suspense fallback={<div className="p-10 text-sm opacity-50 text-center">Opening…</div>}><DocPreview file={preview.file} /></Suspense>
        </ModalShell>
      )}
    </div>
  );
}

// Lays the stages out by flowRows(): a grid of tiles with arrow gutters
// between them, so each arrow sits exactly between the two stages it joins.
// The number to a row follows the board's own width, not the window's.
function FlowGrid({ count, renderStage }) {
  const ref = useRef(null);
  const [perRow, setPerRow] = useState(3);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setPerRow(perRowFor(el.clientWidth));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const rows = flowRows(count, perRow);
  // Tile, arrow, tile, arrow, tile — the arrows get a narrow column of their own.
  const cols = Array.from({ length: perRow }, () => "minmax(0, 1fr)").join(" 2rem ");
  const arrow = { color: "var(--c-gold)" };
  return (
    <div ref={ref} className="pb-4">
      {rows.map((row, r) => (
        <div key={r}>
          <div className="grid items-stretch" style={{ gridTemplateColumns: cols }}>
            {row.slots.map((idx, j) => {
              const next = row.slots[j + 1];
              return [
                <div key={`s${j}`} className="min-w-0 flex">{idx === null ? null : renderStage(idx)}</div>,
                j < perRow - 1 && (
                  <div key={`a${j}`} className="flex items-start justify-center pt-5" aria-hidden="true">
                    {idx !== null && next != null && (row.reversed ? <ArrowLeft size={18} style={arrow} /> : <ArrowRight size={18} style={arrow} />)}
                  </div>
                ),
              ];
            })}
          </div>
          {row.downAt !== null && (
            <div className="grid" style={{ gridTemplateColumns: cols }} aria-hidden="true">
              <div className="flex justify-center py-2" style={{ gridColumn: row.downAt * 2 + 1 }}>
                <ArrowDown size={18} style={arrow} />
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function StageColumn({ stage, index, total, colour, docs, stages, tick, menuOpen, menuRef, onMenu, onEdit, onDelete, onShift, onDrop, onAddHere, onMove, onOpen, onDownload, onRemove, onRemind, onReview, onPlan, onRoute, onSend, onApprove, onUnapprove, approving, reminding }) {
  const [over, setOver] = useState(false);
  return (
    // A card, like every other surface in the app, rather than the flat grey
    // panel this used to be — and the stage's colour as a 3px bar along the
    // top, which is exactly how the Dashboard marks a stage. The two views now
    // show the same stage the same way instead of a bar here and a dot there.
    <div className="w-full min-w-0 flex flex-col card transition-colors"
      style={{
        // borderTopColor comes last on purpose: the drag-over state repaints
        // every border, and without it the stage would lose its colour exactly
        // when a card is hovering over it.
        ...(over ? { backgroundColor: "rgba(184,137,74,.12)", borderColor: "var(--c-gold)" } : null),
        borderTop: `3px solid ${colour}`,
        minHeight: 220,
      }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (!over) setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = e.dataTransfer.getData(DRAG); if (id) onDrop(id); }}>
      {/* No colour dot: the bar along the top says the same thing, and says it
          the way the Dashboard does. */}
      <div className="px-3 pt-3 pb-2 flex items-center gap-2 relative" ref={menuRef}>
        {/* The step's number on the path: on a snaking layout the second row
            reads right to left, and the number settles any doubt. */}
        <span className="w-5 h-5 rounded-full text-[10px] font-medium flex items-center justify-center shrink-0 tabular-nums"
          style={{ backgroundColor: colour, color: "#fff" }}>{index + 1}</span>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-sm truncate">{stage.name}</div>
          {/* What the stage asks for, in the words the stage editor used. A CC
              stage looked identical to a plain one before, which made a stage
              that notifies somebody indistinguishable from one that does not. */}
          {stage.kind === "cc"
            ? <div className="text-[11px] opacity-60 inline-flex items-center gap-1"><Eye size={10} /> {ccNames(stage)} {(stage.ccPeople?.length ?? 1) > 1 ? "are" : "is"} shown it</div>
            : (stage.kind === "signature" || stage.requiresSignature)
              ? <div className="text-[11px] opacity-60 inline-flex items-center gap-1"><PenLine size={10} /> {stage.signer?.name} signs</div>
              : null}
          {stage.notifyManagement && (
            <div className="text-[11px] opacity-60 inline-flex items-center gap-1" title={(stage.managementPeople || []).map((p) => p.name).join(", ")}>
              <Megaphone size={10} /> Tells {(stage.managementPeople || []).length} in Executive Management
            </div>
          )}
        </div>
        <span className="text-xs opacity-50 tabular-nums">{docs.length}</span>
        {/* Every column can start a document, not only the first: a paper
            arrives at whichever step it is actually at. */}
        <button className="btn-ghost px-1 py-1 text-xs" title={`Add a document to ${stage.name}`}
          aria-label={`Add a document to ${stage.name}`} onClick={onAddHere}><Plus size={13} /></button>
        <button className="btn-ghost px-1 py-1 text-xs" aria-label={`Options for ${stage.name}`} onClick={onMenu}><Ellipsis size={13} /></button>
        {menuOpen && (
          <div className="absolute right-2 top-full z-20 rounded-lg overflow-hidden text-sm" style={{ backgroundColor: "var(--c-paper)", border: "1px solid var(--c-ink-10)", boxShadow: "0 8px 24px rgba(15,26,46,.16)", minWidth: 170 }}>
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" onClick={onEdit}><Pencil size={13} className="opacity-70" /> Edit stage</button>
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" disabled={index === 0} onClick={() => onShift(-1)}><ChevronLeft size={13} className="opacity-70" /> Move earlier</button>
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" disabled={index === total - 1} onClick={() => onShift(1)}><ChevronRight size={13} className="opacity-70" /> Move later</button>
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" style={{ color: "var(--c-rust-deep)" }} onClick={onDelete}><Trash2 size={13} className="opacity-80" /> Delete</button>
          </div>
        )}
      </div>
      <div className="px-2 pb-2 space-y-2 flex-1">
        {docs.map((d) => <Card key={d.id} doc={d} stage={stage} stages={stages} tick={tick} onMove={onMove} onOpen={onOpen} onDownload={onDownload} onRemove={onRemove} onRemind={onRemind} onReview={onReview} onPlan={onPlan} onRoute={onRoute} onSend={onSend} onApprove={onApprove} onUnapprove={onUnapprove} approving={approving} reminding={reminding === d.id} />)}
        {/* The empty state was a dead label on every column but the first,
            which quietly said "documents begin over there". It is the same
            invitation everywhere now, and it is clickable. */}
        {!docs.length && (
          <button onClick={onAddHere}
            className="w-full text-xs opacity-50 hover:opacity-90 text-center py-8 rounded-lg transition-opacity"
            style={{ border: "1px dashed var(--c-ink-18)" }}>
            <Plus size={13} className="inline mr-1 align-middle" />
            Add a document{index === 0 ? " to start" : ` to ${stage.name}`}
            <span className="block mt-1 opacity-70">or drop a card here</span>
          </button>
        )}
      </div>
    </div>
  );
}

function Card({ doc, stage, stages, tick, onMove, onOpen, onDownload, onRemove, onRemind, onReview, onPlan, onRoute, onSend, onApprove, onUnapprove, approving, reminding }) {
  const [menu, setMenu] = useState(false);
  const ref = useRef(null);
  // How many signatories already have a box waiting for them. On the button, so
  // a prepared paper can be told from an unprepared one without opening it.
  const plannedCount = Object.values(doc.plannedBoxes || {}).filter((b) => b?.length).length;
  // `tick` already re-renders the card every minute for the dwell time, so the
  // reminder becomes available on its own when the cooldown passes rather than
  // staying greyed out until someone reloads the board.
  void tick;
  // One button chases BOTH asks — the stage's readers and anyone the paper was
  // sent to for review — because an assistant chasing a document does not care
  // which of the two routes asked them.
  const owing = (doc.cc?.canRemind ? doc.cc.notified - doc.cc.viewed : 0)
    + (doc.review?.canRemind ? doc.review.notified - doc.review.viewed : 0);
  const nextRemind = Math.max(
    doc.cc?.canRemind ? (doc.cc.remindableAt || 0) : 0,
    doc.review?.canRemind ? (doc.review.remindableAt || 0) : 0);
  const remindReady = !nextRemind || Date.now() >= nextRemind;
  useEffect(() => {
    if (!menu) return;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setMenu(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);
  // The approval trail. It follows the DOCUMENT, so a card that was approved
  // two stages ago still says so here — that is the whole point of stamping it.
  const approvals = doc.approvals || [];
  const approvedHere = approvals.find((a) => a.stageId === doc.stageId);
  const earlier = approvals.filter((a) => a.stageId !== doc.stageId).at(-1);
  const approvalTip = approvals
    .map((a) => `${a.stageName} — approved ${fmtWhen(a.at)}${a.by ? ` by ${a.by}` : ""}`)
    .join("\n");
  const rq = doc.request;
  // What this paper does where it is now, and next — from its own route.
  const hereRoute = routeFor(doc, doc.stageId);
  const nextUp = doc.next;
  const status = rq ? (rq.status === "approved" || rq.status === "approved_pending" ? "signed" : rq.status === "rejected" ? "rejected" : rq.status === "pending" ? "waiting" : "other") : null;
  const inStage = Date.now() - doc.enteredStageAt; void tick;

  return (
    // The column is now a card too, so a card sitting on it needs to be lifted
    // rather than outlined — otherwise two identical paper surfaces meet and
    // the card's edge disappears into the column.
    <div className="card p-3 space-y-2 min-w-0" draggable={!doc.waitingForSignature}
      style={{
        cursor: doc.waitingForSignature ? "default" : "grab",
        opacity: doc.waitingForSignature ? 0.92 : 1,
        boxShadow: "0 1px 3px rgba(15,26,46,.10)",
      }}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG, doc.id); e.dataTransfer.effectAllowed = "move"; }}>
      <div className="flex items-start gap-2">
        <GripVertical size={13} className="opacity-25 shrink-0 mt-0.5 hidden sm:block" aria-hidden="true" />
        <div className="w-7 h-7 rounded-md flex items-center justify-center shrink-0" style={{ backgroundColor: "rgba(15,26,46,.06)" }}>
          {doc.fileType === "pdf" ? <FileText size={13} /> : <FileSpreadsheet size={13} />}
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-medium text-sm leading-snug break-words">{doc.title}</div>
          <div className="text-[11px] opacity-50 truncate">{doc.fileName}{doc.currentFile === "signed" ? " · signed" : ""}</div>
        </div>
        <button className="btn-ghost px-1.5 py-1 shrink-0" onClick={() => onRoute(doc)}
          aria-label="Route for this document" title="Route for this document — who does what at each stage">
          <Settings2 size={14} />
        </button>
      </div>
      {nextUp && (
        <div className="text-[11px] opacity-70 truncate" title={`Next: ${nextUp.stageName}`}>
          Next: {nextUp.stageName} · {nextUp.person?.name ? `${nextUp.person.name} · ` : ""}{ACTION_LABEL[nextUp.action]}
        </div>
      )}
      {doc.note && <div className="text-xs opacity-60 line-clamp-2">{doc.note}</div>}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="pill" style={{ backgroundColor: "rgba(15,26,46,.06)", textTransform: "none", letterSpacing: 0 }} title={`In ${stage.name} since ${fmtWhen(doc.enteredStageAt)}`}><Clock size={10} /> {fmtDuration(inStage)}</span>
        {doc.completedAt && !doc.notSent && !doc.waitingForSignature && <span className="pill pill-approved"><CircleCheck size={10} /> Complete</span>}
        {status === "waiting" && <span className="pill pill-pending"><Hourglass size={10} /> Awaiting {rq.signerName?.split(" ")[0]}</span>}
        {status === "signed" && <span className="pill pill-approved"><CircleCheck size={10} /> Signed by {rq.signerName?.split(" ")[0]}</span>}
        {status === "rejected" && <span className="pill pill-rejected" title={rq.rejectReason || ""}><CircleAlert size={10} /> Rejected{rq.rejectReason ? ` — ${rq.rejectReason}` : ""}</span>}
        {/* A CC stage never holds the card, so the only thing worth showing is
            whether the person has actually opened it — "sent" on its own tells
            the assistant nothing they did not already know. */}
        {doc.cc && (() => {
          // With several people copied this is a COUNT, not a name. The names
          // and their individual state go in the tooltip, where a long list
          // cannot push the card apart.
          const { notified, viewed, people } = doc.cc;
          const tip = people.map((p) => `${p.name} — ${p.viewedAt ? `opened ${fmtWhen(p.viewedAt)}` : "not opened"}`).join("\n");
          const one = notified === 1;
          if (viewed === notified) {
            return (
              <span className="pill pill-approved" title={tip}>
                <Eye size={10} /> {one ? `Seen by ${people[0].name.split(" ")[0]}` : `Seen by all ${notified}`}
              </span>
            );
          }
          return (
            <span className="pill" style={{ backgroundColor: "rgba(15,26,46,.06)", textTransform: "none", letterSpacing: 0 }} title={tip}>
              <Eye size={10} /> {viewed === 0 ? (one ? "Not opened yet" : `None of ${notified} opened`) : `Seen by ${viewed} of ${notified}`}
            </span>
          );
        })()}
        {/* Shown separately from the stage's own readers: these people were
            asked about this paper in particular, and lumping the two together
            would make it impossible to tell which ask is outstanding. */}
        {doc.review && (
          <span className={`pill ${doc.review.viewed === doc.review.notified ? "pill-approved" : ""}`}
            style={doc.review.viewed === doc.review.notified ? undefined : { backgroundColor: "rgba(15,26,46,.06)", textTransform: "none", letterSpacing: 0 }}
            title={doc.review.people.map((p) => `${p.name} — ${p.viewedAt ? `read ${fmtWhen(p.viewedAt)}` : "not read"}`).join("\n")}>
            <Eye size={10} /> Review: {doc.review.viewed} of {doc.review.notified} read
          </span>
        )}
        {/* Executive Management told at a "notify on arrival" stage. */}
        {doc.management && (
          <span className={`pill ${doc.management.viewed === doc.management.notified ? "pill-approved" : ""}`}
            style={doc.management.viewed === doc.management.notified ? undefined : { backgroundColor: "rgba(15,26,46,.06)", textTransform: "none", letterSpacing: 0 }}
            title={doc.management.people.map((p) => `${p.name} — ${p.viewedAt ? `opened ${fmtWhen(p.viewedAt)}` : "not opened"}`).join("\n")}>
            <Megaphone size={10} /> Management told: {doc.management.viewed} of {doc.management.notified} opened
          </span>
        )}
        {doc.notSent && <span className="pill pill-pending"><Hourglass size={10} /> Not sent yet</span>}
        {/* Approved HERE reads as a decision taken at this stage; approved
            earlier travels with the card, so the stage it lands on can see the
            one before it signed off, and when. Both carry the whole trail in
            the tooltip. */}
        {approvedHere ? (
          <span className="pill pill-approved" title={approvalTip}>
            <Stamp size={10} /> Approved {fmtWhen(approvedHere.at)}
          </span>
        ) : earlier ? (
          <span className="pill" style={{ backgroundColor: "rgba(15,26,46,.06)", textTransform: "none", letterSpacing: 0 }} title={approvalTip}>
            <Stamp size={10} /> Approved at {earlier.stageName} · {fmtWhen(earlier.at)}
          </span>
        ) : null}
        {/* Put here from "Files for Senior Executive Management": the employee's
            own request, which the executive signs as usual — this follows it. */}
        {doc.source && (
          <span className={`pill ${doc.source.status === "approved" ? "pill-approved" : doc.source.status === "rejected" ? "pill-rejected" : ""}`}
            style={doc.source.status === "approved" || doc.source.status === "rejected" ? undefined : { backgroundColor: "rgba(184,137,74,.14)", textTransform: "none", letterSpacing: 0 }}
            title={`Sent by ${doc.source.requestorName || "an employee"}`}>
            <Inbox size={10} /> From {doc.source.requestorName?.split(" ")[0] || "employee"} ·{" "}
            {doc.source.status === "approved" ? `signed${doc.source.signedBy?.length ? ` by ${doc.source.signedBy.at(-1).split(" ")[0]}` : ""}`
              : doc.source.status === "rejected" ? "rejected"
                : doc.source.awaiting ? `awaiting ${doc.source.awaiting.split(" ")[0]}` : doc.source.status}
          </span>
        )}
      </div>
      {/* On a signing stage that has not asked anyone (the stage was set to
          "Signs" after the card arrived), or after a rejection: say so, and
          offer the one button that sends it. */}
      {(doc.notSent || status === "rejected") && (
        <button className="btn-gold text-xs w-full justify-center" onClick={() => onSend(doc)}
          title="Put it in their queue and email them, exactly like a normal request">
          <Send size={12} /> {status === "rejected" ? "Send again to" : "Send to"} {(hereRoute ? hereRoute.person?.name : stage.signer?.name) || "the signatory"}
        </button>
      )}
      {/* Wraps onto a second line in a narrow tile instead of spilling out of
          the card (Move to… used to hang over the next column). */}
      <div className="flex items-center flex-wrap gap-1 pt-1 relative" ref={ref}>
        <button className="btn-ghost text-xs px-2 py-1" onClick={() => onOpen(doc)} title="Preview"><Eye size={12} /></button>
        <button className="btn-ghost text-xs px-2 py-1" onClick={() => onDownload(doc)} title="Download"><Download size={12} /></button>
        {/* Every signature box for this paper, on one view of the page, before
            any of them is needed. */}
        <button className="btn-ghost text-xs px-2 py-1" onClick={() => onPlan(doc)}
          title={plannedCount ? `${plannedCount} signature box set — open the layout` : "Place every signature box now, on one view of the page"}><PenLine size={12} /> Boxes{plannedCount ? ` (${plannedCount})` : ""}</button>
        {/* Write down that this stage approved it. Offered only where it has
            not been stamped yet — a second stamp for the same stage would say
            nothing the first does not. */}
        {!approvedHere && (
          <button className="btn-ghost text-xs px-2 py-1" disabled={approving === doc.id} onClick={() => onApprove(doc)}
            title={`Mark this document approved at "${stage.name}" — the time is recorded and travels with the card`}>
            <Stamp size={12} /> {approving === doc.id ? "…" : "Approve"}
          </button>
        )}
        {/* A one-off: this paper needs another pair of eyes, without reshaping
            the board to say so. */}
        <button className="btn-ghost text-xs px-2 py-1" onClick={() => onReview(doc)}
          title="Share this document with someone to read — no signature"><Eye size={12} /> Review</button>
        {/* Nothing holds a card on a CC stage, so a document can sit unread
            while the board looks perfectly healthy. This is the only way to ask
            again — and it is offered only while somebody still has not opened
            it, because reminding a person who already read it is how reminders
            become noise. */}
        {(doc.cc?.canRemind || doc.review?.canRemind) && (
          <button className="btn-ghost text-xs px-2 py-1" disabled={reminding || !remindReady}
            title={remindReady
              ? `Remind the ${owing} who have not opened it`
              : `Already reminded — next reminder after ${fmtWhen(nextRemind)}`}
            onClick={() => onRemind(doc)}>
            <BellRing size={12} /> {reminding ? "…" : "Remind"}
          </button>
        )}
        <button className="btn-ghost text-xs px-2 py-1 ml-auto" onClick={() => setMenu((m) => !m)} disabled={doc.waitingForSignature}
          title={doc.waitingForSignature ? `Waiting for ${rq?.signerName} to sign` : "Move to another stage"}><FolderInput size={12} /> Move to…</button>
        {menu && (
          <div className="absolute right-0 top-full mt-1 z-20 rounded-lg overflow-hidden text-sm" style={{ backgroundColor: "var(--c-paper)", border: "1px solid var(--c-ink-10)", boxShadow: "0 8px 24px rgba(15,26,46,.16)", minWidth: 200 }}>
            {nextUp && (
              <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 border-b font-medium" style={{ borderColor: "var(--c-ink-10)" }}
                onClick={() => { setMenu(false); const s = stages.find((x) => x.id === nextUp.stageId); if (s) onMove(doc, s); }}>
                <ArrowRight size={13} className="opacity-70" /> <span className="flex-1 truncate">Next: {nextUp.stageName}</span>
              </button>
            )}
            {stages.filter((s) => s.id !== doc.stageId).map((s) => {
              const r = routeFor(doc, s.id);
              return (
              <button key={s.id} className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" onClick={() => { setMenu(false); onMove(doc, s); }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: stageColour(stages.indexOf(s)) }} />
                <span className="flex-1 truncate">{s.name}</span>
                {r?.action === "skip"
                  ? <span className="text-[10px] opacity-50">skipped</span>
                  : (r ? r.action === "sign" : s.requiresSignature) && <PenLine size={11} className="opacity-50" />}
              </button>
              );
            })}
            {/* A stamp is a record, and a record that cannot be corrected is a
                worse record. Kept out of the main row so it is not one click
                away from the Approve button it undoes. */}
            {approvedHere && (
              <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 border-t" style={{ borderColor: "var(--c-ink-10)" }}
                onClick={() => { setMenu(false); onUnapprove(doc); }}>
                <Stamp size={13} className="opacity-60" /> Undo the approval here
              </button>
            )}
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 border-t" style={{ borderColor: "var(--c-ink-10)", color: "var(--c-rust-deep)" }} onClick={() => { setMenu(false); onRemove(doc); }}>
              <Trash2 size={13} className="opacity-80" /> Remove from board
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
