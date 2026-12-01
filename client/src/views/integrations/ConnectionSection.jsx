import { useEffect, useState } from "react";
import { Copy, Eye, EyeOff, KeyRound, AlertTriangle } from "lucide-react";
import { api } from "../../api.js";
import { ModalShell } from "../../components/ModalShell.jsx";
import { PasswordInput } from "../../components/PasswordInput.jsx";
import { copyText, ist, say } from "./format.js";

// ============================================================
//   CONNECTION — the address, the key, the return addresses, on/off.
//   ------------------------------------------------------------
//   The key is never loaded with the page. "Show" and "New key" ask for the
//   account's password again; a shown key hides itself after a minute and is
//   never kept anywhere but this component's memory.
// ============================================================
const HIDE_AFTER_MS = 60_000;

export function ConnectionSection({ system, onChange, reload, notify }) {
  const [ask, setAsk] = useState(null);     // "show" | "new"
  const [shown, setShown] = useState(null); // the key, while visible
  const [made, setMade] = useState(null);   // a key just made — shown once in a dialog
  const [busy, setBusy] = useState(false);

  // A shown key does not stay on screen.
  useEffect(() => {
    if (!shown) return undefined;
    const t = setTimeout(() => setShown(null), HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [shown]);

  const copy = async (text, what) => notify?.((await copyText(text)) ? `${what} copied` : "Could not copy — select it and copy by hand", "info");

  const withPassword = async (password) => {
    if (ask === "show") {
      const r = await api.integrationShowKey(system.slug, password);
      setShown(r.key);
    } else {
      const r = await api.integrationNewKey(system.slug, password);
      setShown(null); setMade(r.key); onChange(r.system);
    }
    setAsk(null);
  };

  const toggle = async () => {
    const turningOff = system.enabled;
    if (turningOff && !window.confirm(`Switch ${system.name} off?\n\nEvery call from ${system.name} will be refused until it is switched on again. Documents already sent stay as they are.`)) return;
    setBusy(true);
    try { onChange(await api.integrationUpdate(system.slug, { enabled: !system.enabled })); notify?.(turningOff ? "Switched off" : "Switched on", "info"); }
    catch (e) { notify?.(say(e, "Could not change it"), "error"); }
    setBusy(false);
  };

  const stopOld = async () => {
    if (!window.confirm("Stop the old key now?\n\nAny system still using the old key will be refused at once.")) return;
    try { onChange(await api.integrationStopOldKey(system.slug)); notify?.("The old key no longer works", "info"); }
    catch (e) { notify?.(say(e, "Could not stop it"), "error"); }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      {/* on / off */}
      <div className="card p-5 flex items-center justify-between gap-4">
        <div>
          <div className="font-medium">{system.enabled ? "The connection is on" : "The connection is off"}</div>
          <div className="text-sm opacity-60 mt-0.5">
            {system.enabled ? `${system.name} can send documents and collect signed copies.` : `Every call from ${system.name} is refused, as if this address did not exist.`}
          </div>
        </div>
        <button className={system.enabled ? "btn-ghost text-sm" : "btn-primary text-sm"} disabled={busy} onClick={toggle}>
          {system.enabled ? "Switch off" : "Switch on"}
        </button>
      </div>

      {/* address */}
      <div className="card p-5">
        <div className="text-xs tracking-wider uppercase opacity-60">SignFlow&apos;s address for {system.name}</div>
        <div className="flex items-center gap-2 mt-2">
          <div className="font-mono text-sm break-all flex-1">{system.address}</div>
          <button className="btn-ghost text-xs shrink-0" onClick={() => copy(system.address, "Address")}><Copy size={13} /> Copy</button>
        </div>
        <div className="text-xs opacity-60 mt-2">{system.name}&apos;s server sends every call here. It is in the integration guide too.</div>
      </div>

      {/* key */}
      <div className="card p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs tracking-wider uppercase opacity-60">Key</div>
          <button className="btn-ghost text-xs" onClick={() => setAsk("new")}><KeyRound size={13} /> New key</button>
        </div>
        <div className="flex items-center gap-2 mt-2">
          <div className="font-mono text-sm break-all flex-1">{shown || "••••••••••••••••••••••••••••••••••••••••"}</div>
          {shown ? (
            <>
              <button className="btn-ghost text-xs shrink-0" onClick={() => copy(shown, "Key")}><Copy size={13} /> Copy</button>
              <button className="btn-ghost text-xs shrink-0" onClick={() => setShown(null)}><EyeOff size={13} /> Hide</button>
            </>
          ) : (
            <button className="btn-ghost text-xs shrink-0" disabled={!system.keyShowable} onClick={() => setAsk("show")}><Eye size={13} /> Show</button>
          )}
        </div>
        {!system.keyShowable && (
          <div className="text-xs mt-2" style={{ color: "#b45309" }}>
            This key was set before keys could be stored for showing. It still works. Make a new key to have one you can see and hand over.
          </div>
        )}
        <div className="text-xs opacity-60 mt-2">
          Hand the key to {system.name}&apos;s owner privately. Never send it by email or chat. Showing it or making a new one asks for your password and is recorded under Changes.
        </div>
        {system.oldKeyUntil && (
          <div className="mt-4 p-3 rounded text-sm flex items-start justify-between gap-3" style={{ backgroundColor: "rgba(217,119,6,.10)" }}>
            <div>The previous key keeps working until <span className="font-medium">{ist(system.oldKeyUntil)}</span>, so {system.name} is not cut off while its owner switches.</div>
            <button className="btn-ghost text-xs shrink-0" onClick={stopOld}>Stop the old key now</button>
          </div>
        )}
      </div>

      <ReturnAddresses system={system} onChange={onChange} notify={notify} />

      <SystemDetails system={system} onChange={onChange} notify={notify} />

      {ask && (
        <PasswordAgain
          title={ask === "show" ? "Show the key" : "Make a new key"}
          note={ask === "show" ? "Type your password to see the key." : `Type your password to make a new key for ${system.name}. The current key keeps working for 24 hours.`}
          action={ask === "show" ? "Show the key" : "Make a new key"}
          onClose={() => setAsk(null)} onSubmit={withPassword} />
      )}
      {made && (
        <ModalShell title="New key" subtitle={`Hand this to ${system.name}'s owner`} onClose={() => { setMade(null); reload(); }}>
          <KeyOnce theKey={made} notify={notify} />
          <div className="text-sm opacity-70 mt-4">The previous key keeps working for 24 hours. You can stop it sooner from this page once {system.name} has switched.</div>
          <div className="flex justify-end mt-5"><button className="btn-primary text-sm" onClick={() => { setMade(null); reload(); }}>Done</button></div>
        </ModalShell>
      )}
    </div>
  );
}

/** A key that was just made, with Copy. */
export function KeyOnce({ theKey, notify }) {
  return (
    <div>
      <div className="p-3 rounded font-mono text-sm break-all" style={{ backgroundColor: "var(--c-ink-08)" }}>{theKey}</div>
      <div className="flex items-center justify-between gap-3 mt-3">
        <div className="text-xs opacity-60">Treat it like a password. You can show it again later from the Connection section.</div>
        <button className="btn-ghost text-xs shrink-0"
          onClick={async () => notify?.((await copyText(theKey)) ? "Key copied" : "Could not copy — select it and copy by hand", "info")}>
          <Copy size={13} /> Copy
        </button>
      </div>
    </div>
  );
}

function PasswordAgain({ title, note, action, onClose, onSubmit }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true); setErr(null);
    try { await onSubmit(password); }
    catch (ex) { setErr(say(ex, "That did not work")); setBusy(false); }
  };
  return (
    <ModalShell title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="text-sm opacity-70">{note}</div>
        <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" autoFocus autoComplete="current-password" className="w-full" />
        {err && <div className="text-sm" style={{ color: "var(--c-rust)" }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary text-sm" disabled={busy || !password}>{busy ? "Checking…" : action}</button>
        </div>
      </form>
    </ModalShell>
  );
}

// What the other system's owner told us — kept beside the connection so the
// next person does not have to ask again. None of it affects how the
// connection works.
function SystemDetails({ system, onChange, notify }) {
  const saved = { name: system.name, contactName: system.contactName || "", contactEmail: system.contactEmail || "", notes: system.notes || "" };
  const [v, setV] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const key = JSON.stringify(saved);
  useEffect(() => { setV(JSON.parse(key)); }, [key]);
  const dirty = JSON.stringify({ ...v, name: v.name.trim(), contactName: v.contactName.trim(), contactEmail: v.contactEmail.trim(), notes: v.notes.trim() }) !== key;
  const set = (k) => (e) => setV((p) => ({ ...p, [k]: e.target.value }));

  const save = async () => {
    setBusy(true); setErr(null);
    try { onChange(await api.integrationUpdate(system.slug, v)); notify?.("Details saved", "info"); }
    catch (e) { setErr(say(e, "Could not save")); }
    setBusy(false);
  };

  return (
    <div className="card p-5">
      <div className="text-xs tracking-wider uppercase opacity-60">About this system</div>
      <div className="grid sm:grid-cols-2 gap-4 mt-3">
        <div>
          <label className="text-xs opacity-60">Name (what signers see as the sender)</label>
          <input className="w-full mt-1" value={v.name} onChange={set("name")} maxLength={120} />
        </div>
        <div>
          <label className="text-xs opacity-60">Short name (in its address — cannot be changed)</label>
          <input className="w-full mt-1 font-mono text-sm" value={system.slug} disabled />
        </div>
        <div>
          <label className="text-xs opacity-60">Owner / contact person</label>
          <input className="w-full mt-1" value={v.contactName} onChange={set("contactName")} placeholder="Who runs this system" maxLength={191} />
        </div>
        <div>
          <label className="text-xs opacity-60">Owner&apos;s email</label>
          <input className="w-full mt-1" type="email" value={v.contactEmail} onChange={set("contactEmail")} placeholder="name@example.org" maxLength={191} />
        </div>
      </div>
      <div className="mt-4">
        <label className="text-xs opacity-60">Notes</label>
        <textarea className="w-full mt-1 text-sm" rows={3} value={v.notes} onChange={set("notes")}
          placeholder="Anything worth remembering: test and live addresses, who was given the key and when, go-live date…" />
      </div>
      <div className="text-xs opacity-60 mt-2">Never write a key here. Renaming changes the sender name on documents sent from now on.</div>
      {err && <div className="text-sm mt-3" style={{ color: "var(--c-rust)" }}>{err}</div>}
      {dirty && (
        <div className="flex justify-end gap-2 mt-3">
          <button className="btn-ghost text-sm" onClick={() => { setV(saved); setErr(null); }}>Undo</button>
          <button className="btn-primary text-sm" disabled={busy || !v.name.trim()} onClick={save}>{busy ? "Saving…" : "Save details"}</button>
        </div>
      )}
    </div>
  );
}

function ReturnAddresses({ system, onChange, notify }) {
  const saved = system.returnOrigins.join("\n");
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => { setText(saved); }, [saved]);
  const dirty = text.trim() !== saved;

  const save = async () => {
    setBusy(true); setErr(null);
    try { onChange(await api.integrationUpdate(system.slug, { returnOrigins: text })); notify?.("Return addresses saved", "info"); }
    catch (e) { setErr(say(e, "Could not save")); }
    setBusy(false);
  };

  return (
    <div className="card p-5">
      <div className="text-xs tracking-wider uppercase opacity-60">{system.name}&apos;s addresses</div>
      <textarea className="w-full mt-2 font-mono text-sm" rows={Math.max(2, text.split("\n").length)} value={text}
        onChange={(e) => setText(e.target.value)} placeholder="https://hrms.example.org" spellCheck={false} />
      <div className="text-xs opacity-60 mt-2">
        One per line. After signing, SignFlow only sends people back to a page on one of these, and only these may show the signing screen inside their own pages.
        Only the site part counts (<span className="font-mono">https://name.org</span>); anything after it is dropped.
      </div>
      {system.returnOrigins.length === 0 && !dirty && (
        <div className="text-sm mt-3 flex gap-2 items-start" style={{ color: "var(--c-rust)" }}>
          <AlertTriangle size={14} className="shrink-0 mt-0.5" /> No address on file — every document {system.name} sends will be refused.
        </div>
      )}
      {err && <div className="text-sm mt-3" style={{ color: "var(--c-rust)" }}>{err}</div>}
      {dirty && (
        <div className="flex justify-end gap-2 mt-3">
          <button className="btn-ghost text-sm" onClick={() => { setText(saved); setErr(null); }}>Undo</button>
          <button className="btn-primary text-sm" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save addresses"}</button>
        </div>
      )}
    </div>
  );
}
