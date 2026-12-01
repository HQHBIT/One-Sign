// Small shared helpers for the Admin → Integrations screens.

export const ist = (ts) => (ts ? new Date(ts).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
}) : "—");

export const istSeconds = (ts) => (ts ? new Date(ts).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
}) : "—");

/** "3 minutes ago", "2 days ago" — for "last call". */
export function ago(ts, now = Date.now()) {
  if (!ts) return "never";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

export const ms = (n) => (n == null ? "—" : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

export const bytes = (n) => (n == null ? "—" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// How a call ended, in the three groups Health counts.
export const OUTCOME = {
  ok: { label: "OK", bg: "rgba(22,101,52,.10)", fg: "#166534" },
  refused: { label: "Refused", bg: "rgba(217,119,6,.12)", fg: "#b45309" },
  error: { label: "Error", bg: "rgba(155,44,44,.12)", fg: "var(--c-rust)" },
};

// A document's status, in the words the connected system itself is given.
export const DOC_STATUS = {
  pending: { label: "Waiting", bg: "rgba(15,26,46,.08)", fg: "rgba(15,26,46,.7)" },
  signed: { label: "Signed", bg: "rgba(22,101,52,.10)", fg: "#166534" },
  rejected: { label: "Declined", bg: "rgba(155,44,44,.12)", fg: "var(--c-rust)" },
  cancelled: { label: "Withdrawn", bg: "rgba(15,26,46,.08)", fg: "rgba(15,26,46,.55)" },
};

// What each refusal word means, in plain words, for the Activity list.
export const REASONS = {
  unauthorized: "Wrong or missing key",
  missing_file: "No file was sent",
  not_pdf: "The file was not a PDF",
  file_too_large: "The file was too large",
  bad_signer_its: "No ITS number was sent",
  bad_reference: "No reference was sent",
  bad_lines: "The signature boxes were unusable",
  bad_return_url: "Return address not on file",
  unknown_signer: "Nobody active has that ITS number",
  rejected_document: "SignFlow could not accept the PDF",
  not_found: "No such document",
  not_signed: "Not signed yet",
  not_pending: "No longer waiting",
  pass_invalid: "Signing link expired or already used",
};

// What each line in the change history means.
export const ACTIONS = {
  set_up: "Connection set up",
  imported: "Brought in from the server settings",
  key_shown: "Key shown",
  key_refused: "Key request refused",
  key_made: "New key made",
  old_key_stopped: "Old key stopped",
  switched_on: "Switched on",
  switched_off: "Switched off",
  addresses_changed: "Return addresses changed",
  renamed: "Renamed",
};

/** The sentence to show for a failed call to the server. */
export const say = (e, fallback) => e?.detail || e?.message || fallback;

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    // Older browsers, or a page not served over HTTPS.
    const t = document.createElement("textarea");
    t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove();
    return ok;
  }
}
