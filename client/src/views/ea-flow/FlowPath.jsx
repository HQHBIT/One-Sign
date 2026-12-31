import { useEffect, useRef } from "react";
import { PenLine, MessageCircle, Stamp, Eye, SkipForward, Flag, User, Check, ArrowRight, Pencil, ChevronLeft, ChevronRight, Trash2, Plus } from "lucide-react";

// The flow, drawn as a path: one station per step, in order, each saying who
// it is and what happens there (owner, 2026-12-27). The same drawing shows the
// flow itself, one paper's journey along it, and a paper that is being added —
// the stations it is handed say which (status.js builds them).
const ICON = { sign: PenLine, concern: MessageCircle, approve: Stamp, inform: Eye, skip: SkipForward };
const PILL = {
  sign: { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" },
  concern: { backgroundColor: "var(--c-gold-15)", color: "var(--c-gold-deep)" },
  approve: { backgroundColor: "rgba(45,95,47,.12)", color: "var(--c-forest)" },
  inform: { backgroundColor: "var(--c-ink-08)", color: "var(--c-ink)" },
  skip: { border: "1px dashed var(--c-ink-18)", opacity: 0.7 },
  hold: { paddingLeft: 0, opacity: 0.65 },
};
const LOOK = {
  plain: { backgroundColor: "#fff", borderColor: "var(--c-ink-10)" },
  next: { backgroundColor: "#fff", borderColor: "var(--c-ink-10)" },
  done: { backgroundColor: "rgba(45,95,47,.10)", borderColor: "rgba(45,95,47,.35)" },
  now: { backgroundColor: "#fff", borderColor: "var(--c-gold)", boxShadow: "0 0 0 4px var(--c-gold-15)" },
  skipped: { backgroundColor: "transparent", borderColor: "var(--c-ink-18)", borderStyle: "dashed", opacity: 0.6 },
};
const BADGE = {
  done: { backgroundColor: "var(--c-forest)", color: "#fff" },
  now: { backgroundColor: "var(--c-gold)", color: "#fff" },
};

export function FlowPath({ stations, pickedId, activeId, onPick, editing, onEdit, onShift, onDelete, onAddStep }) {
  const nowRef = useRef(null);
  const nowId = stations.find((s) => s.state === "now")?.id || "";
  // Bring the paper's own station into view on a board with many steps.
  useEffect(() => { nowRef.current?.scrollIntoView?.({ block: "nearest", inline: "center", behavior: "smooth" }); }, [nowId]);

  return (
    <div className="sf-path flex items-stretch overflow-x-auto pt-1.5 pb-2 px-1" role="list" aria-label="The steps of this flow, in order">
      {stations.map((s, i) => {
        const Icon = s.action === "hold" ? (s.index === stations.length - 1 ? Flag : User) : ICON[s.action] || User;
        const last = i === stations.length - 1;
        const picked = pickedId === s.id || activeId === s.id;
        const say = `Step ${s.index + 1}, ${s.name}: ${s.label}${s.who && s.who !== s.name ? `, ${s.who}` : ""}. ${s.foot}`;
        const body = (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="w-[22px] h-[22px] rounded-full flex items-center justify-center font-semibold tabular-nums shrink-0"
                style={BADGE[s.state] || { backgroundColor: "var(--c-ink-08)" }}>
                {s.state === "done" ? <Check size={12} /> : s.index + 1}
              </span>
              <span className="truncate" style={s.state === "now" ? { color: "var(--c-gold-deep)", fontWeight: 600 } : { opacity: 0.6 }}>{s.tag}</span>
            </div>
            <div className="sf-path-name font-display text-base leading-tight" style={{ overflowWrap: "anywhere" }}>{s.name}</div>
            {s.who && s.who !== s.name && <div className="sf-path-who text-[11px] opacity-70 -mt-1 leading-tight" style={{ overflowWrap: "anywhere" }}>{s.who}</div>}
            <span className="inline-flex items-center gap-1 self-start text-xs font-semibold px-2 py-0.5 rounded-full mt-auto" style={PILL[s.action] || PILL.hold}>
              <Icon size={12} /> {s.label}
            </span>
            <div className="sf-path-foot text-[11.5px] min-h-[17px] leading-tight"
              style={s.state === "now" ? { color: "var(--c-gold-deep)", fontWeight: 600 } : /Needs a signature box/.test(s.foot) ? { color: "var(--c-rust)" } : { opacity: 0.6 }}>
              {s.foot}
            </div>
          </>
        );
        const box = "sf-path-card text-left rounded-xl p-3 flex flex-col gap-1.5 w-full h-full transition-all";
        const style = { border: "1.5px solid", ...LOOK[s.state], ...(picked ? { borderColor: "var(--c-ink)", boxShadow: "0 0 0 3px var(--c-ink-10)" } : null) };
        return (
          <div key={s.id} className="flex items-stretch" role="listitem" style={{ flex: "1 1 128px", minWidth: 128 }}>
            <div className="flex-1 min-w-0 flex flex-col" ref={s.state === "now" ? nowRef : null}>
              {onPick && !editing
                ? <button type="button" className={`${box} tile-hover`} style={style} aria-label={say} aria-pressed={!!picked} onClick={() => onPick(s)}>{body}</button>
                : <div className={box} style={style} aria-label={say}>{body}</div>}
              {editing && (
                <div className="flex items-center justify-center gap-0.5 mt-1">
                  <button type="button" className="btn-ghost px-1.5 py-1" disabled={i === 0} aria-label={`Move ${s.name} earlier`} title="Move earlier" onClick={() => onShift(s, -1)}><ChevronLeft size={13} /></button>
                  <button type="button" className="btn-ghost px-1.5 py-1" aria-label={`Edit ${s.name}`} title="Edit this step" onClick={() => onEdit(s)}><Pencil size={13} /></button>
                  <button type="button" className="btn-ghost px-1.5 py-1" aria-label={`Delete ${s.name}`} title="Delete this step" onClick={() => onDelete(s)}><Trash2 size={13} /></button>
                  <button type="button" className="btn-ghost px-1.5 py-1" disabled={last} aria-label={`Move ${s.name} later`} title="Move later" onClick={() => onShift(s, 1)}><ChevronRight size={13} /></button>
                </div>
              )}
            </div>
            {!last && (
              <div className="sf-path-arrow flex items-center justify-center shrink-0" style={{ width: 22, color: s.state === "done" ? "var(--c-forest)" : "var(--c-ink-18)" }} aria-hidden="true">
                <ArrowRight size={16} />
              </div>
            )}
          </div>
        );
      })}
      {editing && (
        <div className="flex items-stretch pl-2" style={{ flex: "0 0 128px" }}>
          <button type="button" className="rounded-xl p-3 w-full text-xs flex flex-col items-center justify-center gap-1 tile-hover"
            style={{ border: "1.5px dashed var(--c-ink-18)" }} onClick={onAddStep}>
            <Plus size={16} /> Add a step
          </button>
        </div>
      )}
    </div>
  );
}

/** The path in its card: what it is showing, the drawing, and the same route
 *  written out in words underneath. */
export function PathCard({ label, hint, words, children, ...path }) {
  return (
    <section className="card p-4 sm:p-5" aria-label="The flow">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
        <div className="text-[10px] tracking-widest uppercase opacity-60" style={{ overflowWrap: "anywhere" }}>{label}</div>
        <div className="text-xs opacity-60">{hint || "A paper moves to its next step by itself as soon as its step is done."}</div>
      </div>
      <FlowPath {...path} />
      {words?.length > 0 && (
        <div className="text-[13px] mt-1.5 leading-relaxed" style={{ overflowWrap: "anywhere" }}>
          <span className="opacity-60">In words: </span>
          {words.map((w, i) => <span key={i}>{i > 0 && <span className="opacity-40"> → </span>}<span className="font-medium">{w}</span></span>)}
          <span className="opacity-40"> → </span><span className="font-medium">complete</span>
        </div>
      )}
      {children}
    </section>
  );
}
