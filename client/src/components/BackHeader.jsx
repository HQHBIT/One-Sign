import { ChevronRight } from "lucide-react";

// `actions` sits at the right of the title, beside the count — for a control
// that belongs to the whole list, such as "New folder".
export function BackHeader({ back, title, step, actions }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
      {/* With buttons beside it the title asks for a readable width first; on a
          phone they go underneath instead of squeezing it to a word a line. */}
      <div className="min-w-0" style={{ flex: actions ? "1 1 15rem" : "1 1 0" }}>
        <button onClick={back} className="text-xs tracking-wider uppercase opacity-60 hover:opacity-100 flex items-center gap-1 max-sm:-mt-2 sm:mb-2">
          <ChevronRight size={12} style={{ transform: "rotate(180deg)" }} /> Back
        </button>
        <h1 className="font-display text-2xl sm:text-3xl md:text-4xl leading-tight">{title}</h1>
      </div>
      {(step || actions) && (
        <div className="flex items-center gap-3 pt-1" style={{ maxWidth: actions ? "100%" : "50%" }}>
          {step && <div className="text-[10px] sm:text-xs tracking-wider uppercase opacity-50 text-right min-w-0" style={{ overflowWrap: "anywhere" }}>{step}</div>}
          {actions}
        </div>
      )}
    </div>
  );
}
