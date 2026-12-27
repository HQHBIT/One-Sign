import { PenLine, MessageCircle, Stamp, Eye, SkipForward, Minus, Lock, MapPin } from "lucide-react";
import { withCurrent } from "./time.js";
import { takesPerson } from "./route.js";
import { fromDraft, rowChanged, stepSentence, switchAction } from "./status.js";

// What happens at each step, for ONE paper. A list in the order the paper
// travels: for every step, what is done there and by whom, with one sentence
// saying exactly what that means. Used when a paper is added (every step is
// open) and later from the paper itself (only the steps still ahead of it).
//
// Controlled: it holds nothing. The path above is drawn from the same rows, so
// it changes as these do.
const ASKS = [
  ["sign", "Signs", PenLine],
  ["concern", "Concern", MessageCircle],
  ["approve", "Approves", Stamp],
  ["inform", "Reads", Eye],
  ["skip", "Skip", SkipForward],
];
const HOLD = ["hold", "No one", Minus];

// `usual`: what the flow itself does at each step, when that differs from
// `original` (a paper already on its way compares against its OWN saved path).
export function PathEditor({ rows, original, usual, executives, onPatch, from = 0, lockPassed = false }) {
  const known = [...executives, ...[...(original || []), ...(usual || [])].flatMap((r) => [r.person, ...(r.people || [])]).filter(Boolean)];
  const was = Object.fromEntries((original || []).map((r) => [r.stageId, r]));
  const flow = Object.fromEntries((usual || original || []).map((r) => [r.stageId, r]));
  const noOne = executives.length === 0;

  return (
    <div className="rounded-xl overflow-hidden" style={{ border: "1px solid var(--c-ink-10)", backgroundColor: "#fff" }}>
      {rows.map((r, i) => {
        const o = was[r.stageId];
        const locked = (lockPassed && r.state !== "ahead") || i < from;
        const view = fromDraft(r, known);
        // A holding step is offered where the flow itself has one, or where
        // this paper already does; and a paper must finish at the last step.
        const offered = [...((o?.defaultAction || o?.action) === "hold" || o?.action === "hold" || r.action === "hold" ? [HOLD] : []), ...ASKS]
          .filter(([v]) => !(v === "skip" && i === rows.length - 1 && r.action !== "skip"));
        return (
          <div key={r.stageId} className="px-3 sm:px-4 py-3 border-b last:border-0" style={{ borderColor: "var(--c-ink-08)", opacity: locked ? 0.6 : 1 }}>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold tabular-nums shrink-0" style={{ backgroundColor: "var(--c-ink-08)" }}>{i + 1}</span>
              <span className={`font-medium text-sm flex-1 min-w-[7rem] ${r.action === "skip" ? "line-through opacity-60" : ""}`} style={{ overflowWrap: "anywhere" }}>{r.stageName}</span>
              {locked ? (
                <span className="text-xs opacity-80 inline-flex items-center gap-1">
                  {i < from ? "Before it starts"
                    : r.state === "current" ? <><MapPin size={12} style={{ color: "var(--c-gold)" }} /> The paper is here</>
                      : <><Lock size={12} /> Passed</>}
                </span>
              ) : (
                <div role="group" aria-label={`What happens at ${r.stageName}`} className="inline-flex flex-wrap rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-18)" }}>
                  {offered.map(([value, label, Icon]) => {
                    const on = r.action === value;
                    const blocked = noOne && ["sign", "concern", "inform"].includes(value);
                    return (
                      <button key={value} type="button" aria-pressed={on} disabled={blocked}
                        title={blocked ? "There is no active Executive to name" : undefined}
                        onClick={() => onPatch(r.stageId, switchAction(r, value, flow[r.stageId]))}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs disabled:opacity-40"
                        style={on ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" } : { backgroundColor: "transparent" }}>
                        <Icon size={12} /> {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {!locked && takesPerson(r.action) && (
              <div className="mt-2 sm:pl-[2.125rem]">
                <select className="w-full sm:w-80 text-sm" value={r.personId} aria-label={`Who at ${r.stageName}`}
                  onChange={(e) => onPatch(r.stageId, { personId: e.target.value })}>
                  <option value="">{r.action === "approve" ? "Nobody — mark it approved on arrival" : r.action === "sign" ? "Choose who signs…" : "Choose whose concern…"}</option>
                  {withCurrent(executives, o?.person ? [o.person] : []).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}{x.earlier ? " · chosen earlier" : ""}</option>
                  ))}
                </select>
              </div>
            )}
            {!locked && r.action === "inform" && (
              <div className="mt-2 sm:pl-[2.125rem]">
                <div className="rounded-lg max-h-36 overflow-auto sm:w-80" style={{ border: "1px solid var(--c-ink-10)" }} role="group" aria-label={`Who reads it at ${r.stageName}`}>
                  {withCurrent(executives, o?.people || []).map((x) => (
                    <label key={x.id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm cursor-pointer border-b last:border-0" style={{ borderColor: "var(--c-ink-08)" }}>
                      <input type="checkbox" checked={r.peopleIds.includes(x.id)} style={{ accentColor: "var(--c-gold)" }}
                        onChange={() => onPatch(r.stageId, { peopleIds: r.peopleIds.includes(x.id) ? r.peopleIds.filter((id) => id !== x.id) : [...r.peopleIds, x.id] })} />
                      <span className="truncate">{x.name}{x.earlier && <span className="opacity-50"> · chosen earlier</span>}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="text-xs leading-relaxed opacity-75 mt-1.5 sm:pl-[2.125rem]">
              {i < from ? "The paper had already passed this step when it reached you."
                : locked && r.state === "passed" ? "The paper has already been here."
                  : stepSentence(view, i, rows.length)}
              {!locked && rowChanged(r, o) && <span className="ml-1.5 pill pill-pending">changed for this paper</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
