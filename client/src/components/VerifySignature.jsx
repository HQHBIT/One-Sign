// ============================================================
//   CHECK A SIGNATURE TAG
//   ------------------------------------------------------------
//   Public, and deliberately usable by someone with no account: the person who
//   most needs to check a signature is the one who RECEIVED the document.
//
//   What this can and cannot do is worth being honest about on the page
//   itself. The tag under a signature is ink and anyone can retype it. What
//   cannot be retyped is the record behind it — so a pasted tag still verifies
//   as a real signature, but names a different document. The file check
//   below it settles the matter: any change to the file and it stops matching.
// ============================================================
import { useEffect, useState } from "react";
import { BadgeCheck, FileCheck, ShieldAlert, Search } from "lucide-react";

/** The number out of /verify/SF-2026-000123-A7F3 or #verify/SF-… */
export function signNoFromUrl() {
  const hay = `${window.location.pathname} ${window.location.hash}`;
  const m = /(SF-\d{4}-\d{6}(?:-[0-9A-Fa-f]{4})?)/.exec(hay);
  return m ? m[1].toUpperCase() : "";
}

export function isVerifyUrl() {
  return /^\/verify(\/|$)/i.test(window.location.pathname) || /^#\/?verify(\/|$)/i.test(window.location.hash);
}

// Signed in India, so said in India's time wherever it is read.
const istTime = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }) + " IST" : "—");

const Row = ({ label, children }) => (
  <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-3 py-2.5 border-b" style={{ borderColor: "var(--c-ink-08)" }}>
    <div className="text-xs uppercase tracking-wider opacity-50 sm:w-44 shrink-0">{label}</div>
    <div className="text-sm font-medium" style={{ overflowWrap: "anywhere" }}>{children}</div>
  </div>
);

const Banner = ({ good, title, children }) => (
  <div className="flex items-center gap-3.5 px-5 py-4" style={{ backgroundColor: good ? "#1F6B3A" : "var(--c-rust)", color: "#fff" }}>
    {good ? <BadgeCheck size={38} className="shrink-0" /> : <ShieldAlert size={34} className="shrink-0" />}
    <div>
      <div className="text-lg font-semibold leading-tight">{title}</div>
      <div className="text-[13px] opacity-90">{children}</div>
    </div>
  </div>
);

// A number can be copied onto another paper; a file cannot pretend to be another
// file. The fingerprint is worked out here, so the document is never uploaded.
function CheckFile({ signNo }) {
  const [state, setState] = useState(null); // { busy } | { err } | { name, answer }
  const check = async (file) => {
    if (!file) return;
    setState({ busy: true });
    try {
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const res = await fetch(`/api/verify/file/${hash}`);
      if (res.status === 429) return setState({ err: "Too many checks from this network. Please wait a few minutes." });
      if (!res.ok) return setState({ err: "File checking is not available here." });
      setState({ name: file.name, answer: await res.json() });
    } catch { setState({ err: "Could not check that file. Please try again." }); }
  };
  const a = state?.answer;
  const plainNo = (signNo || "").slice(0, 14);
  // Ours, but not the paper the number above belongs to.
  const other = a?.genuine && plainNo && a.signatures.some((x) => x.signNo) && !a.signatures.some((x) => x.signNo === plainNo);
  return (
    <div className="card overflow-hidden mt-4">
      <div className="px-5 py-4">
        <div className="font-medium flex items-center gap-2"><FileCheck size={16} /> Check the file itself</div>
        <div className="text-sm opacity-70 mt-1">Choose the signed file you received. If anything in it was changed after SignFlow made it, this will say so. The file stays on your device.</div>
        <label className="btn-ghost mt-3 inline-flex cursor-pointer focus-within:ring-2">
          {state?.busy ? "Checking…" : "Choose file"}
          <input type="file" accept=".pdf,.xlsx" className="sr-only" disabled={!!state?.busy}
            onChange={(e) => { check(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {state?.err && <div className="text-sm mt-3" role="alert" style={{ color: "var(--c-rust)" }}>{state.err}</div>}
      </div>
      {a && (
        <div role="status">
          {a.genuine && !other ? (
            <>
              <Banner good title="Genuine and unchanged">This is exactly the file SignFlow made</Banner>
              <div className="px-5 pt-2 pb-5">
                <Row label="File">{state.name}</Row>
                <Row label="Document">{a.confidential ? <span className="opacity-60">Confidential — not named here</span> : (a.document || "—")}</Row>
                {a.signatures.map((x, i) => (
                  <Row key={x.signNo || i} label={i ? "" : "Signed by"}>{x.signedBy || "—"}<span className="font-normal opacity-70"> · {istTime(x.signedAt)}</span></Row>
                ))}
                {a.signedSince > 0 && <div className="text-sm mt-4 px-4 py-3 rounded-lg" style={{ backgroundColor: "var(--c-gold-15)" }}>This is an earlier copy. {a.signedSince} more {a.signedSince === 1 ? "person has" : "people have"} signed since.</div>}
              </div>
            </>
          ) : other ? (
            <Banner title="This is a different document">The file is from SignFlow, but the signature number above does not belong to it</Banner>
          ) : (
            <>
              <Banner title="Not a file SignFlow issued">{state.name}</Banner>
              <div className="px-5 py-4 text-sm leading-relaxed">It has been changed, or saved again by another program, since it was signed. Ask the sender for the file as they downloaded it from SignFlow. Files signed before January 2027 may also show this.</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function VerifySignature() {
  const [input, setInput] = useState(signNoFromUrl());
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const check = async (no) => {
    const value = String(no || "").trim().toUpperCase();
    if (!value) return;
    setBusy(true); setErr(""); setResult(null);
    try {
      const res = await fetch(`/api/verify/${encodeURIComponent(value)}`);
      if (res.status === 404) { setErr("Signature checking is not available here."); return; }
      if (res.status === 429) { setErr("Too many checks from this network. Please wait a few minutes."); return; }
      setResult(await res.json());
    } catch {
      setErr("Could not reach SignFlow to check that number.");
    } finally { setBusy(false); }
  };

  // A link straight to a number checks it on arrival; nobody should have to
  // press a button when the number is already in the address.
  // Runs once: the number comes from the address, which does not change here.
  useEffect(() => { const n = signNoFromUrl(); if (n) check(n); }, []);

  const good = result?.valid === true;

  return (
    <div className="min-h-screen flex flex-col items-center p-6" style={{ backgroundColor: "var(--c-cream)", color: "var(--c-ink)" }}>
      <div className="w-full" style={{ maxWidth: 620 }}>
        <div className="font-display text-3xl mt-10 mb-1">SignFlow</div>
        <div className="text-sm opacity-60 mb-8">Check a signature</div>

        <div className="flex gap-2 mb-6">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-40" />
            <input type="text" value={input} onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") check(input); }}
              placeholder="SF-2026-000123-A7F3" aria-label="Sign number"
              className="w-full" style={{ paddingLeft: 36 }} />
          </div>
          <button className="btn-primary shrink-0" onClick={() => check(input)} disabled={busy}>
            {busy ? "Checking…" : "Check"}
          </button>
        </div>

        {err && <div className="card p-4 text-sm mb-4" style={{ borderLeft: "3px solid var(--c-rust)" }}>{err}</div>}

        {result && (
          <div className="card overflow-hidden" role="status">
            <Banner good={good} title={good ? "Genuine SignFlow signature" : "This does not check out"}>{good ? "Checked against the SignFlow register" : result.message}</Banner>

            {good && (
              <div className="px-5 pt-2 pb-5">
                <Row label="Signed by">{result.signedBy || "—"}</Row>
                <Row label="Signed at">{istTime(result.signedAt)}</Row>
                <Row label="Document">
                  {result.confidential
                    ? <span className="opacity-60">Confidential — not named here</span>
                    : (result.document || "—")}
                </Row>
                {!result.confidential && result.requestedBy && <Row label="Requested by">{result.requestedBy}</Row>}
                <Row label="Sign number">{result.signNo}</Row>

                {/* The honest part. A green tick alone would be read as "this
                    document is genuine", which is not what was checked. */}
                <div className="text-sm mt-4 px-4 py-3 rounded-lg" style={{ backgroundColor: "var(--c-gold-15)" }}>
                  {result.confidential
                    ? "Make sure the name and time above match the document in front of you."
                    : "Make sure the document named above is the one in front of you."}
                </div>
                <details className="text-xs mt-4">
                  <summary className="cursor-pointer opacity-70">What was checked</summary>
                  <div className="mt-2 opacity-80 leading-relaxed">
                  This confirms the signature <strong>number</strong> is real and shows what it belongs to.
                  {result.assurance === "number-only" && " The four-character code was not supplied, so only the number itself was checked."}
                  {" "}A button copied onto another file still opens this page, but it names the document it really came from.
                  {" "}To be certain the document is unchanged, check the file itself below.
                  {result.backfilled && " This signature pre-dates sign numbering and was recorded afterwards."}
                  </div>
                </details>
              </div>
            )}
          </div>
        )}
        <CheckFile signNo={good ? result.signNo : ""} />
      </div>
    </div>
  );
}
