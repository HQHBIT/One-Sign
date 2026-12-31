import { useEffect, useState } from "react";
import { Search, ChevronDown, ChevronRight } from "lucide-react";
import { api } from "../../api.js";
import { DOC_STATUS, ist, say } from "./format.js";
import { WideTable } from "../../components/WideTable.jsx";

// ============================================================
//   DOCUMENTS — everything this system sent to be signed.
//   ------------------------------------------------------------
//   Reference, title, signer, status, Sign Number; open a row for its
//   timeline: received → opened from the system → signed / declined /
//   withdrawn → signed copy collected.
// ============================================================
const PAGE = 50;
const FILTERS = [["", "All"], ["pending", "Waiting"], ["signed", "Signed"], ["rejected", "Declined"], ["cancelled", "Withdrawn"]];

export function DocumentsSection({ slug, notify }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [data, setData] = useState(null); // { total, documents }
  const [open, setOpen] = useState(null);

  const load = async (offset = 0) => {
    try {
      const r = await api.integrationDocuments(slug, { q: q.trim(), status, limit: PAGE, offset });
      setData((prev) => (offset && prev ? { ...r, documents: [...prev.documents, ...r.documents] } : r));
    } catch (e) { notify?.(say(e, "Could not load the documents"), "error"); setData({ total: 0, documents: [] }); }
  };
  useEffect(() => { const t = setTimeout(() => load(0), 250); return () => clearTimeout(t); }, [q, status, slug]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[14rem] max-w-xl">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} className="w-full pl-9" placeholder="Reference, title, committee, signer or ITS…" />
        </div>
        <div className="flex gap-1 flex-wrap">
          {FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setStatus(k)} className="pill"
              style={status === k ? { backgroundColor: "var(--c-ink)", color: "var(--c-cream)" } : { backgroundColor: "var(--c-ink-08)" }}>{label}</button>
          ))}
        </div>
        <div className="text-xs opacity-50 ml-auto">{data ? `${data.total} document${data.total === 1 ? "" : "s"}` : ""}</div>
      </div>

      <div className="card overflow-hidden mt-5">
        {data === null ? <div className="p-8 text-sm opacity-50 text-center">Loading…</div>
          : data.documents.length === 0 ? <div className="p-8 text-sm opacity-50 text-center">{q || status ? "No document matches that." : "Nothing has been sent yet."}</div>
          : (
            <WideTable>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] tracking-widest uppercase opacity-50" style={{ borderBottom: "1px solid var(--c-ink-10)" }}>
                    <th className="px-2 py-3 w-6" />
                    <th className="px-3 py-3 font-medium">Document</th>
                    <th className="px-3 py-3 font-medium">Signer</th>
                    <th className="px-3 py-3 font-medium">Status</th>
                    <th className="px-3 py-3 font-medium whitespace-nowrap">Received (IST)</th>
                    <th className="px-3 py-3 font-medium">Sign No</th>
                  </tr>
                </thead>
                <tbody>
                  {data.documents.map((d) => {
                    const st = DOC_STATUS[d.status] || DOC_STATUS.pending;
                    const isOpen = open === d.id;
                    return (
                      <Rows key={d.id}>
                        <tr onClick={() => setOpen(isOpen ? null : d.id)} className="cursor-pointer hover:bg-black/[.03]" style={{ borderBottom: "1px solid var(--c-ink-08)" }}>
                          <td className="px-2 py-3 opacity-50">{isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                          <td className="px-3 py-3 max-w-[24rem]">
                            <div className="truncate font-medium">{d.title}</div>
                            <div className="text-[11px] opacity-50 truncate font-mono">{d.reference}</div>
                          </td>
                          <td className="px-3 py-3">
                            <div>{d.signerName}</div>
                            <div className="text-[11px] opacity-50">ITS {d.signerIts || "—"}</div>
                          </td>
                          <td className="px-3 py-3"><span className="pill" style={{ backgroundColor: st.bg, color: st.fg }}>{st.label}</span></td>
                          <td className="px-3 py-3 whitespace-nowrap text-xs">{ist(d.timeline.receivedAt)}</td>
                          <td className="px-3 py-3 font-mono text-xs whitespace-nowrap">{d.signNo || "—"}</td>
                        </tr>
                        {isOpen && (
                          <tr style={{ borderBottom: "1px solid var(--c-ink-08)", backgroundColor: "rgba(15,26,46,.02)" }}>
                            <td />
                            <td colSpan={5} className="px-3 py-4">
                              <Timeline d={d} />
                              <div className="text-[11px] opacity-50 mt-3 font-mono">
                                SignFlow id {d.id}{d.committee ? ` · ${d.committee}` : ""}{d.stage ? ` · ${d.stage}` : ""}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Rows>
                    );
                  })}
                </tbody>
              </table>
            </WideTable>
          )}
        {data && data.documents.length < data.total && (
          <div className="text-center py-3 border-t" style={{ borderColor: "var(--c-ink-08)" }}>
            <button className="btn-ghost text-xs" onClick={() => load(data.documents.length)}>
              Show {Math.min(PAGE, data.total - data.documents.length)} more of {data.total - data.documents.length}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Two table rows under one key.
function Rows({ children }) { return <>{children}</>; }

function Timeline({ d }) {
  const t = d.timeline;
  const decided = { signed: "Signed", rejected: "Declined", cancelled: "Withdrawn", pending: "Signed" }[d.status];
  const steps = [
    ["Received", t.receivedAt, true],
    ["Opened with a one-time link", t.openedAt, false],
    [decided, t.decidedAt, true],
    ...(d.status === "signed" || d.status === "pending" ? [["Signed copy collected", t.collectedAt, true]] : []),
  ];
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-3">
      {steps.map(([label, at, expected]) => (
        <div key={label} className="flex items-start gap-2">
          <span className="inline-block w-2.5 h-2.5 rounded-full mt-1 shrink-0"
            style={{ backgroundColor: at ? "#166534" : "transparent", border: at ? "none" : "1.5px solid var(--c-ink-25)" }} />
          <div>
            <div className="text-xs font-medium" style={{ opacity: at ? 1 : 0.55 }}>{label}</div>
            <div className="text-[11px] opacity-60">{at ? ist(at) : expected ? "Not yet" : "—"}</div>
          </div>
        </div>
      ))}
    </div>
  );
}
