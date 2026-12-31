import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import { api } from "../../api.js";
import { escapeHtml } from "../../lib/printDoc.js";
import { ist, say } from "./format.js";
import { WideTable } from "../../components/WideTable.jsx";

// ============================================================
//   INTEGRATION GUIDE — the hand-over document for the other system's owner.
//   ------------------------------------------------------------
//   The server builds it from the system's own row (integrationGuide.js), so
//   every address is the real one. It never holds the key. Shown here and
//   printed (or saved as PDF) from a window of its own.
// ============================================================
export function GuideSection({ slug, notify }) {
  const [guide, setGuide] = useState(null);
  useEffect(() => {
    setGuide(null);
    api.integrationGuide(slug).then(setGuide).catch((e) => notify?.(say(e, "Could not load the guide"), "error"));
  }, [slug]);

  if (!guide) return <div className="card p-8 text-sm opacity-50 text-center">Loading…</div>;

  const print = () => {
    const w = window.open("", "_blank");
    if (!w) { notify?.("Allow pop-ups for SignFlow to print the guide", "error"); return; }
    w.document.write(printable(guide));
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 300);
  };

  return (
    <div className="max-w-4xl">
      <div className="flex items-start justify-between gap-4">
        <div className="text-sm opacity-60">
          Give this to {guide.system.name}&apos;s owner. It has SignFlow&apos;s address, every call, every error and the go-live plan.
          It does not contain the key — hand that over separately, from the Connection section.
        </div>
        <button className="btn-primary text-sm shrink-0" onClick={print}><Printer size={14} /> Print / Save as PDF</button>
      </div>

      <div className="card p-5 sm:p-8 mt-5 space-y-8">
        <div>
          <div className="font-display text-3xl">Connecting {guide.system.name} to SignFlow</div>
          <div className="text-xs opacity-50 mt-1">Integration guide · {ist(guide.generatedAt)}</div>
        </div>
        {guide.sections.map((s) => (
          <section key={s.id}>
            <h2 className="font-display text-2xl mb-3">{s.title}</h2>
            <div className="space-y-3">{s.body.map((b, i) => <Block key={i} b={b} />)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

function Block({ b }) {
  if (b.h) return <h3 className="font-medium text-base pt-3">{b.h}</h3>;
  if (b.p) return <p className="text-sm leading-relaxed">{b.p}</p>;
  if (b.code) return <pre className="text-xs p-3 rounded overflow-x-auto" style={{ backgroundColor: "var(--c-ink-08)", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{b.code}</pre>;
  if (b.list) return <ul className="text-sm list-disc pl-5 space-y-1">{b.list.map((x, i) => <li key={i}>{x}</li>)}</ul>;
  if (b.steps) return <ol className="text-sm list-decimal pl-5 space-y-1">{b.steps.map((x, i) => <li key={i}>{x}</li>)}</ol>;
  if (b.checklist) return (
    <ul className="text-sm space-y-1.5">
      {b.checklist.map((x, i) => (
        <li key={i} className="flex gap-2 items-start">
          <span className="inline-block w-3.5 h-3.5 mt-0.5 shrink-0 rounded-sm" style={{ border: "1.5px solid var(--c-ink-25)" }} />
          <span>{x}</span>
        </li>
      ))}
    </ul>
  );
  if (b.table) return (
    <WideTable>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[10px] tracking-widest uppercase opacity-50" style={{ borderBottom: "1px solid var(--c-ink-10)" }}>
            {b.table.head.map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {b.table.rows.map((r, i) => (
            <tr key={i} style={{ borderBottom: "1px solid var(--c-ink-08)" }}>
              {r.map((c, k) => <td key={k} className={`px-2 py-2 align-top ${k === 0 ? "font-mono text-xs whitespace-nowrap" : ""}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </WideTable>
  );
  return null;
}

// The same guide as a plain page for the print window. Everything is escaped:
// the system's name and addresses are typed by an administrator.
function printable(g) {
  const e = escapeHtml;
  const block = (b) => {
    if (b.h) return `<h3>${e(b.h)}</h3>`;
    if (b.p) return `<p>${e(b.p)}</p>`;
    if (b.code) return `<pre>${e(b.code)}</pre>`;
    if (b.list) return `<ul>${b.list.map((x) => `<li>${e(x)}</li>`).join("")}</ul>`;
    if (b.steps) return `<ol>${b.steps.map((x) => `<li>${e(x)}</li>`).join("")}</ol>`;
    if (b.checklist) return `<ul class="check">${b.checklist.map((x) => `<li><span class="box"></span>${e(x)}</li>`).join("")}</ul>`;
    if (b.table) return `<table><thead><tr>${b.table.head.map((h) => `<th>${e(h)}</th>`).join("")}</tr></thead><tbody>`
      + b.table.rows.map((r) => `<tr>${r.map((c, k) => `<td${k === 0 ? ' class="mono"' : ""}>${e(c)}</td>`).join("")}</tr>`).join("") + `</tbody></table>`;
    return "";
  };
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${e(g.system.name)} — SignFlow integration guide</title><style>
    body{font-family:Georgia,"Times New Roman",serif;color:#0F1A2E;max-width:820px;margin:28px auto;padding:0 24px;font-size:11pt;line-height:1.45;}
    h1{font-size:22pt;margin:0 0 2px;} .sub{color:#666;font-size:9pt;margin-bottom:22px;}
    h2{font-size:14pt;margin:26px 0 8px;border-bottom:1px solid #ccc;padding-bottom:3px;page-break-after:avoid;}
    h3{font-size:11pt;margin:16px 0 4px;page-break-after:avoid;}
    p{margin:6px 0;} ul,ol{margin:6px 0;padding-left:22px;} li{margin:2px 0;}
    pre{background:#f1efe8;padding:8px 10px;border-radius:4px;font:9pt Consolas,"Courier New",monospace;white-space:pre-wrap;word-break:break-all;page-break-inside:avoid;}
    table{border-collapse:collapse;width:100%;margin:8px 0;font-size:9.5pt;} th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top;}
    th{background:#f1efe8;} td.mono{font:9pt Consolas,"Courier New",monospace;white-space:nowrap;} tr{page-break-inside:avoid;}
    ul.check{list-style:none;padding-left:0;} ul.check li{display:flex;gap:8px;align-items:flex-start;margin:5px 0;}
    .box{display:inline-block;width:11px;height:11px;border:1.5px solid #555;margin-top:3px;flex:none;}
    @media print{@page{margin:14mm;} body{margin:0 auto;}}
  </style></head><body>
    <h1>Connecting ${e(g.system.name)} to SignFlow</h1>
    <div class="sub">Integration guide · ${e(ist(g.generatedAt))} · The key is not in this document; it is handed over separately.</div>
    ${g.sections.map((s) => `<h2>${e(s.title)}</h2>${s.body.map(block).join("")}`).join("")}
  </body></html>`;
}
