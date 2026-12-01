// ============================================================
//   CONNECTED SYSTEMS — the documents HRMS (or FACTS, or any other connected
//   system) sent this person to sign. One tile per system, named after it.
//   ------------------------------------------------------------
//   Every one is also an ordinary request (it is in "Awaiting me" while it
//   waits); this tab gathers them with HRMS's own words — the committee and
//   the stage — and a way back to the committee in HRMS. The tile appears only
//   for someone who has at least one; the list comes from
//   GET /api/connected/mine, each document carrying its system's name. A
//   system switched off in Admin → Integrations simply stops appearing.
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

// Which system a document is from. A server from before systems had names
// sends neither field: that was HRMS.
const slugOf = (d) => d.systemSlug || "hrms";
const nameOf = (d) => d.system || "HRMS";
const TAB = "connected:";
/** The system a dashboard tab key names, or null when the tab is something else. */
export const connectedTab = (tab) => (typeof tab === "string" && tab.startsWith(TAB) ? tab.slice(TAB.length) : null);

// The dashboard tiles — one per system that sent this person something — as a
// list to spread into the tiles.
export function hrmsTiles(items) {
  const systems = new Map();
  for (const d of items) {
    const s = systems.get(slugOf(d)) || { slug: slugOf(d), name: nameOf(d), waiting: 0 };
    if (d.status === "pending") s.waiting++;
    systems.set(s.slug, s);
  }
  return [...systems.values()].map(s => ({
    key: TAB + s.slug, icon: Briefcase, title: s.name,
    desc: s.slug === "hrms"
      ? "Committee approval files sent from HRMS for your signature."
      : `Documents sent from ${s.name} for your signature.`,
    badge: s.waiting, color: "var(--c-gold)",
  }));
}

const PILL = {
  pending: { label: "Waiting for you", cls: "pill-pending" },
  signed: { label: "Signed", cls: "pill-approved" },
  rejected: { label: "Rejected", cls: "pill-rejected" },
  cancelled: { label: "Withdrawn by", style: { backgroundColor: "rgba(15,26,46,.08)", color: "rgba(15,26,46,.55)" } },
};

function HrmsStatusPill({ status, system }) {
  const p = PILL[status] || PILL.pending;
  return <span className={`pill ${p.cls || ""}`} style={p.style}>{status === "cancelled" ? `${p.label} ${system}` : p.label}</span>;
}

function HrmsRow({ d, i, onOpen }) {
  return (
    <div className={`px-3 sm:px-5 py-3 sm:py-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 ${i > 0 ? "border-t" : ""}`}
      style={{ borderColor: "var(--c-ink-10)" }}>
      <div className="min-w-0 flex-1">
        <div className="font-medium truncate">{d.title}</div>
        <div className="text-xs opacity-60 mt-0.5 truncate">
          {[d.committee, d.stage].filter(Boolean).join(" · ") || nameOf(d)}
        </div>
        <div className="text-[11px] opacity-50 mt-0.5">
          Sent {fmt(d.createdAt)}{d.signedAt ? ` · signed ${fmt(d.signedAt)}` : ""}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0 flex-wrap">
        <HrmsStatusPill status={d.status} system={nameOf(d)} />
        {d.status !== "cancelled" && (
          <button className="btn-primary text-xs" onClick={() => { markOpenedFromHrmsTab(d.id); onOpen(d.id); }}>
            {d.status === "pending" ? "Open & sign" : "Open"} <ArrowRight size={12} />
          </button>
        )}
        {d.hrmsUrl && (
          <a className="btn-ghost text-xs inline-flex items-center gap-1" href={d.hrmsUrl}>
            Back to {nameOf(d)} <ExternalLink size={12} />
          </a>
        )}
      </div>
    </div>
  );
}

// `system`: the short name of the system whose documents to list (the tile clicked).
export function HrmsDocumentsList({ items: all, system = "hrms", onOpen, back }) {
  const items = all.filter(d => slugOf(d) === system);
  const waiting = items.filter(d => d.status === "pending");
  const done = items.filter(d => d.status !== "pending");
  const title = items[0] ? nameOf(items[0]) : system.toUpperCase();
  return (
    <div>
      <BackHeader back={back} title={title} step={`${items.length} document${items.length === 1 ? "" : "s"}`} />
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
