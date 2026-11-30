// ============================================================
//   HRMS — the documents HRMS sent this person to sign.
//   ------------------------------------------------------------
//   Every one is also an ordinary request (it is in "Awaiting me" while it
//   waits); this tab gathers them with HRMS's own words — the committee and
//   the stage — and a way back to the committee in HRMS. The tile appears only
//   for someone who has at least one; the list comes from
//   GET /api/connect/hrms/mine, which 404s when the connection is off, and that
//   reads as "none".
// ============================================================
import { useEffect, useState } from "react";
import { Briefcase, ExternalLink, ArrowRight } from "lucide-react";
import { api } from "../api.js";
import { markOpenedFromHrmsTab } from "../lib/hrmsReturn.js";
import { fmt } from "../lib/format.js";
import { BackHeader } from "./BackHeader.jsx";

// `changeKey` re-reads the list when it changes (pass the requests array, so a
// live update that refreshes the requests refreshes this too).
export function useHrmsDocuments(userId, changeKey) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let dead = false;
    api.hrmsMine()
      .then(list => { if (!dead) setItems(Array.isArray(list) ? list : []); })
      .catch(() => { if (!dead) setItems([]); });
    return () => { dead = true; };
  }, [userId, changeKey]);
  return items;
}

// The dashboard tile, as a one-element list to spread into the tiles — or none.
export function hrmsTiles(items) {
  if (!items.length) return [];
  const waiting = items.filter(d => d.status === "pending").length;
  return [{
    key: "hrms", icon: Briefcase, title: "HRMS",
    desc: "Committee approval files sent from HRMS for your signature.",
    badge: waiting, color: "var(--c-gold)",
  }];
}

const PILL = {
  pending: { label: "Waiting for you", cls: "pill-pending" },
  signed: { label: "Signed", cls: "pill-approved" },
  rejected: { label: "Rejected", cls: "pill-rejected" },
  cancelled: { label: "Withdrawn by HRMS", style: { backgroundColor: "rgba(15,26,46,.08)", color: "rgba(15,26,46,.55)" } },
};

function HrmsStatusPill({ status }) {
  const p = PILL[status] || PILL.pending;
  return <span className={`pill ${p.cls || ""}`} style={p.style}>{p.label}</span>;
}

function HrmsRow({ d, i, onOpen }) {
  return (
    <div className={`px-3 sm:px-5 py-3 sm:py-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 ${i > 0 ? "border-t" : ""}`}
      style={{ borderColor: "var(--c-ink-10)" }}>
      <div className="min-w-0 flex-1">
        <div className="font-medium truncate">{d.title}</div>
        <div className="text-xs opacity-60 mt-0.5 truncate">
          {[d.committee, d.stage].filter(Boolean).join(" · ") || "HRMS"}
        </div>
        <div className="text-[11px] opacity-50 mt-0.5">
          Sent {fmt(d.createdAt)}{d.signedAt ? ` · signed ${fmt(d.signedAt)}` : ""}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <HrmsStatusPill status={d.status} />
        {d.status !== "cancelled" && (
          <button className="btn-primary text-xs" onClick={() => { markOpenedFromHrmsTab(d.id); onOpen(d.id); }}>
            {d.status === "pending" ? "Open & sign" : "Open"} <ArrowRight size={12} />
          </button>
        )}
        {d.hrmsUrl && (
          <a className="btn-ghost text-xs inline-flex items-center gap-1" href={d.hrmsUrl}>
            Back to HRMS <ExternalLink size={12} />
          </a>
        )}
      </div>
    </div>
  );
}

export function HrmsDocumentsList({ items, onOpen, back }) {
  const waiting = items.filter(d => d.status === "pending");
  const done = items.filter(d => d.status !== "pending");
  return (
    <div>
      <BackHeader back={back} title="HRMS" step={`${items.length} document${items.length === 1 ? "" : "s"}`} />
      {[["Waiting for your signature", waiting], ["Earlier", done]].map(([title, list]) => list.length > 0 && (
        <div key={title} className="mt-8">
          <h3 className="font-display text-xl sm:text-2xl mb-3">{title}</h3>
          <div className="card overflow-hidden">
            {list.map((d, i) => <HrmsRow key={d.id} d={d} i={i} onOpen={onOpen} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
