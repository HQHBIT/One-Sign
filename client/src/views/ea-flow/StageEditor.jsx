import { useState } from "react";
import { PenLine, Eye, Stamp, CheckCircle2, Bell, BellOff, Megaphone } from "lucide-react";
import { ModalShell } from "../../components/ModalShell.jsx";
import { withCurrent } from "./time.js";

// Add or edit one stage: its name, and whether entering it should ask someone
// to sign. `executives` (a historical name) is everyone who may be NAMED by a
// signature stage — the Executive Management (Executive role), not every
// Approver and not only the people this assistant is linked to. Entering the
// stage raises an ordinary direct request to whoever is named.
// What a stage can ask of the person it names. Kept here rather than inline so
// the copy explaining each one lives next to the value it describes.
const KINDS = [
  ["plain", "Nobody — a holding step", "Nobody is asked for anything. Use it for where papers start (they wait with you until you send them) and for where they finish."],
  ["signature", "Signs", "The paper goes to that person to sign, exactly like a normal request. It moves on by itself as soon as they have signed."],
  ["cc", "Reads", "Everyone you tick is shown the paper to read. They do not sign. It moves on by itself once all of them have opened it."],
  ["review", "Gives concern", "That person opens the paper and gives their concern — agreement, without a signature. It is recorded against them by name, nothing is drawn on the paper, and it moves on by itself once they have."],
  ["approval", "Approves", "The paper is marked Approved and the moment is recorded. Name somebody and it waits for them to approve, then moves on by itself; leave it unnamed and arriving here approves it, asking nobody."],
];

export function StageEditor({ stage, executives, onSave, onClose }) {
  const [name, setName] = useState(stage?.name || "");
  // An older board row has no kind; requiresSignature is what it had.
  const [kind, setKind] = useState(stage?.kind || (stage?.requiresSignature ? "signature" : "plain"));
  // One signer, because the request a signature stage raises has one signer.
  const [signerId, setSignerId] = useState(stage?.signer?.id || executives[0]?.id || "");
  // Many CC'd people, because a paper is routinely shown to several at once.
  // ccPeople is new; fall back to the single person an older stage recorded.
  const [ccIds, setCcIds] = useState(() => new Set(
    stage?.ccPeople?.length ? stage.ccPeople.map((p) => p.id)
      : (stage?.kind === "cc" && stage?.signer?.id ? [stage.signer.id] : [])
  ));
  // Is the person this stage names emailed when a card arrives? On unless the
  // stage says otherwise — silence would be the wrong default for a board that
  // has always notified.
  const [notifyHolder, setNotifyHolder] = useState(stage?.notifyHolder !== false);
  // Tell Executive Management when a document reaches this stage (owner,
  // 2026-11-24) — usually set on the last stage, so they learn it is complete.
  const [notifyManagement, setNotifyManagement] = useState(!!stage?.notifyManagement);
  const [mgmtIds, setMgmtIds] = useState(() => new Set((stage?.managementPeople || []).map((p) => p.id)));
  const [busy, setBusy] = useState(false);
  // An approval may name nobody — that is the original behaviour, where
  // arriving is the decision — so it is the one kind with no required person.
  const ok = name.trim().length > 0
    && (kind !== "signature" || !!signerId)
    && (kind !== "review" || !!signerId)
    && (kind !== "cc" || ccIds.size > 0)
    && (!notifyManagement || mgmtIds.size > 0);

  const toggleCc = (id) => setCcIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const toggleMgmt = (id) => setMgmtIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const save = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await onSave({
        name: name.trim(),
        kind,
        // Still sent so a server mid-deploy, which knows only this flag, cannot
        // read a CC stage as one that demands a signature.
        requiresSignature: kind === "signature",
        signerId: ["signature", "review", "approval"].includes(kind) ? (signerId || null) : null,
        ccUserIds: kind === "cc" ? [...ccIds] : [],
        notifyHolder,
        notifyManagement,
        managementUserIds: notifyManagement ? [...mgmtIds] : [],
      });
    } finally { setBusy(false); }
  };

  return (
    <ModalShell title={stage ? "Change this step" : "Add a step"} onClose={onClose}>
      <div className="space-y-4">
        <label className="block">
          <div className="text-[10px] tracking-widest uppercase opacity-50 mb-1">Step name</div>
          <input autoFocus value={name} maxLength={60} placeholder="e.g. With the CEO" className="w-full"
            onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </label>

        <div>
          <div className="text-[10px] tracking-widest uppercase opacity-50 mb-1.5">What happens at this step</div>
          <div className="space-y-1.5">
            {KINDS.map(([value, label, blurb]) => {
              // Only the kinds that NAME somebody need somebody to name, so
              // those are disabled rather than silently failing on save. A
              // step and an approval ask nothing of anyone.
              const blocked = (value === "signature" || value === "cc") && executives.length === 0;
              return (
                <label key={value} className="flex items-start gap-3 cursor-pointer rounded-lg p-2"
                  style={kind === value ? { backgroundColor: "rgba(184,137,74,.10)" } : undefined}>
                  <input type="radio" name="stage-kind" className="mt-1" checked={kind === value} disabled={blocked}
                    onChange={() => setKind(value)} style={{ accentColor: "var(--c-gold)" }} />
                  <span>
                    <span className="text-sm font-medium inline-flex items-center gap-1.5">
                      {value === "signature" && <PenLine size={13} />}
                      {value === "cc" && <Eye size={13} />}
                      {value === "approval" && <Stamp size={13} />}
                      {label}
                    </span>
                    <span className="block text-xs opacity-60 mt-0.5">
                      {blurb}
                      {blocked && " — nobody can be named yet: this needs an active Executive account."}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {/* One signer: a signature stage raises a request, and a request has
            one signer. A dropdown says "exactly one" without needing to. */}
        {["signature", "review", "approval"].includes(kind) && (
          <label className="block">
            <div className="text-[10px] tracking-widest uppercase opacity-50 mb-1">
              {kind === "signature" ? "Whose signature" : kind === "review" ? "Whose concern" : "Who approves"}
            </div>
            <select value={signerId} onChange={(e) => setSignerId(e.target.value)} className="w-full">
              {/* Only an approval may be held by nobody, and saying so in the
                  list is clearer than a checkbox beside it. */}
              {kind === "approval" && <option value="">Nobody — approve on arrival</option>}
              {/* Executive Management, plus this stage's signer if they were
                  chosen before the list was narrowed (so it never shows someone else). */}
              {withCurrent(executives, stage?.kind !== "cc" && stage?.signer ? [stage.signer] : []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}{x.earlier ? " · chosen earlier" : ""}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Many readers: tick boxes rather than a dropdown, because a paper is
            routinely shown to several people at once and the list has to be
            readable at a glance when someone comes back to edit it. */}
        {/* Who is told. Separate from who is named, because an assistant
            walking a document round in person does not want it emailing
            everyone as well. */}
        {(["signature", "review", "cc"].includes(kind) || (kind === "approval" && signerId)) && (
          <label className="flex items-start gap-3 cursor-pointer rounded-lg p-2"
            style={{ backgroundColor: "rgba(184,137,74,.06)" }}>
            <input type="checkbox" className="mt-1" checked={notifyHolder}
              onChange={(e) => setNotifyHolder(e.target.checked)}
              style={{ accentColor: "var(--c-gold)" }} />
            <span>
              <span className="text-sm font-medium inline-flex items-center gap-1.5">
                {notifyHolder ? <Bell size={13} /> : <BellOff size={13} />}
                Email them when a document arrives
              </span>
              <span className="block text-xs opacity-60 mt-0.5">
                {notifyHolder
                  ? "They are emailed as soon as a paper reaches this step."
                  : "Nobody is emailed. The paper still appears in their Document flow list, and the ask is still recorded — they simply are not told."}
              </span>
            </span>
          </label>
        )}

        {kind === "cc" && (
          <div>
            <div className="text-[10px] tracking-widest uppercase opacity-50 mb-1">
              Who should see it {ccIds.size > 0 && <span className="opacity-70">· {ccIds.size} chosen</span>}
            </div>
            <div className="rounded-lg max-h-56 overflow-auto" style={{ border: "1px solid var(--c-ink-10)" }}>
              {withCurrent(executives, stage?.ccPeople || []).map((x) => (
                <label key={x.id} className="flex items-center gap-2.5 px-3 py-2 cursor-pointer text-sm border-b last:border-0"
                  style={{ borderColor: "var(--c-ink-08)" }}>
                  <input type="checkbox" checked={ccIds.has(x.id)} onChange={() => toggleCc(x.id)}
                    style={{ accentColor: "var(--c-gold)" }} />
                  <span className="truncate">
                    {x.name}
                    {x.earlier && <span className="opacity-50"> · chosen earlier</span>}
                  </span>
                </label>
              ))}
            </div>
            {ccIds.size === 0 && <div className="text-xs mt-1" style={{ color: "var(--c-rust)" }}>Choose at least one person.</div>}
          </div>
        )}

        {/* Any kind of stage may announce arrivals to Executive Management.
            Separate from the people the stage names: this says "it got here"
            (on the last stage, "it is complete"), it asks nothing of them. */}
        <div className="rounded-lg p-2" style={{ backgroundColor: "rgba(184,137,74,.06)" }}>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1" checked={notifyManagement}
              disabled={executives.length === 0 && !(stage?.managementPeople || []).length}
              onChange={(e) => setNotifyManagement(e.target.checked)}
              style={{ accentColor: "var(--c-gold)" }} />
            <span>
              <span className="text-sm font-medium inline-flex items-center gap-1.5">
                <Megaphone size={13} /> Notify Executive Management when a paper reaches this step
              </span>
              <span className="block text-xs opacity-60 mt-0.5">
                {notifyManagement
                  ? "Everyone ticked below is emailed the document and finds it under “For your information”. Nothing is asked of them. Use it on your last step to tell them a paper is complete."
                  : "Nobody in Executive Management is told when a document arrives here."}
              </span>
            </span>
          </label>
          {notifyManagement && (
            <div className="mt-2">
              <div className="text-[10px] tracking-widest uppercase opacity-50 mb-1">
                Who should be told {mgmtIds.size > 0 && <span className="opacity-70">· {mgmtIds.size} chosen</span>}
                <button type="button" className="ml-2 underline normal-case tracking-normal opacity-80"
                  onClick={() => setMgmtIds(new Set(executives.map((x) => x.id)))}>Tick all</button>
              </div>
              <div className="rounded-lg max-h-56 overflow-auto" style={{ border: "1px solid var(--c-ink-10)", backgroundColor: "var(--c-paper, transparent)" }}>
                {withCurrent(executives, stage?.managementPeople || []).map((x) => (
                  <label key={x.id} className="flex items-center gap-2.5 px-3 py-2 cursor-pointer text-sm border-b last:border-0"
                    style={{ borderColor: "var(--c-ink-08)" }}>
                    <input type="checkbox" checked={mgmtIds.has(x.id)} onChange={() => toggleMgmt(x.id)}
                      style={{ accentColor: "var(--c-gold)" }} />
                    <span className="truncate">
                      {x.name}
                      {x.earlier && <span className="opacity-50"> · chosen earlier</span>}
                    </span>
                  </label>
                ))}
              </div>
              {mgmtIds.size === 0 && <div className="text-xs mt-1" style={{ color: "var(--c-rust)" }}>Tick at least one person, or switch this off.</div>}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!ok || busy} onClick={save}>{stage ? "Save" : "Add the step"}</button>
        </div>
      </div>
    </ModalShell>
  );
}
