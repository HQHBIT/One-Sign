import { useEffect, useState } from "react";
import { Search, Download, RefreshCw } from "lucide-react";
import { api } from "../../api.js";
import { OUTCOME, REASONS, istSeconds, ms, bytes, say } from "./format.js";
import { WideTable } from "../../components/WideTable.jsx";

// ============================================================
//   ACTIVITY LOG — every call the system made, newest first.
//   ------------------------------------------------------------
//   What was called, how it ended and why, whose document, how long it took
//   and from where. Never the key or the file. Calls with a wrong key are not
//   listed one by one: they are counted per caller per hour, shown underneath.
//   Kept 90 days.
// ============================================================
const PAGE = 50;
const FILTERS = [["", "All"], ["ok", "OK"], ["failed", "Failures"], ["refused", "Refused"], ["error", "Errors"]];
// A date field's value is a local calendar day; the log is read in IST.
const dayStart = (d) => (d ? new Date(`${d}T00:00:00+05:30`).getTime() : "");
const dayEnd = (d) => (d ? new Date(`${d}T23:59:59.999+05:30`).getTime() : "");

export function ActivitySection({ slug, notify, startOutcome = "" }) {
  const [q, setQ] = useState("");
  const [outcome, setOutcome] = useState(startOutcome);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState(null); // { total, calls, wrongKeys }
  const [busy, setBusy] = useState(false);

  const params = (extra = {}) => {
    const p = { q: q.trim(), outcome, ...extra };
    if (from) p.from = dayStart(from);
    if (to) p.to = dayEnd(to);
    return p;
  };
  const load = async (offset = 0) => {
    try {
      const r = await api.integrationCalls(slug, params({ limit: PAGE, offset }));
      setData((prev) => (offset && prev ? { ...r, calls: [...prev.calls, ...r.calls] } : r));
    } catch (e) { notify?.(say(e, "Could not load the activity log"), "error"); setData({ total: 0, calls: [], wrongKeys: [] }); }
  };
  useEffect(() => { const t = setTimeout(() => load(0), 250); return () => clearTimeout(t); }, [q, outcome, from, to, slug]);

  const exportCsv = async () => {
    setBusy(true);
    try {
      const blob = await api.integrationCallsCsv(slug, params());
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `signflow-${slug}-activity.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { notify?.(say(e, "Could not export"), "error"); }
    setBusy(false);
  };

  const wrongTotal = (data?.wrongKeys || []).reduce((n, w) => n + w.attempts, 0);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[14rem] max-w-md">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} className="w-full pl-9" placeholder="Reference, ITS, document id or reason…" />
        </div>
        <div className="flex gap-1 flex-wrap">
          {FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setOutcome(k)} className="pill"
              style={outcome === k ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" } : { backgroundColor: "var(--c-ink-08)" }}>{label}</button>
          ))}
        </div>
        <div className="flex items-center gap-1.5 text-xs">
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <span className="opacity-50">to</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <button className="btn-ghost text-xs" onClick={() => load(0)} title="Refresh"><RefreshCw size={13} /> Refresh</button>
          <button className="btn-ghost text-xs" disabled={busy || !data?.total} onClick={exportCsv}><Download size={13} /> {busy ? "Exporting…" : "Export CSV"}</button>
        </div>
      </div>
      <div className="text-xs opacity-50 mt-2">{data ? `${data.total} call${data.total === 1 ? "" : "s"}` : ""} · kept for 90 days · times in IST</div>

      <div className="card overflow-hidden mt-4">
        {data === null ? <div className="p-8 text-sm opacity-50 text-center">Loading…</div>
          : data.calls.length === 0 ? <div className="p-8 text-sm opacity-50 text-center">{q || outcome || from || to ? "No call matches that." : "No calls yet."}</div>
          : (
            <WideTable>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] tracking-widest uppercase opacity-50" style={{ borderBottom: "1px solid var(--c-ink-10)" }}>
                    <th className="px-3 py-3 font-medium whitespace-nowrap">When</th>
                    <th className="px-3 py-3 font-medium">Call</th>
                    <th className="px-3 py-3 font-medium">Result</th>
                    <th className="px-3 py-3 font-medium">Reference / signer</th>
                    <th className="px-3 py-3 font-medium text-right">Took</th>
                    <th className="px-3 py-3 font-medium">From</th>
                  </tr>
                </thead>
                <tbody>
                  {data.calls.map((c) => {
                    const o = OUTCOME[c.outcome] || OUTCOME.refused;
                    return (
                      <tr key={c.id} style={{ borderBottom: "1px solid var(--c-ink-08)" }}>
                        <td className="px-3 py-2.5 whitespace-nowrap text-xs">{istSeconds(c.at)}</td>
                        <td className="px-3 py-2.5 font-mono text-xs whitespace-nowrap">{c.call}{c.bytesIn ? <span className="opacity-50"> · {bytes(c.bytesIn)}</span> : null}</td>
                        <td className="px-3 py-2.5">
                          <span className="pill" style={{ backgroundColor: o.bg, color: o.fg }}>{c.status} {o.label}</span>
                          {c.reason && <div className="text-[11px] opacity-70 mt-1" title={c.reason}>{REASONS[c.reason] || c.reason}</div>}
                        </td>
                        <td className="px-3 py-2.5 max-w-[20rem]">
                          <div className="font-mono text-xs truncate">{c.reference || c.requestId || "—"}</div>
                          {c.signerIts && <div className="text-[11px] opacity-50">ITS {c.signerIts}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-xs text-right whitespace-nowrap">{ms(c.tookMs)}</td>
                        <td className="px-3 py-2.5 font-mono text-[11px] opacity-70 whitespace-nowrap">{c.ip || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </WideTable>
          )}
        {data && data.calls.length < data.total && (
          <div className="text-center py-3 border-t" style={{ borderColor: "var(--c-ink-08)" }}>
            <button className="btn-ghost text-xs" onClick={() => load(data.calls.length)}>
              Show {Math.min(PAGE, data.total - data.calls.length)} more of {data.total - data.calls.length}
            </button>
          </div>
        )}
      </div>

      <div className="card p-5 mt-5">
        <div className="text-xs tracking-wider uppercase opacity-60">Calls with a wrong or missing key</div>
        {wrongTotal === 0 ? <div className="text-sm opacity-60 mt-2">None recorded.</div> : (
          <>
            <div className="text-sm opacity-70 mt-2">Counted per caller per hour rather than listed one by one. A few after a key change is normal; many from an address you do not recognise is worth a look.</div>
            <table className="text-sm mt-3">
              <tbody>
                {data.wrongKeys.map((w) => (
                  <tr key={`${w.hourStart}-${w.ip}`}>
                    <td className="pr-6 py-1 text-xs whitespace-nowrap">{istSeconds(w.lastAt)}</td>
                    <td className="pr-6 py-1 font-mono text-xs">{w.ip}</td>
                    <td className="py-1 text-xs">{w.attempts} attempt{w.attempts === 1 ? "" : "s"} that hour</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}
