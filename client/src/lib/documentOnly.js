// ============================================================
//   DOCUMENT ONLY — SignFlow opened from HRMS.
//   ------------------------------------------------------------
//   A signer who arrives with HRMS's one-time pass is signed in for one
//   document (api.isSessionOnly()). They see that document and nothing else:
//   no top bar, no menus, no dashboard, no SignFlow pop-ups. Pure, so it is
//   tested on its own (documentOnly.test.mjs).
// ============================================================

/**
 * What the screen shows:
 *   "closed"       — the signer is done here (HRMS closes its panel)
 *   "no-signature" — nothing to sign with; they add one in SignFlow first
 *   "document"     — the document, full screen
 *   "loading"      — the document is on its way
 */
export function documentOnlyStage({ user, req, closed }) {
  if (closed) return "closed";
  if (user && !user.hasSignature) return "no-signature";
  return req ? "document" : "loading";
}

/**
 * How the document sits on the screen when it is all there is: a phone and a
 * tablet use the whole width; a desktop gets a centred page no wider than a
 * comfortable reading width, on a quiet background (Taha, 2026-12-01).
 * The usual drawer (signed in to SignFlow yourself) is unchanged.
 */
export function documentFrame(fullPage) {
  return fullPage
    ? { outer: "justify-center", backdrop: "rgba(15,26,46,.08)", width: "max-w-5xl shadow-xl", closeOnBackdrop: false }
    : { outer: "justify-end", backdrop: "rgba(15,26,46,.5)", width: "max-w-4xl", closeOnBackdrop: true };
}

/** The note HRMS's signing panel listens for, addressed to HRMS's own address only. */
export function hrmsPanelMessage(type, requestId) {
  return { source: "signflow", type, requestId };
}
