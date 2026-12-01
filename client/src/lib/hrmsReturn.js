// ============================================================
//   Back to HRMS after signing.
//   ------------------------------------------------------------
//   HRMS opens SignFlow at ?request=<id>&from=hrms. The id is remembered here
//   (it must survive a sign-in round trip, like the deep link itself), and once
//   the signer approves or rejects THAT request the browser goes back to the
//   page HRMS named. The return address comes from SignFlow's own server, which
//   only ever holds addresses on HRMS's allowed list — never from the URL.
//   Without from=<system> nothing here does anything.
//
//   HRMS was the first connected system and the names here still say so, but
//   every one works the same way: FACTS opens ?request=<id>&from=facts, and
//   the person goes back to FACTS. The system's short name is all the URL
//   carries; its real name and the return address come from the server.
//
//   Shown inside HRMS's own page (its signing panel), the browser does not
//   navigate: HRMS is told instead, by a message addressed to HRMS's own address
//   only, and closes the panel itself.
// ============================================================
import { api } from "../api.js";
import { leavingPage } from "./useBackHandler.js";
import { hrmsPanelMessage } from "./documentOnly.js";

const KEY = "sf_hrms_return";
const FROM_KEY = "sf_hrms_return_from";
// A connected system's short name, as Admin → Integrations makes them.
const SYSTEM = /^[a-z][a-z0-9-]{1,38}$/;

/** The system named in ?from=, or null when it does not look like one. */
export function cameFrom(params) {
  const from = params.get("from");
  return from && SYSTEM.test(from) ? from : null;
}

/** What to call the system this browser was sent from, before the server has said its name. */
export function cameFromName() {
  let slug = null;
  try { slug = localStorage.getItem(FROM_KEY); } catch { /* storage blocked */ }
  return slug && SYSTEM.test(slug) ? slug.toUpperCase() : "the system that sent it";
}

// The note a system's own page listens for when it shows SignFlow in a panel.
// HRMS's page was built against its own two names; every other system gets the
// plain ones (server: integrationGuide.panelNotes — keep the two in step).
const noteType = (slug, what) => (!slug || slug === "hrms" ? `hrms-sign-${what}` : `signflow-sign-${what}`);
// Set once this page has handed the signer back to HRMS, so a close that
// follows the approve does not send a second note.
let handedBack = false;

// Called once at boot with the page's query string.
export function rememberHrmsReturn(params) {
  try {
    const id = params.get("request");
    const from = cameFrom(params);
    if (id && from) { localStorage.setItem(KEY, id); localStorage.setItem(FROM_KEY, from); }
  } catch { /* storage blocked: the signer simply stays in SignFlow */ }
}

// Is this request being signed on HRMS's behalf right now — opened from an
// HRMS link (then the signer goes back afterwards) or from the HRMS tab (they
// stay)? Only decides what the screen SAYS; the server decides everything else.
const OPENED_KEY = "sf_hrms_opened";
export function isHrmsReturnDue(requestId) {
  try { return !!requestId && localStorage.getItem(KEY) === requestId; } catch { return false; }
}
export function markOpenedFromHrmsTab(requestId) {
  try { sessionStorage.setItem(OPENED_KEY, requestId); } catch { /* banner just won't show */ }
}
export function isHrmsContext(requestId) {
  if (isHrmsReturnDue(requestId)) return true;
  try { return !!requestId && sessionStorage.getItem(OPENED_KEY) === requestId; } catch { return false; }
}

// After an approve / reject of `requestId`. Resolves true when leaving.
export async function returnToHrmsIfDue(requestId) {
  let due = null;
  try { due = localStorage.getItem(KEY); } catch { return false; }
  if (!due || due !== requestId) return false;
  try { localStorage.removeItem(KEY); } catch { /* already gone */ }
  try {
    const { returnUrl, system } = await api.hrmsReturn(requestId);
    if (!returnUrl) return false;
    if (window.parent !== window) {
      window.parent.postMessage(hrmsPanelMessage(noteType(system?.slug, "done"), requestId), new URL(returnUrl).origin);
      handedBack = true;
      return true;
    }
    // Before navigating: the drawer that is about to close would otherwise
    // step history back and cancel this.
    leavingPage();
    handedBack = true;
    window.location.assign(returnUrl);
    return true;
  } catch {
    return false; // not an HRMS document of this person's — stay here
  }
}

// The signer closed the document without finishing it (SignFlow opened from
// HRMS, document only): inside HRMS's panel, HRMS is told and closes it; full
// page (a phone), the browser goes back to HRMS's page.
export async function leaveHrmsDocument(requestId) {
  if (handedBack || !requestId) return;
  handedBack = true;
  try {
    const { returnUrl, system } = await api.hrmsReturn(requestId);
    if (!returnUrl) return;
    if (window.parent !== window) {
      window.parent.postMessage(hrmsPanelMessage(noteType(system?.slug, "closed"), requestId), new URL(returnUrl).origin);
      return;
    }
    leavingPage();
    window.location.assign(returnUrl);
  } catch {
    handedBack = false; // not an HRMS document of this person's: the screen says "close this window"
  }
}
