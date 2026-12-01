import { useEffect, useState } from "react";
import { Plug, ChevronRight, AlertTriangle } from "lucide-react";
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
  const [data, setData] = useState(null);   // { systems, canSetUp, keysCanBeStored, siteAddress }
  const [open, setOpen] = useState(null);   // slug
  const [setUp, setSetUp] = useState(null); // { slug, name } being set up
  const [fresh, setFresh] = useState(null); // { name, key } just made — shown once

  const load = () => api.integrationsList().then(setData)
    .catch((e) => { notify?.(say(e, "Could not load integrations"), "error"); setData({ systems: [], canSetUp: [] }); });
  useEffect(() => { load(); }, []);
  useBackHandler(!!open, () => { setOpen(null); load(); });

  if (open) return <IntegrationDetail slug={open} notify={notify} back={() => { setOpen(null); load(); }} />;

  return (
    <div>
      <BackHeader back={back} title="Integrations"
        step={data ? `${data.systems.length} system${data.systems.length === 1 ? "" : "s"}` : "Loading…"} />
      <div className="text-sm opacity-60 mt-2 max-w-3xl">
        Other systems send documents here for a named person to sign, then collect the signed copy.
        Each one has its own key, and everything it does is recorded.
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

      {setUp && <SetUpDialog system={setUp} onClose={() => setSetUp(null)}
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

function SetUpDialog({ system, onClose, onDone }) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { onDone(await api.integrationsCreate({ slug: system.slug, name: system.name, returnOrigins: address })); }
    catch (ex) { setErr(say(ex, "Could not set it up")); setBusy(false); }
  };
  return (
    <ModalShell title={`Set up ${system.name}`} subtitle="Creates its key and switches the connection on" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="text-xs tracking-wider uppercase opacity-60">{system.name}&apos;s web address</label>
          <input className="w-full mt-1" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://hrms.example.org" autoFocus />
          <div className="text-xs opacity-60 mt-1.5">
            Where {system.name} runs. SignFlow only sends people back to this address, and only this address may show the signing screen inside its own pages.
            You can leave it empty and add it later, but documents are refused until one is on file.
          </div>
        </div>
        {err && <div className="text-sm" style={{ color: "var(--c-rust)" }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn-primary text-sm" disabled={busy}>{busy ? "Setting up…" : "Set up and make the key"}</button>
        </div>
      </form>
    </ModalShell>
  );
}
