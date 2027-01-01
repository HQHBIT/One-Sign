// ============================================================
//   MOVE TO…
//   ------------------------------------------------------------
//   Filing without dragging. On a phone there is no drag-and-drop worth the
//   name, and on a desktop some people would rather click; this is the same
//   move, as a small menu on every row: the person's folders, a way to make a
//   new one on the spot, and — when the document is already filed — a way out.
// ============================================================
import { useRef, useState } from "react";
import { Folder, FolderInput, FolderPlus, Check } from "lucide-react";
import { Popover } from "./Popover.jsx";

// `label`, `disabled` and `primary` let the same menu sit on the selection bar
// ("Move 3 to…", greyed until something is ticked) as well as on a row.
export function MoveToMenu({ folders, currentFolderId, onMove, onCreateAndMove, label = "Move to…", disabled = false, primary = false }) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const ref = useRef(null);
  const shut = () => { setOpen(false); setNaming(false); };

  const choose = (folderId) => { shut(); onMove(folderId); };
  const create = () => {
    const v = name.replace(/\s+/g, " ").trim();
    if (!v) return;
    shut(); setName("");
    onCreateAndMove(v);
  };

  return (
    <div ref={ref}>
      <button aria-haspopup="true" aria-expanded={open} className={`${primary ? "btn-gold" : "btn-ghost"} text-xs`} disabled={disabled} onClick={() => setOpen((o) => !o)} title="Move to a folder">
        <FolderInput size={12} /> {label}
      </button>
      {open && (
        <Popover anchor={ref} align="right" width={240} onClose={shut}>
          {folders.length === 0 && !naming && (
            <div className="px-3 py-2 text-xs opacity-60">No folders yet.</div>
          )}
          {folders.map((f) => (
            <button key={f.id} className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5"
              onClick={() => choose(f.id)}>
              <Folder size={13} className="opacity-60 shrink-0" />
              <span className="flex-1 min-w-0" style={{ overflowWrap: "anywhere" }}>{f.name}</span>
              {currentFolderId === f.id && <Check size={12} className="shrink-0" style={{ color: "var(--c-gold)" }} />}
            </button>
          ))}
          <div className="border-t" style={{ borderColor: "var(--c-ink-10)" }} />
          {naming ? (
            <div className="px-3 py-2 flex items-center gap-1">
              <input autoFocus value={name} maxLength={60} placeholder="New folder name" className="sf-inline flex-1 min-w-0"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") create(); }} />
              <button className="btn-ghost text-xs px-1" onClick={create}><Check size={12} /></button>
            </div>
          ) : (
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5" onClick={() => setNaming(true)}>
              <FolderPlus size={13} className="opacity-70" /> New folder…
            </button>
          )}
          {currentFolderId && (
            <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 border-t" style={{ borderColor: "var(--c-ink-10)" }}
              onClick={() => choose(null)}>
              Remove from folder
            </button>
          )}
        </Popover>
      )}
    </div>
  );
}
