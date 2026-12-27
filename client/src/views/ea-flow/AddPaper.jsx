import { useEffect, useMemo, useRef, useState } from "react";
import { Upload, FileText, Send, ArrowLeft, ArrowRight, Check } from "lucide-react";
import { api } from "../../api.js";
import { fileTooLarge } from "../../lib/constants.js";
import { PathCard } from "./FlowPath.jsx";
import { PathEditor } from "./PathEditor.jsx";
import { BoxPlacer } from "./BoxPlacer.jsx";
import { routeFromStages, toDraft, fromDraft, rowChanged, rowPayload, draftProblem, startIndex, draftStations,
  routeInWords, asksSomeone, whoAt, names } from "./status.js";

// Adding a paper, guided along the path it will travel (owner, 2026-12-27):
//   1  which paper            the file, and the name people will see
//   2  what happens to it     every step, changeable for this paper only
//   3  where each one signs   every signature box, on one view of the page
//   4  send                   the route read back in words, and one button
// The path above follows every choice, so the assistant sees the journey
// before anybody is asked. Nothing reaches the server until the last step:
// the file, its route and its boxes then go together.
const STEPS = ["Choose the paper", "Check the path", "Place the signatures", "Send"];

export function AddPaper({ board, executives, notify, onDone, onCancel }) {
  const original = useMemo(() => routeFromStages(board.stages), [board.stages]);
  const [step, setStep] = useState(1);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState(() => toDraft(original));
  const [from, setFrom] = useState(0);          // filed further along than the first step
  const [boxes, setBoxes] = useState({});
  const [active, setActive] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const topRef = useRef(null);

  // The chosen file, for the viewer. Freed when it changes or the screen closes.
  const [view, setView] = useState(null);
  useEffect(() => {
    if (!file) { setView(null); return undefined; }
    const url = URL.createObjectURL(file);
    setView({ name: file.name, ext: file.name.split(".").pop().toLowerCase() === "pdf" ? "pdf" : "xlsx", base64: url });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const known = [...executives, ...original.flatMap((r) => [r.person, ...(r.people || [])]).filter(Boolean)];
  const start = startIndex(rows, from);
  const startRow = fromDraft(rows[start], known);
  // Does the paper wait with the assistant where it starts, or is someone
  // asked the moment it is added?
  const startsWithYou = !asksSomeone(startRow);
  const afterIdx = rows.findIndex((r, i) => i > start && r.action !== "skip");
  const afterRow = afterIdx >= 0 ? fromDraft(rows[afterIdx], known) : null;
  const signers = rows.map((r, i) => ({ r: fromDraft(r, known), i }))
    .filter(({ r, i }) => i >= start && r.action === "sign")
    .map(({ r, i }) => ({ stageId: r.stageId, name: r.person?.name || r.stageName, index: i }));
  const unplaced = signers.filter((s) => !(boxes[s.stageId] || []).length);
  const words = routeInWords(rows.map((r) => fromDraft(r, known)), start);

  useEffect(() => {
    if (!signers.some((s) => s.stageId === active)) setActive((unplaced[0] || signers[0])?.stageId || "");
  }, [signers.map((s) => s.stageId).join(), active]);

  const pick = (f) => {
    if (!f) return;
    const ext = f.name.split(".").pop().toLowerCase();
    if (!["pdf", "xlsx", "xls"].includes(ext)) return setErr("Choose a PDF or an Excel file.");
    const tooBig = fileTooLarge(f);
    if (tooBig) return setErr(tooBig);
    setErr(""); setFile(f); setBoxes({});
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ""));
  };
  const patch = (stageId, p) => { setErr(""); setRows((rs) => rs.map((r) => (r.stageId === stageId ? { ...r, ...p } : r))); };
  const go = (n) => { setErr(""); setStep(n); topRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }); };

  const next = () => {
    if (step === 1) {
      if (!file) return setErr("Choose the file first.");
      if (!title.trim()) return setErr("Give the paper a name people will recognise.");
    }
    if (step === 2) {
      const problem = draftProblem(rows, start);
      if (problem) return setErr(problem);
      // Boxes belong to the people who sign; forget any for a step that no
      // longer does.
      const keep = new Set(signers.map((s) => s.stageId));
      setBoxes((b) => Object.fromEntries(Object.entries(b).filter(([id]) => keep.has(id))));
    }
    if (step === 3 && unplaced.length) return setErr(`Place a box for ${names(unplaced)} first — click their name, then the page.`);
    go(step + 1);
  };

  // `send`: move it on from where it starts. Otherwise it is only added there.
  const add = async (send) => {
    if (busy) return;
    setBusy(true); setErr("");
    let doc;
    try {
      doc = await api.eaAddDocument(board.id, {
        file, title: title.trim(), note: note.trim(), stageId: startRow.stageId,
        route: rows.filter((r, i) => i >= start && rowChanged(r, original[i])).map(rowPayload),
        plannedBoxes: Object.fromEntries(signers.filter((s) => (boxes[s.stageId] || []).length).map((s) => [s.stageId, boxes[s.stageId]])),
      });
    } catch (e) { setErr(e.message || "Could not add the paper"); setBusy(false); return; }
    if (!startsWithYou) return onDone(doc, `Sent. ${whoAt(startRow) || startRow.stageName} has been asked.`);
    if (!send || !afterRow) return onDone(doc, `${doc.title} added. It is with you at ${startRow.stageName}.`);
    try {
      const moved = await api.eaMove(doc.id, { toStageId: afterRow.stageId });
      onDone(moved, asksSomeone(afterRow) ? `Sent. ${whoAt(afterRow) || afterRow.stageName} has been asked.` : `${doc.title} added and moved to ${afterRow.stageName}.`);
    } catch (e) {
      // The paper exists, with its path and boxes; only the sending failed.
      notify(`${doc.title} was added but could not be sent: ${e.message || "try Send again"}`, "error");
      onDone(doc, null);
    }
  };

  const firstAsked = startsWithYou ? afterRow : startRow;
  const sendLabel = firstAsked && asksSomeone(firstAsked) ? `Send to ${whoAt(firstAsked) || firstAsked.stageName}`
    : firstAsked ? `Add it and move to ${firstAsked.stageName}` : "Add the paper";

  return (
    <div className="space-y-4" ref={topRef}>
      <PathCard label={`The path for ${title.trim() ? `"${title.trim()}"` : "this paper"}`}
        hint="This is the paper's journey, in order. It follows what you choose below."
        stations={draftStations(rows, known, { from, boxes, showBoxes: step >= 3 })} words={words}
        activeId={step === 3 ? active : ""} onPick={step === 3 ? (s) => { if (signers.some((x) => x.stageId === s.id)) setActive(s.id); } : undefined} />

      <section className="card p-4 sm:p-6" aria-live="polite">
        <div className="text-[10px] tracking-widest uppercase opacity-60 mb-2">Adding a paper</div>
        <ol className="flex flex-wrap gap-1.5 mb-5">
          {STEPS.map((label, i) => (
            <li key={label} className="text-xs px-3 py-1.5 rounded-full inline-flex items-center gap-1.5" aria-current={step === i + 1 ? "step" : undefined}
              style={step === i + 1 ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" }
                : step > i + 1 ? { backgroundColor: "rgba(45,95,47,.12)", color: "var(--c-forest)" } : { backgroundColor: "var(--c-ink-08)", opacity: 0.7 }}>
              {step > i + 1 ? <Check size={12} /> : <span className="tabular-nums">{i + 1}</span>} {label}
            </li>
          ))}
        </ol>

        {step === 1 && (
          <div className="space-y-4 max-w-2xl">
            <h2 className="font-display text-2xl">Which paper are you sending?</h2>
            <div className="rounded-lg p-6 text-center cursor-pointer" role="button" tabIndex={0}
              style={{ border: "1.5px dashed var(--c-ink-18)", backgroundColor: "#fff" }}
              onClick={() => inputRef.current?.click()}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files?.[0]); }}>
              <input ref={inputRef} type="file" accept=".pdf,.xlsx,.xls" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
              {file ? (
                <div className="text-sm"><span className="inline-flex items-center gap-2 font-medium" style={{ overflowWrap: "anywhere" }}><FileText size={16} /> {file.name}</span>
                  <div className="text-xs opacity-60 mt-1">Click to choose a different file</div></div>
              ) : (
                <div className="opacity-70 text-sm"><Upload size={20} className="mx-auto mb-2" />Drop a PDF or Excel file here, or click to choose</div>
              )}
            </div>
            <label className="block">
              <div className="text-[10px] tracking-widest uppercase opacity-60 mb-1">Name</div>
              <input type="text" value={title} maxLength={120} placeholder="What people will see, e.g. Expense submission" className="w-full" onChange={(e) => { setErr(""); setTitle(e.target.value); }} />
            </label>
            <label className="block">
              <div className="text-[10px] tracking-widest uppercase opacity-60 mb-1">Note (optional)</div>
              <textarea value={note} rows={2} maxLength={2000} placeholder="Anything the people who sign it should know" className="w-full" onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <h2 className="font-display text-2xl">This is what will happen</h2>
            <p className="text-sm opacity-70 max-w-3xl">The path above is this paper's journey. These are the usual steps of <span className="font-medium">{board.name}</span>; change what any step does and it applies to this paper only.</p>
            <PathEditor rows={rows} original={original} executives={executives} onPatch={patch} from={from} />
            <label className="flex items-center gap-2 text-sm flex-wrap pt-1">
              <span className="opacity-70">It starts at</span>
              <select className="text-sm" value={from} aria-label="The step this paper starts at" onChange={(e) => { setErr(""); setFrom(Number(e.target.value)); }}>
                {rows.map((r, i) => <option key={r.stageId} value={i}>{i === 0 ? `${r.stageName} — the beginning` : `${i + 1}. ${r.stageName}`}</option>)}
              </select>
              <span className="text-xs opacity-60">Change this only for a paper that has already passed the earlier steps.</span>
            </label>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <h2 className="font-display text-2xl">
              {!signers.length ? "No signatures on this paper" : unplaced.length ? `Where does ${signers.find((s) => s.stageId === active)?.name || unplaced[0].name} sign?` : "Every signature has its place"}
            </h2>
            {!signers.length ? (
              <p className="text-sm opacity-70">Nobody on its path signs, so there is nothing to place. Go on to send it.</p>
            ) : (
              <>
                <p className="text-sm opacity-70">
                  {unplaced.length ? "Click the page where the signature should go. The next person is picked for you." : "To move a box, drag it. For a second box for someone, click their name, then the page."}
                  {" "}Everyone still signs in turn; this only decides where.
                </p>
                <BoxPlacer file={view} signers={signers} boxes={boxes} onBoxes={(b) => { setErr(""); setBoxes(b); }} active={active} onActive={setActive} />
              </>
            )}
          </div>
        )}

        {step === 4 && (
          <div className="space-y-3 max-w-3xl">
            <h2 className="font-display text-2xl">Ready to send</h2>
            <p className="text-base" style={{ overflowWrap: "anywhere" }}>
              <span className="font-medium">{title.trim()}</span>
              {words.length ? <>: {words.map((w, i) => <span key={i}>{i > 0 && " → "}<span className="font-medium">{w}</span></span>)} → <span className="font-medium">complete</span>.</> : " — nobody is asked for anything on its path."}
            </p>
            <p className="text-sm opacity-70">
              {startsWithYou
                ? "After you send it you do not need to move it again. Each person is asked in turn, and you can watch it travel along the path."
                : `It starts at ${startRow.stageName}, so ${whoAt(startRow) || "they"} ${(startRow.people || []).length > 1 ? "are" : "is"} asked as soon as you add it. After that it moves on by itself.`}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className="btn-gold" disabled={busy} onClick={() => add(true)}><Send size={14} /> {busy ? "Sending…" : sendLabel}</button>
              {startsWithYou && afterRow && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => add(false)} title={`Add it at ${startRow.stageName} and send it later`}>Keep it with me for now</button>
              )}
            </div>
          </div>
        )}

        <div className="text-sm mt-3 min-h-[20px]" role="alert" style={{ color: "var(--c-rust)" }}>{err}</div>
        <div className="flex flex-wrap gap-2 mt-1">
          <button type="button" className="btn-ghost" disabled={busy} onClick={step === 1 ? onCancel : () => go(step - 1)}>
            {step === 1 ? "Cancel" : <><ArrowLeft size={14} /> Back</>}
          </button>
          {step < 4 && <button type="button" className="btn-primary" onClick={next}>Next <ArrowRight size={14} /></button>}
        </div>
      </section>
    </div>
  );
}
