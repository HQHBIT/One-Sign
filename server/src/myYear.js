// ============================================================
//   MY YEAR — one person's own year on SignFlow, worked out from rows
//   ------------------------------------------------------------
//   Pure: rows in, figures out, so it can be tested without a database. Every
//   figure is about the person asking. Each document counts once: something they
//   both sent and signed counts as signed.
// ============================================================
const IST = 19800000, DAY = 86400000;
export const yearStart = (y) => Date.UTC(y, 0, 1) - IST;
const monthOf = (t) => new Date(Number(t) + IST).getUTCMonth();
const dayOf = (t) => new Date(Number(t) + IST).toISOString().slice(5, 10);          // "MM-DD", Indian time
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const SIGNED = ["approved", "approved_pending"];

const buckets = (list) => list.reduce((b, ms) => (b[ms <= DAY ? 0 : ms <= 3 * DAY ? 1 : 2]++, b), [0, 0, 0]);

// The three biggest names, then everyone else together.
function top3(names) {
  const by = new Map();
  let others = 0;
  for (const n of names) n ? by.set(n, (by.get(n) || 0) + 1) : others++;
  const all = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [, n] of all.slice(3)) others += n;
  return [...all.slice(0, 3), ...(others ? [["Others", others]] : [])];
}

// sent:     my requests      { id, status, created_at, approved_at, approver_id, approver_name }
// signed:   my signatures    { request_id, requestor_id, team_name, signed_at, started_at }
// rejected: I turned down    { id, at }        returned: I sent back { id, at }
export function shapeYear({ userId, year, sent = [], signed = [], rejected = [], returned = [] }) {
  const mine = new Map();                                     // one signature per document: my last one
  for (const s of signed) { const o = mine.get(s.request_id); if (!o || Number(s.signed_at) > Number(o.signed_at)) mine.set(s.request_id, s); }
  const decided = new Map([...mine].map(([id, s]) => [id, { kind: "signed", at: s.signed_at }]));
  for (const r of rejected) if (!decided.has(r.id)) decided.set(r.id, { kind: "rejected", at: r.at });
  for (const r of returned) if (!decided.has(r.id)) decided.set(r.id, { kind: "returned", at: r.at });
  const onlySent = sent.filter((r) => !decided.has(r.id));

  const a = decided.size, b = onlySent.length;
  if (!a && !sent.length) return { available: false };
  const mode = a >= 3 && b >= 3 && Math.min(a, b) / Math.max(a, b) >= 0.1 ? "both" : a > b ? "sign" : "send";

  const count = (kind) => [...decided.values()].filter((d) => d.kind === kind).length;
  let outcome, when, times, people;
  if (mode === "send") {
    const n = (...st) => sent.filter((r) => st.includes(r.status)).length;
    outcome = [["signed", n(...SIGNED)], ["withdrawn", n("withdrawn")], ["rejected", n("rejected")], ["returned", n("changes_requested")], ["waiting", n("pending")]];
    when = sent.map((r) => r.created_at);
    const done = sent.filter((r) => SIGNED.includes(r.status) && r.approved_at && r.approver_id !== userId);
    times = done.map((r) => Number(r.approved_at) - Number(r.created_at));
    people = done.map((r) => r.approver_name);
  } else {
    outcome = [["signed", count("signed")], ["returned", count("returned")], ["rejected", count("rejected")]];
    when = [...decided.values()].map((d) => d.at);
    if (mode === "both") { outcome.splice(1, 0, ["sent", b]); when.push(...onlySent.map((r) => r.created_at)); }
    const forOthers = [...mine.values()].filter((s) => s.requestor_id !== userId);
    times = forOthers.map((s) => Number(s.signed_at) - Number(s.started_at));
    people = forOthers.map((s) => s.team_name);
  }
  const months = Array(12).fill(0);
  const days = {};
  for (const t of when) { months[monthOf(t)]++; days[dayOf(t)] = (days[dayOf(t)] || 0) + 1; }
  return {
    available: true, year, mode, total: when.length,
    outcome: outcome.filter(([, n]) => n > 0),
    months, days,
    speed: times.length ? buckets(times) : null,
    usual: times.length ? median(times) : null,             // half were quicker than this, in ms
    people: people.length ? top3(people) : null,
    sent: sent.length, signed: mine.size,
  };
}

// ---- who did most ----
// Three things worth thanking a person for. Small numbers prove nothing, so a
// person needs at least MIN documents, and at most half of those compared are
// praised (the top three where there are six or more; nobody when there is one).
// The figures are counted exactly as in the person's own story above.
const MIN = 20;
export function rankYear({ sent = [], signed = [] }) {
  const byUser = new Map();                                   // signer → (document → their last signature)
  for (const s of signed) {
    if (!byUser.has(s.signer)) byUser.set(s.signer, new Map());
    const m = byUser.get(s.signer), o = m.get(s.request_id);
    if (!o || Number(s.signed_at) > Number(o.signed_at)) m.set(s.request_id, s);
  }
  const most = [], quick = [];
  for (const [id, m] of byUser) {
    most.push([id, m.size]);
    const times = [...m.values()].filter((s) => s.requestor_id !== id).map((s) => Number(s.signed_at) - Number(s.started_at));
    if (times.length >= MIN) quick.push([id, median(times)]);
  }
  const out = new Map();
  const award = (kind, list, better) => {
    const places = Math.min(3, Math.floor(list.length / 2));
    for (const [id, value] of list) {
      const rank = 1 + list.filter(([, v]) => better(v, value)).length;    // equal figures share a place
      if (rank <= places) out.set(id, [...(out.get(id) || []), { kind, rank, value }]);
    }
  };
  award("signed", most.filter(([, n]) => n >= MIN), (a, b) => a > b);
  award("quick", quick, (a, b) => a < b);
  award("sent", sent.map((r) => [r.id, Number(r.n)]).filter(([, n]) => n >= MIN), (a, b) => a > b);
  for (const list of out.values()) list.sort((a, b) => a.rank - b.rank);   // the best place leads
  return out;
}
