import { lazy, Suspense } from "react";
import { Check } from "lucide-react";
import { stageColour } from "./time.js";

const DocPreview = lazy(() => import("../../viewer.jsx").then((m) => ({ default: m.DocPreview })));

// Where each person signs, all on one view of the page. Pick a name, click the
// page; after someone's first box the next person without one is picked for
// you, so placing everyone is click, click, click (owner, 2026-12-23).
//
// Controlled. `signers` is [{ stageId, name, index }] — index is the step's
// place on the path, which gives the box its colour.
//
// Marker ids carry their step, because the viewer hands back only an id when a
// box is dragged or deleted and we have to know whose it was.
const markerId = (stageId, i) => `${stageId}::${i}`;
const parseMarkerId = (id) => {
  const at = String(id).lastIndexOf("::");
  return at < 0 ? null : { stageId: String(id).slice(0, at), index: Number(String(id).slice(at + 2)) };
};

export function BoxPlacer({ file, failed, signers, boxes, onBoxes, active, onActive }) {
  const markers = signers.flatMap((s) => (boxes[s.stageId] || []).map((b, n) => ({
    ...b, id: markerId(s.stageId, n), color: stageColour(s.index),
    label: `${s.name}${(boxes[s.stageId] || []).length > 1 ? ` #${n + 1}` : ""}`,
  })));

  const onAddMarker = (page, x, y, w, h) => {
    if (!active) return;
    const first = !(boxes[active] || []).length;
    onBoxes({ ...boxes, [active]: [...(boxes[active] || []), { page, x, y, w, h }] });
    if (first) {
      const at = signers.findIndex((s) => s.stageId === active);
      const rest = [...signers.slice(at + 1), ...signers.slice(0, at)];
      const next = rest.find((s) => !(boxes[s.stageId] || []).length);
      if (next) onActive(next.stageId);
    }
  };
  const onUpdateMarker = (id, patch) => {
    const at = parseMarkerId(id);
    if (at) onBoxes({ ...boxes, [at.stageId]: (boxes[at.stageId] || []).map((b, i) => (i === at.index ? { ...b, ...patch } : b)) });
  };
  const onDeleteMarker = (id) => {
    const at = parseMarkerId(id);
    if (at) onBoxes({ ...boxes, [at.stageId]: (boxes[at.stageId] || []).filter((_, i) => i !== at.index) });
  };

  return (
    <div className="min-w-0">
      <div className="sticky top-0 z-10 pt-1 pb-2" style={{ backgroundColor: "var(--c-paper)" }}>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Whose box you are placing">
          {signers.map((s) => {
            const colour = stageColour(s.index);
            const n = (boxes[s.stageId] || []).length;
            const on = active === s.stageId;
            return (
              <button key={s.stageId} type="button" onClick={() => onActive(s.stageId)} aria-pressed={on}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs"
                style={on ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)", boxShadow: `0 0 0 2px ${colour}` } : { backgroundColor: "rgba(15,26,46,.06)" }}>
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: colour }} />
                <span className="max-w-[12rem] truncate">{s.name}</span>
                {n > 0 ? <><Check size={12} />{n > 1 && <span className="opacity-70">{n}</span>}</> : <span className="opacity-60">· no box yet</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)", minHeight: 320, backgroundColor: "#fff" }}>
        {file ? (
          <Suspense fallback={<div className="p-10 text-sm opacity-50 text-center">Opening the document…</div>}>
            <DocPreview file={file} markers={markers} editable
              onAddMarker={onAddMarker} onUpdateMarker={onUpdateMarker} onDeleteMarker={onDeleteMarker} />
          </Suspense>
        ) : <div className="p-10 text-sm text-center" style={failed ? { color: "var(--c-rust)" } : { opacity: 0.5 }}>{failed || "Opening the document…"}</div>}
      </div>
    </div>
  );
}
