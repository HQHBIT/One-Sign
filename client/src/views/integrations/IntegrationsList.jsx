import { useEffect, useState } from "react";
import { Plug, ChevronRight, AlertTriangle, Plus } from "lucide-react";
import { api } from "../../api.js";
import { BackHeader } from "../../components/BackHeader.jsx";
import { ModalShell } from "../../components/ModalShell.jsx";
import { useBackHandler } from "../../lib/useBackHandler.js";
import { IntegrationDetail } from "./IntegrationDetail.jsx";
import { KeyOnce } from "./ConnectionSection.jsx";
import { OnOff } from "./OnOff.jsx";
import { ago, say } from "./format.js";

// ============================================================
//   ADMIN → INTEGRATIONS (HQHB, Super Admin only)
//   ------------------------------------------------------------
//   The systems allowed to send documents to SignFlow to be signed — HRMS
//   first. One card each; open one to run it: its key, return addresses,
//   on/off, the hand-over guide, the documents it sent, every call it made,
//   health and the change history.
//
//   The server answers 404 to everyone but the Super Admin, so this screen is
//   only ever reached by that account.
// ============================================================
export function IntegrationsList({ back, notify }) {
  const [data, setData] = useState(null);   // { systems, canSetUp, canAdd, keysCanBeStored, siteAddress }
  const [open, setOpen] = useState(null);   // slug
  const [setUp, setSetUp] = useState(null); // { slug, name } being set up — or {} for a system of any name
  const [fresh, setFresh] = useState(null); // { name, key } just made — shown once

  const load = () => api.integrationsList().then(setData)
    .catch((e) => { notify?.(say(e, "Could not load integrations"), "error"); setData({ systems: [], canSetUp: [] }); });
  useEffect(() => { load(); }, []);
  useBackHandler(!!open, () => { setOpen(null); load(); });

  if (open) return <IntegrationDetail slug={open} notify={notify} back={() => { setOpen(null); load(); }} />;

  return (
    <div>
      <BackHeader back={back} title="Integrations"
        step={data ? `${data.systems.length} system${data.systems.length === 1 ? "" : "s"}` : "Loading…"}
        actions={data?.canAdd ? (
          <button className="btn-primary text-sm" disabled={data.keysCanBeStored === false} onClick={() => setSetUp({})}>
            <Plus size={14} /> Add system
          </button>
        ) : null} />
      <div className="text-sm opacity-60 mt-2 max-w-3xl">
        Other systems send documents here for a named person to sign, then collect the signed copy.
        Each one has its own key, and everything it does is recorded. Add a system to get its key and the hand-over guide for its owner.
      </div>

      {data && data.keysCanBeStored === false && (
        <div className="card p-4 mt-5 text-sm flex gap-3 items-start" style={{ borderColor: "var(--c-rust)" }}>
          <AlertTriangle size={16} className="shrink-0 mt-0.5" style={{ color: "var(--c-rust)" }} />
          <div>This server has no encryption key, so a key cannot be stored for showing and a new one cannot be made. Ask DevOps to set <span className="font-mono text-xs">CONFIDENTIAL_KEY</span>.</div>
        </div>
      )}

      <div className="grid sm:grid-cols-2 gap-4 sm:gap-5 mt-6">
        {data === null && <div className="card p-8 text-sm opacity-50 text-center sm:col-span-2">Loading…</div>}
        {data?.systems.map((s) => (
          <button key={s.slug} onClick={() => setOpen(s.slug)} className="card p-5 text-left hover:shadow-md transition-shadow">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Plug size={18} className="opacity-50 shrink-0" />
                <div className="min-w-0">
                  <div className="font-display text-2xl truncate">{s.name}</div>
                  <div className="text-[11px] opacity-50 font-mono truncate">{s.address}</div>
                </div>
              </div>
              <OnOff on={s.enabled} />
            </div>
            <div className="grid grid-cols-4 gap-2 mt-5 text-center">
              <Num n={s.waiting} label="Waiting" />
              <Num n={s.signed} label="Signed" />
              <Num n={s.refused24h} label="Refused 24h" warn={s.refused24h > 0} />
              <Num n={s.errors24h} label="Errors 24h" bad={s.errors24h > 0} />
            </div>
            <div className="flex items-center justify-between mt-4 text-xs opacity-60">
              <span>Last call: {ago(s.lastCallAt)}</span>
              <span className="flex items-center gap-1">Open <ChevronRight size={12} /></span>
            </div>
            {s.enabled && s.returnOrigins.length === 0 && (
              <div className="text-xs mt-3" style={{ color: "var(--c-rust)" }}>No return address on file — every document will be refused.</div>
            )}
          </button>
        ))}
        {data?.canSetUp?.map((c) => (
          <div key={c.slug} className="card p-5" style={{ borderStyle: "dashed" }}>
            <div className="flex items-center gap-3">
              <Plug size={18} className="opacity-40" />
              <div>
                <div className="font-display text-2xl">{c.name}</div>
                <div className="text-xs opacity-50">Not set up</div>
              </div>
            </div>
            <div className="text-sm opacity-60 mt-3">Set it up to get a key and the hand-over guide for {c.name}&apos;s owner.</div>
            <button className="btn-primary text-sm mt-4" disabled={data.keysCanBeStored === false} onClick={() => setSetUp(c)}>Set up {c.name}</button>
          </div>
        ))}
      </div>

      {setUp && <SetUpDialog system={setUp} siteAddress={data?.siteAddress || ""} taken={data?.systems.map((s) => s.slug) || []} onClose={() => setSetUp(null)}
        onDone={(r) => { setSetUp(null); setFresh({ name: r.system.name, slug: r.system.slug, key: r.key }); load(); }} />}
      {fresh && (
        <ModalShell title={`${fresh.name} is set up`} subtitle="Hand this key to the system's owner" onClose={() => setFresh(null)}>
          <KeyOnce theKey={fresh.key} notify={notify} />
          <div className="flex justify-end gap-2 mt-5">
            <button className="btn-ghost text-sm" onClick={() => setFresh(null)}>Close</button>
            <button className="btn-primary text-sm" onClick={() => { const s = fresh.slug; setFresh(null); setOpen(s); }}>Open {fresh.name}</button>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function Num({ n, label, warn, bad }) {
  const color = bad ? "var(--c-rust)" : warn ? "#b45309" : undefined;
  return (
    <div>
      <div className="font-display text-2xl" style={{ color }}>{n ?? 0}</div>
      <div className="text-[10px] tracking-wider uppercase opacity-50">{label}</div>
    </div>
  );
}

// The short name a system gets in its address, made from its name:
// "FACTS" → "facts", "Finance App 2" → "finance-app-2". (Server: connectedSystems.slugFromName.)
const VALID_SLUG = /^[a-z][a-z0-9-]{1,38}$/;
const slugFrom = (name) => String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-")
  .replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 39).replace(/-+$/, "");

// Set up a system. `system` names it (HRMS, offered while it is not set up);
// an empty one means a system of any name — FACTS — typed here.
function SetUpDialog({ system, siteAddress, taken, onClose, onDone }) {
  const fixed = !!system.slug;
  const [name, setName] = useState(system.name || "");
  const [slug, setSlug] = useState(system.slug || "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [address, setAddress] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const theSlug = fixed ? system.slug : (slugTouched ? slug : slugFrom(name));
  const slugProblem = !theSlug ? null
    : !VALID_SLUG.test(theSlug) ? "Start with a letter; small letters, digits and hyphens only (2 to 39)."
    : taken.includes(theSlug) ? "A system with this short name already exists."
    : null;
  const ready = name.trim() && theSlug && !slugProblem;
  const shown = name.trim() || "the system";

  const submit = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setErr(null);
    try {
      onDone(await api.integrationsCreate({ slug: theSlug, name: name.trim(), returnOrigins: address, contactName, contactEmail, notes }));
    } catch (ex) { setErr(say(ex, "Could not set it up")); setBusy(false); }
  };

  return (
    <ModalShell title={fixed ? `Set up ${system.name}` : "Add a system"} subtitle="Creates its key and switches the connection on" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {!fixed && (
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs tracking-wider uppercase opacity-60">Name</label>
              <input className="w-full mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="FACTS" maxLength={120} autoFocus />
              <div className="text-xs opacity-60 mt-1.5">What signers see as the sender of its documents.</div>
            </div>
            <div>
              <label className="text-xs tracking-wider uppercase opacity-60">Short name</label>
              <input className="w-full mt-1 font-mono text-sm" value={theSlug} maxLength={39} spellCheck={false}
                onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} placeholder="facts" />
              <div className="text-xs mt-1.5" style={slugProblem ? { color: "var(--c-rust)" } : { opacity: 0.6 }}>
                {slugProblem || "Goes into its address. Cannot be changed later."}
              </div>
            </div>
          </div>
        )}
        {theSlug && !slugProblem && (
          <div className="p-3 rounded text-xs" style={{ backgroundColor: "var(--c-ink-08)" }}>
            <span className="opacity-60">SignFlow&apos;s address for {shown}: </span>
            <span className="font-mono break-all">{siteAddress}/api/connect/{theSlug}</span>
          </div>
        )}
        <div>
          <label className="text-xs tracking-wider uppercase opacity-60">{shown}&apos;s web address</label>
          <textarea className="w-full mt-1 font-mono text-sm" rows={2} value={address} onChange={(e) => setAddress(e.target.value)}
            placeholder={"https://facts.example.org"} spellCheck={false} autoFocus={fixed} />
          <div className="text-xs opacity-60 mt-1.5">
            Where it runs — one per line if it has a test and a live address. SignFlow only sends people back to these, and only these may show the signing screen inside their own pages.
            You can leave it empty and add it later, but documents are refused until one is on file.
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="text-xs tracking-wider uppercase opacity-60">Owner / contact person</label>
            <input className="w-full mt-1" value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Optional" maxLength={191} />
          </div>
          <div>
            <label className="text-xs tracking-wider uppercase opacity-60">Owner&apos;s email</label>
            <input className="w-full mt-1" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="Optional" maxLength={191} />
          </div>
        </div>
        <div>
          <label className="text-xs tracking-wider uppercase opacity-60">Notes</label>
          <textarea className="w-full mt-1 text-sm" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional — anything worth remembering about this connection" />
        </div>
        {err && <div className="text-sm" style={{ color: "var(--c-rust)" }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary text-sm" disabled={busy || !ready}>{busy ? "Setting up…" : "Set up and make the key"}</button>
        </div>
      </form>
    </ModalShell>
  );
}
