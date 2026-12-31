import { useEffect, useState } from "react";
import { api } from "../../api.js";
import { ACTIONS, ist, say } from "./format.js";
import { WideTable } from "../../components/WideTable.jsx";

// ============================================================
//   CHANGES — who did what to this connection, and when.
//   ------------------------------------------------------------
//   Set up, key shown, new key made, old key stopped, switched on or off,
//   addresses changed. Never a key.
// ============================================================
const PAGE = 50;

export function ChangesSection({ slug, notify }) {
  const [data, setData] = useState(null); // { total, changes }
  const load = async (offset = 0) => {
    try {
      const r = await api.integrationChanges(slug, { limit: PAGE, offset });
      setData((prev) => (offset && prev ? { ...r, changes: [...prev.changes, ...r.changes] } : r));
    } catch (e) { notify?.(say(e, "Could not load the changes"), "error"); setData({ total: 0, changes: [] }); }
  };
  useEffect(() => { setData(null); load(0); }, [slug]);

  return (
    <div className="card overflow-hidden max-w-4xl">
      {data === null ? <div className="p-8 text-sm opacity-50 text-center">Loading…</div>
        : data.changes.length === 0 ? <div className="p-8 text-sm opacity-50 text-center">Nothing recorded yet.</div>
        : (
          <WideTable>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] tracking-widest uppercase opacity-50" style={{ borderBottom: "1px solid var(--c-ink-10)" }}>
                  <th className="px-4 py-3 font-medium whitespace-nowrap">When (IST)</th>
                  <th className="px-4 py-3 font-medium">What</th>
                  <th className="px-4 py-3 font-medium">By</th>
                </tr>
              </thead>
              <tbody>
                {data.changes.map((c) => (
                  <tr key={c.id} style={{ borderBottom: "1px solid var(--c-ink-08)" }}>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">{ist(c.at)}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium" style={c.action === "key_refused" ? { color: "var(--c-rust)" } : undefined}>{ACTIONS[c.action] || c.action}</div>
                      {c.detail && <div className="text-xs opacity-60 mt-0.5 break-all">{c.detail}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs">{c.by || "SignFlow (automatic)"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </WideTable>
        )}
      {data && data.changes.length < data.total && (
        <div className="text-center py-3 border-t" style={{ borderColor: "var(--c-ink-08)" }}>
          <button className="btn-ghost text-xs" onClick={() => load(data.changes.length)}>
            Show {Math.min(PAGE, data.total - data.changes.length)} more of {data.total - data.changes.length}
          </button>
        </div>
      )}
    </div>
  );
}
