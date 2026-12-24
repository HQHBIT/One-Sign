import { useEffect, useMemo, useState, lazy, Suspense } from "react";
import { PenLine, Check, Eye, Minus, ChevronDown, Send, Stamp, CircleCheck, SkipForward } from "lucide-react";
import { api } from "../../api.js";
import { ModalShell } from "../../components/ModalShell.jsx";
import { stageColour, withCurrent } from "./time.js";
import { KIND_ACTION } from "./route.js";

const DocPreview = lazy(() => import("../../viewer.jsx").then((m) => ({ default: m.DocPreview })));

// Lay out EVERY signature box on one view of the page.
//
// Placing them one stage at a time, days apart, means never seeing them
// together — and no way to tell whether the third signature will land on top of
// the second. Here each signatory gets a colour, you pick whose box you are
// placing, and the whole page shows the finished layout as you build it.
//
// It also decides, per stage, WHETHER a signature is wanted at all: a column
// that asks nobody has no box to place, and the commonest reason a signatory
// looks "missing" from this screen is that their column was never set to ask
// for one. Answering that here, rather than in a separate stage editor, means
// the question is settled where it is actually being asked.
//
// Marker ids carry their stage, because the viewer hands back only an id when a
// box is dragged or deleted and we have to know whose it was.
const markerId = (stageId, i) => `${stageId}::${i}`;
const parseMarkerId = (id) => {
  const at = String(id).lastIndexOf("::");
  return at < 0 ? null : { stageId: String(id).slice(0, at), index: Number(String(id).slice(at + 2)) };
};

const kindOf = (s) => s?.kind || (s?.requiresSignature ? "signature" : "plain");

// What a stage can do for THIS paper, in the words this screen uses.
// "Reads" is the CC stage: shown the document, never asked to sign.
const ASKS = [
  ["plain", "No one", Minus],
  ["signature", "Signs", PenLine],
  ["review", "Concern", CircleCheck],
  ["cc", "Reads", Eye],
  ["approval", "Approves", Stamp],
  ["skip", "Skip", SkipForward],
];
// The kinds that name one person.
const ONE_PERSON = ["signature", "review", "approval"];
// Only stages ahead of the card can change; the server refuses the rest.
const isLocked = (s) => !!s.routeState && s.routeState !== "ahead";

export function PlanSignatures({ doc, stages, executives, onSaved, onStagesChanged, onClose }) {
  const signatureStages = useMemo(
    () => (stages || []).filter((s) => kindOf(s) === "signature"), [stages]);

  const [file, setFile] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [savingStage, setSavingStage] = useState(null);
  // Which stage's reader list is open. Tick boxes for several people need room,
  // so only one stage shows them at a time.
  const [openCc, setOpenCc] = useState(null);
  // A choice that still needs a person (stage id -> kind): shown with its
  // picker, saved only once somebody is chosen.
  const [pending, setPending] = useState({});
  const unpend = (id) => setPending((p) => { const next = { ...p }; delete next[id]; return next; });
  const [byStage, setByStage] = useState(() => {
    const seed = {};
    for (const s of signatureStages) seed[s.id] = (doc.plannedBoxes?.[s.id] || []).map((b) => ({ ...b }));
    return seed;
  });
  const [active, setActive] = useState(signatureStages[0]?.id || "");

  // A stage can stop asking for a signature while this is open. Keep the chip
  // selection on one that still has somewhere to put a box.
  useEffect(() => {
    if (!signatureStages.some((s) => s.id === active)) setActive(signatureStages[0]?.id || "");
  }, [signatureStages, active]);

  useEffect(() => {
    let url = null, dead = false;
    api.eaDocumentFileUrl(doc.id)
      .then((u) => {
        if (dead) { URL.revokeObjectURL(u); return; }
        url = u;
        setFile({ name: doc.fileName, ext: doc.fileType === "pdf" ? "pdf" : "xlsx", base64: u });
      })
      .catch((e) => setErr(e.message || "Could not open the document"));
    return () => { dead = true; if (url) URL.revokeObjectURL(url); };
  }, [doc.id]);

  // What a stage asks for, for THIS paper only (owner, 2026-12-22) — saved to
  // the document's route; the board's stage is never changed from here.
  const setAsk = async (stage, kind, extra) => {
    if (busy || savingStage) return;
    if (isLocked(stage)) {
      setErr(`The card is at or past "${stage.name}" — move it back to change this stage`);
      return;
    }
    if (kind === "cc" && !extra?.ccIds?.length && !(stage.ccPeople || []).length) {
      // A reading stage with nobody on it would be refused by the server. Open
      // the list instead of failing, so the next click is the useful one.
      setPending((p) => ({ ...p, [stage.id]: "cc" }));
      setOpenCc(stage.id);
      setErr(null);
      return;
    }
    // A choice made in the dropdown wins, "Nobody" included. Otherwise keep
    // whoever is named; signing and concern need someone, approving does not.
    const personId = !ONE_PERSON.includes(kind) ? null
      : extra && "signerId" in extra ? (extra.signerId || null)
      : (stage.signer?.id || null);
    // Never pick somebody for the assistant: show the picker and wait.
    if ((kind === "signature" || kind === "review") && !personId) {
      setPending((p) => ({ ...p, [stage.id]: kind }));
      setErr(null);
      return;
    }
    setSavingStage(stage.id); setErr(null);
    try {
      const updated = await api.eaSetRoute(doc.id, [{
        stageId: stage.id, action: KIND_ACTION[kind], personId,
        peopleIds: kind === "cc" ? (extra?.ccIds || (stage.ccPeople || []).map((p) => p.id)) : [],
      }]);
      // Boxes for a stage that no longer signs are not a layout any more. The
      // server drops them; drop them here too so the screen agrees.
      if (kind !== "signature") setByStage((prev) => { const next = { ...prev }; delete next[stage.id]; return next; });
      if (kind !== "cc") setOpenCc((id) => (id === stage.id ? null : id));
      await onStagesChanged(updated);
      unpend(stage.id);
    } catch (e) { setErr(e.message || "Could not change what that stage asks for"); }
    finally { setSavingStage(null); }
  };

  const toggleReader = (stage, userId) => {
    const current = new Set((stage.ccPeople || []).map((p) => p.id));
    if (current.has(userId)) current.delete(userId); else current.add(userId);
    if (!current.size) { setErr("A reading stage needs at least one person on it"); return; }
    setAsk(stage, "cc", { ccIds: [...current] });
  };

  // Every stage's boxes at once — that is the point of this screen. The colour
  // is the stage's own board colour, so a box here and a column there are
  // recognisably the same person.
  const markers = signatureStages.flatMap((s) => {
    const i = (stages || []).findIndex((x) => x.id === s.id);
    return (byStage[s.id] || []).map((b, n) => ({
      ...b,
      id: markerId(s.id, n),
      color: stageColour(i < 0 ? 0 : i),
      label: `${s.signer?.name || s.name}${(byStage[s.id] || []).length > 1 ? ` #${n + 1}` : ""}`,
    }));
  });

  const onAddMarker = (page, x, y, w, h) => {
    if (!active) return;
    const first = !(byStage[active] || []).length;
    setByStage((prev) => ({ ...prev, [active]: [...(prev[active] || []), { page, x, y, w, h }] }));
    // Their first box is down: move on to the next signatory who has none, so
    // placing everyone is click, click, click. A second box for the same person
    // (initials on another page) is one tap on their name.
    if (first) {
      const at = signatureStages.findIndex((s) => s.id === active);
      const rest = [...signatureStages.slice(at + 1), ...signatureStages.slice(0, at)];
      const next = rest.find((s) => !(byStage[s.id] || []).length);
      if (next) setActive(next.id);
    }
  };
  const onUpdateMarker = (id, patch) => {
    const at = parseMarkerId(id);
    if (!at) return;
    setByStage((prev) => ({
      ...prev,
      [at.stageId]: (prev[at.stageId] || []).map((b, i) => (i === at.index ? { ...b, ...patch } : b)),
    }));
  };
  const onDeleteMarker = (id) => {
    const at = parseMarkerId(id);
    if (!at) return;
    setByStage((prev) => ({ ...prev, [at.stageId]: (prev[at.stageId] || []).filter((_, i) => i !== at.index) }));
  };

  const placed = signatureStages.filter((s) => (byStage[s.id] || []).length).length;

  // Who saving should SEND it to. Placing the boxes is when the assistant means
  // the paper to go, but on its own it sent nothing — a card already sitting in
  // a signing stage, or waiting in front of one, was never put in anyone's
  // queue (owner, 2026-10-31). So: the stage it is in, if that signs and has not
  // asked yet (or was rejected); otherwise the next stage along that signs.
  const ordered = stages || [];
  const hereIdx = ordered.findIndex((s) => s.id === doc.stageId);
  const here = ordered[hereIdx];
  const sendTarget = !here || doc.waitingForSignature ? null
    : kindOf(here) === "signature"
      ? ((!doc.request || doc.request.status === "rejected") && here.signer ? { send: true, stage: here } : null)
      : (() => { const next = ordered.slice(hereIdx + 1).find((s) => kindOf(s) === "signature" && s.signer); return next ? { moveTo: next, stage: next } : null; })();

  // Once sent, the card moves on by itself after each stage is done, so every
  // signatory from the send target onward needs a box first (owner,
  // 2026-12-24). The server refuses too; this says so before the click.
  const targetIdx = sendTarget ? ordered.findIndex((s) => s.id === sendTarget.stage.id) : -1;
  const stillNeedBox = targetIdx < 0 ? []
    : ordered.slice(targetIdx).filter((s) => kindOf(s) === "signature" && !(byStage[s.id] || []).length);
  const needNames = stillNeedBox.map((s) => s.signer?.name || s.name);

  const save = async (andSend) => {
    if (busy || savingStage) return;
    setBusy(true); setErr(null);
    try {
      const r = await api.eaPlanBoxes(doc.id, byStage);
      onSaved(r.document, andSend && sendTarget ? sendTarget : null);
    } catch (e) { setErr(e.message || "Could not save the layout"); setBusy(false); }
  };

  return (
    // Wide, in two columns: what each stage asks for on the left, the page the
    // boxes go on to the right — both in view at once. (It was a narrow dialog
    // that a long file name pushed off the left of the screen.)
    <ModalShell title="Signature boxes" subtitle={doc.title} size="xl" onClose={onClose}>
      <div className="space-y-4">
      <div className="grid gap-5 items-start lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
      <div className="space-y-3 min-w-0">
        <div className="text-sm opacity-70">
          Say what each stage asks for, then place a box for everyone who signs. They are still
          asked in turn, as the card reaches their stage — this only decides{" "}
          <span className="font-medium">where</span> each signature goes, so you can see the whole
          page at once.
        </div>

        {/* Every stage, not only the ones that sign: the usual reason a name is
            missing from this screen is a column that was never asked to sign. */}
        <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)" }}>
          <div className="px-3 py-2 text-[10px] tracking-widest uppercase opacity-50"
            style={{ borderBottom: "1px solid var(--c-ink-08)" }}>
            What each stage asks for — this document only · saved as you change it
          </div>
          {(stages || []).map((s, i) => {
            const kind = pending[s.id] || kindOf(s);
            // The card must finish at the last stage, so it cannot be skipped.
            const asks = i === stages.length - 1 ? ASKS.filter(([v]) => v !== "skip" || kind === "skip") : ASKS;
            const saving = savingStage === s.id;
            const locked = isLocked(s);
            const readers = s.ccPeople || [];
            return (
              <div key={s.id} className="border-b last:border-0" style={{ borderColor: "var(--c-ink-08)" }}>
                <div className="flex items-center gap-2 px-3 py-2 flex-wrap">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: stageColour(i) }} />
                  <span className="text-sm truncate flex-1 min-w-[6rem]">{s.name}</span>
                  {locked && (
                    <span className="text-[10px] opacity-60 shrink-0">{s.routeState === "current" ? "Card is here" : "Passed"}</span>
                  )}
                  <div role="group" aria-label={`What ${s.name} asks for`} className="grid grid-cols-3 w-full rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)" }}>
                    {asks.map(([value, label, Icon]) => {
                      // Nobody to name means nothing to ask: offering it would
                      // only produce a refusal on save. Approving names nobody,
                      // so it is always available.
                      const blocked = ["signature", "review", "cc"].includes(value) && executives.length === 0;
                      const on = kind === value;
                      return (
                        <button key={value} disabled={saving || blocked || locked} aria-pressed={on}
                          title={locked ? "The card is at or past this stage — move it back to change it"
                            : blocked ? "No active Executive to name" : undefined}
                          onClick={() => {
                            if (on) { if (value === "cc") setOpenCc(openCc === s.id ? null : s.id); return; }
                            // Back to what is saved: just drop the unfinished choice.
                            if (pending[s.id] && value === kindOf(s)) { unpend(s.id); setErr(null); return; }
                            unpend(s.id);
                            setAsk(s, value);
                          }}
                          className="inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] disabled:opacity-40"
                          style={on
                            ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" }
                            : { backgroundColor: "transparent" }}>
                          <Icon size={11} /> {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Who it asks. One signer is a dropdown; readers are ticked,
                    because a paper is routinely shown to several at once. */}
                {ONE_PERSON.includes(kind) && (
                  <div className="px-3 pb-2 pl-8">
                    <select className="w-full text-sm" disabled={saving || locked} value={s.signer?.id || ""}
                      aria-label={`Who at ${s.name}`}
                      onChange={(e) => setAsk(s, kind, { signerId: e.target.value })}>
                      {kind === "approval" ? <option value="">Nobody — stamp on arrival</option>
                        : !s.signer?.id && <option value="">{kind === "review" ? "Choose whose concern" : "Choose whose signature"}</option>}
                      {withCurrent(executives, s.signer ? [s.signer] : []).map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}{x.earlier ? " · chosen earlier" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {pending[s.id] && (
                  <div className="px-3 pb-2 pl-8 text-xs opacity-60">Not saved until you choose who.</div>
                )}
                {kind === "cc" && (
                  <div className="px-3 pb-2 pl-8">
                    <button className="text-xs opacity-70 inline-flex items-center gap-1"
                      onClick={() => setOpenCc(openCc === s.id ? null : s.id)}>
                      <ChevronDown size={12} style={{ transform: openCc === s.id ? "none" : "rotate(-90deg)" }} />
                      {readers.length ? `${readers.length} ${readers.length === 1 ? "person" : "people"} read it` : "Nobody chosen yet"}
                    </button>
                    {openCc === s.id && (
                      <div className="rounded-lg mt-1.5 max-h-40 overflow-auto" style={{ border: "1px solid var(--c-ink-10)" }}>
                        {withCurrent(executives, readers).map((x) => (
                          <label key={x.id} className="flex items-center gap-2.5 px-3 py-1.5 cursor-pointer text-sm border-b last:border-0"
                            style={{ borderColor: "var(--c-ink-08)" }}>
                            <input type="checkbox" disabled={saving || locked} checked={readers.some((p) => p.id === x.id)}
                              onChange={() => toggleReader(s, x.id)} style={{ accentColor: "var(--c-gold)" }} />
                            <span className="truncate">{x.name}{x.earlier && <span className="opacity-50"> · chosen earlier</span>}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {err && <div className="text-xs" style={{ color: "var(--c-rust)" }}>{err}</div>}

      </div>

      <div className="min-w-0">
        {/* Whose box the next click lands on. It sits right above the page:
            down in the left column, under a long list of stages, it was out of
            sight, so every box went to the first signatory (owner, 2026-12-23). */}
        {signatureStages.length > 0 && (
          <div className="sticky -top-6 z-10 pt-1 pb-2" style={{ backgroundColor: "var(--c-cream)" }}>
            <div className="text-[10px] tracking-widest uppercase opacity-60 mb-1.5">
              Next box is for — pick a name, then click the page
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Whose box you are placing">
              {signatureStages.map((s) => {
                const i = (stages || []).findIndex((x) => x.id === s.id);
                const colour = stageColour(i < 0 ? 0 : i);
                const n = (byStage[s.id] || []).length;
                const on = active === s.id;
                return (
                  <button key={s.id} onClick={() => setActive(s.id)} aria-pressed={on}
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs"
                    style={on
                      ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)", boxShadow: `0 0 0 2px ${colour}` }
                      : { backgroundColor: "rgba(15,26,46,.06)" }}>
                    <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colour }} />
                    <span className="max-w-[12rem] truncate">{s.signer?.name || s.name}</span>
                    {n > 0
                      ? <><Check size={12} />{n > 1 && <span className="opacity-70">{n}</span>}</>
                      : <span className="opacity-60">· none yet</span>}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {signatureStages.length === 0 ? (
          <div className="text-sm opacity-70 rounded-lg p-3" style={{ backgroundColor: "rgba(15,26,46,.04)" }}>
            No stage asks for a signature on this document, so there is no box to place.
            Set one to <span className="font-medium">Signs</span> and its signatory appears here.
          </div>
        ) : (
          <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)", minHeight: 320 }}>
            {file ? (
              <Suspense fallback={<div className="p-10 text-sm opacity-50 text-center">Opening the document…</div>}>
                <DocPreview file={file} markers={markers} editable
                  onAddMarker={onAddMarker} onUpdateMarker={onUpdateMarker} onDeleteMarker={onDeleteMarker} />
              </Suspense>
            ) : <div className="p-10 text-sm opacity-50 text-center">{err || "Opening the document…"}</div>}
          </div>
        )}
      </div>
      </div>

        {/* Pinned to the bottom of the dialog: below a tall page, Save would
            otherwise be out of sight until you scrolled past the document. */}
        <div className="sticky -bottom-6 -mx-6 -mb-6 px-6 py-3 flex items-center justify-between gap-3 flex-wrap"
          style={{ backgroundColor: "var(--c-cream)", borderTop: "1px solid var(--c-ink-10)" }}>
          <div className="text-xs">
            <span className="opacity-60">
              {placed} of {signatureStages.length} {signatureStages.length === 1 ? "signatory" : "signatories"} placed
              {" · the card moves on by itself as each stage is done"}
            </span>
            {sendTarget && needNames.length > 0 && (
              <div className="mt-0.5" style={{ color: "var(--c-rust)" }}>
                Place a box for {needNames.join(", ")} to send it
              </div>
            )}
          </div>
          <div className="flex gap-2 flex-wrap">
            <button className="btn-ghost" onClick={onClose}>Close</button>
            {sendTarget ? (
              <>
                <button className="btn-ghost" disabled={busy || !!savingStage} onClick={() => save(false)}>Save only</button>
                <button className="btn-gold" disabled={busy || !!savingStage || needNames.length > 0} onClick={() => save(true)}
                  title={needNames.length ? `Every signatory needs a box first: ${needNames.join(", ")}`
                    : `Puts it in ${sendTarget.stage.signer?.name}'s queue and emails them`}>
                  <Send size={14} /> {busy ? "Sending…" : `Save and send to ${sendTarget.stage.signer?.name}`}
                </button>
              </>
            ) : (
              <button className="btn-gold" disabled={busy || !!savingStage || !signatureStages.length} onClick={() => save(false)}>
                <PenLine size={14} /> {busy ? "Saving…" : "Save the layout"}
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
