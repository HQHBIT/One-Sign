import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "../../api.js";
import { ago, ist, ms, say } from "./format.js";

// ============================================================
//   HEALTH — is the connection working, at a glance.
//   ------------------------------------------------------------
//   Calls today and over seven days, split into OK / refused (the caller's
//   mistake) / error (SignFlow's fault); how fast SignFlow answered; wrong-key
//   attempts; when a call last succeeded; documents waiting too long.
// ============================================================
export function HealthSection({ slug, notify, openActivity }) {
  const [h, setH] = useState(null);
  const load = () => api.integrationHealth(slug).then(setH).catch((e) => notify?.(say(e, "Could not load health"), "error"));
  useEffect(() => { setH(null); load(); }, [slug]);

  if (!h) return <div className="card p-8 text-sm opacity-50 text-center">Loading…</div>;

  const verdict = h.week.error > 0
    ? { text: "SignFlow returned errors this week — look at the Errors in the activity log.", color: "var(--c-rust)" }
    : h.week.total === 0
      ? { text: "No calls in the last seven days.", color: "rgba(15,26,46,.6)" }
      : h.week.refused > h.week.ok
        ? { text: "More calls were refused than accepted this week — the other system may be misconfigured.", color: "#b45309" }
        : { text: "Working normally.", color: "#166534" };

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="card p-5 flex items-center justify-between gap-4">
        <div>
          <div className="font-medium" style={{ color: verdict.color }}>{verdict.text}</div>
          <div className="text-sm opacity-60 mt-0.5">
            Last successful call: {h.lastOkAt ? `${ago(h.lastOkAt)} (${ist(h.lastOkAt)})` : "never"}
            {h.lastCallAt && h.lastCallAt !== h.lastOkAt ? ` · last call of any kind: ${ago(h.lastCallAt)}` : ""}
          </div>
        </div>
        <button className="btn-ghost text-xs shrink-0" onClick={load}><RefreshCw size={13} /> Refresh</button>
      </div>

      <Period title="Today" c={h.today} wrong={h.wrongKeys.today} openActivity={openActivity} />
      <Period title="Last 7 days" c={h.week} wrong={h.wrongKeys.week} openActivity={openActivity} />

      <div className="card p-5">
        <div className="text-xs tracking-wider uppercase opacity-60">Documents</div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mt-3">
          <Stat n={h.documents.total} label="Sent in all" />
          <Stat n={h.documents.waiting} label="Waiting" />
          <Stat n={h.documents.signed} label="Signed" />
          <Stat n={h.documents.rejected} label="Declined" />
          <Stat n={h.documents.cancelled} label="Withdrawn" />
        </div>
        {h.documents.waitingLong > 0 && (
          <div className="text-sm mt-4" style={{ color: "#b45309" }}>
            {h.documents.waitingLong} document{h.documents.waitingLong === 1 ? " has" : "s have"} been waiting more than 3 days. See Documents → Waiting.
          </div>
        )}
      </div>

      <div className="text-xs opacity-50">
        OK includes the “not yet” answers a system gets while it checks on a document. Refused is the caller&apos;s mistake (a bad field, an address not on file, an unknown signer).
        Error is SignFlow&apos;s own fault. The activity log is kept for {h.keptDays} days.
      </div>
    </div>
  );
}

function Period({ title, c, wrong, openActivity }) {
  return (
    <div className="card p-5">
      <div className="text-xs tracking-wider uppercase opacity-60">{title}</div>
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-4 mt-3">
        <Stat n={c.total} label="Calls" />
        <Stat n={c.ok} label="OK" color={c.ok ? "#166534" : undefined} onClick={() => openActivity("ok")} />
        <Stat n={c.refused} label="Refused" color={c.refused ? "#b45309" : undefined} onClick={() => openActivity("refused")} />
        <Stat n={c.error} label="Errors" color={c.error ? "var(--c-rust)" : undefined} onClick={() => openActivity("error")} />
        <Stat n={ms(c.avgMs)} label="Average answer" small />
        <Stat n={ms(c.maxMs)} label="Slowest answer" small />
      </div>
      <div className="text-xs opacity-60 mt-3">Wrong or missing key: {wrong} attempt{wrong === 1 ? "" : "s"}</div>
    </div>
  );
}

function Stat({ n, label, color, small, onClick }) {
  const body = (
    <>
      <div className={small ? "font-display text-xl" : "font-display text-3xl"} style={{ color }}>{n}</div>
      <div className="text-[10px] tracking-wider uppercase opacity-50 mt-0.5">{label}</div>
    </>
  );
  return onClick
    ? <button className="text-left hover:opacity-70" onClick={onClick} title="Show these in the activity log">{body}</button>
    : <div>{body}</div>;
}
