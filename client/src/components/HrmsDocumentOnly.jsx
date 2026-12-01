// SignFlow opened from HRMS: the screen BEHIND the document. While the
// document loads, when the signer has no signature yet, or once they are done,
// it says so in one line — the document itself opens full screen on top
// (App.jsx, the deep-link drawer with fullPage). See lib/documentOnly.js.
import { documentOnlyStage } from "../lib/documentOnly.js";
import { cameFromName } from "../lib/hrmsReturn.js";

const WORDS = {
  loading: () => "Opening the document…",
  "no-signature": () => `You have no signature in SignFlow yet. Add one in SignFlow, then open this again from ${cameFromName()}.`,
  closed: () => "Done here — you can close this window.",
};

export function HrmsDocumentOnly({ user, req, closed, onLeave }) {
  const stage = documentOnlyStage({ user, req, closed });
  if (stage === "document") return null;
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-6 text-center">
      <p className="text-sm opacity-70 max-w-sm">{WORDS[stage]()}</p>
      {stage !== "closed" && <button className="btn-ghost text-xs" onClick={onLeave}>Close</button>}
    </div>
  );
}
