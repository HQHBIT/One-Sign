import { useEffect, useState } from "react";
import { api } from "../../api.js";
import { BackHeader } from "../../components/BackHeader.jsx";
import { OnOff } from "./OnOff.jsx";
import { ConnectionSection } from "./ConnectionSection.jsx";
import { GuideSection } from "./GuideSection.jsx";
import { DocumentsSection } from "./DocumentsSection.jsx";
import { ActivitySection } from "./ActivitySection.jsx";
import { HealthSection } from "./HealthSection.jsx";
import { ChangesSection } from "./ChangesSection.jsx";
import { say } from "./format.js";

// One connected system. A bar of sections; the section below it.
const SECTIONS = [
  ["connection", "Connection"],
  ["guide", "Integration guide"],
  ["documents", "Documents"],
  ["activity", "Activity log"],
  ["health", "Health"],
  ["changes", "Changes"],
];

export function IntegrationDetail({ slug, back, notify }) {
  const [system, setSystem] = useState(null);
  const [section, setSection] = useState("connection");
  const [activityFilter, setActivityFilter] = useState("");

  const load = () => api.integrationGet(slug).then(setSystem).catch((e) => notify?.(say(e, "Could not load the system"), "error"));
  useEffect(() => { load(); }, [slug]);

  const openActivity = (outcome) => { setActivityFilter(outcome); setSection("activity"); };

  return (
    <div>
      <BackHeader back={back} title={system?.name || "…"} actions={system ? <OnOff on={system.enabled} /> : null} />

      <div className="flex gap-1 mt-6 overflow-x-auto" style={{ borderBottom: "1px solid var(--c-ink-10)" }}>
        {SECTIONS.map(([key, label]) => (
          <button key={key} onClick={() => setSection(key)}
            className="px-3 sm:px-4 py-2.5 text-sm whitespace-nowrap"
            style={section === key
              ? { borderBottom: "2px solid var(--c-gold)", marginBottom: -1, fontWeight: 600 }
              : { opacity: 0.6 }}>
            {label}
          </button>
        ))}
      </div>

      <div className="mt-6">
        {!system ? <div className="card p-8 text-sm opacity-50 text-center">Loading…</div>
          : section === "connection" ? <ConnectionSection system={system} onChange={setSystem} reload={load} notify={notify} />
          : section === "guide" ? <GuideSection slug={slug} notify={notify} />
          : section === "documents" ? <DocumentsSection slug={slug} notify={notify} />
          : section === "activity" ? <ActivitySection slug={slug} notify={notify} startOutcome={activityFilter} />
          : section === "health" ? <HealthSection slug={slug} notify={notify} openActivity={openActivity} />
          : <ChangesSection slug={slug} notify={notify} />}
      </div>
    </div>
  );
}
