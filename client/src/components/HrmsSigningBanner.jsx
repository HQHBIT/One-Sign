// ============================================================
//   HRMS — what the signer sees on top of an HRMS document.
//   ------------------------------------------------------------
//   HRMS already decided where the signature goes: its approval file has the
//   signature lines, and SignFlow placed this person's boxes on them. So the
//   signer is never asked to "click where to sign" — the banner says the places
//   are marked, how many, and that approving or rejecting takes them back to
//   HRMS. The drawer scrolls to the first box by itself (see ApproveDrawer).
// ============================================================
import { Briefcase, ChevronDown } from "lucide-react";

// `system`: the name of the system that sent the document ("HRMS", "FACTS").
export function HrmsSigningBanner({ boxes, returning, onJump, system = "HRMS" }) {
  const n = boxes || 0;
  return (
    <div className="card p-4 mb-4 flex flex-col sm:flex-row sm:items-center gap-3"
      style={{ borderLeft: "4px solid #B8894A", backgroundColor: "rgba(184,137,74,.08)" }}>
      <Briefcase size={18} className="shrink-0" style={{ color: "#B8894A" }} />
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium">Sent from {system} for your signature</div>
        <div className="text-xs opacity-70 mt-0.5">
          {n > 0
            ? `Your signature ${n === 1 ? "place is" : `places (${n}) are`} already marked in gold on the document. `
            : "Your signature places are already marked on the document. "}
          Review it, then choose Preview &amp; approve — you can pick which of your signatures to use.
          {returning ? ` Approving or rejecting takes you back to ${system}.` : ""}
        </div>
      </div>
      {n > 0 && onJump && (
        <button type="button" className="btn-ghost text-xs shrink-0" onClick={onJump}>
          <ChevronDown size={13} /> Show my signature place
        </button>
      )}
    </div>
  );
}
