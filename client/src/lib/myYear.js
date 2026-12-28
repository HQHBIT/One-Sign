// ============================================================
//   MY YEAR — turns one person's figures into the scenes of the story
//   ------------------------------------------------------------
//   One small sheet stands for one document (or, for very busy people, for a
//   few). Every scene regroups the same sheets. Numbers shown as text are
//   always the exact figures, never counted from the sheets.
// ============================================================
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const MAX_SHEETS = 300;
const plural = (n, one, many = one + "s") => (n === 1 ? one : many);

/** Share `sheets` between groups in proportion to `counts`; nothing non-zero disappears. */
export function shareOut(counts, sheets) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (!total) return counts.map(() => 0);
  const raw = counts.map(c => c * sheets / total);
  const out = raw.map((x, i) => (counts[i] ? Math.max(1, Math.floor(x)) : 0));
  let left = sheets - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).filter(([, i]) => counts[i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0; k++, left--) out[order[k % order.length][1]]++;
  while (left < 0) { out[out.indexOf(Math.max(...out))]--; left++; }
  return out;
}

const LABEL = {
  send: { signed: "signed", withdrawn: "withdrawn", rejected: "rejected", returned: "sent back to you", waiting: "still waiting" },
  sign: { signed: "signed by you", returned: "sent back for changes", rejected: "rejected" },
  both: { signed: "signed by you", sent: "sent to others", returned: "sent back for changes", rejected: "rejected" },
};
const TONE = { signed: "forest", withdrawn: "sand", rejected: "rust", returned: "earth", waiting: "gold", sent: "ink" };

export function buildStory(d) {
  const n = d.total, per = Math.max(1, Math.ceil(n / MAX_SHEETS)), sheets = Math.ceil(n / per);
  const did = { send: "sent", sign: "answered", both: "sent or signed" }[d.mode];
  const docs = c => plural(c, "document");
  const scenes = [];
  const add = (s, counts, room) => {
    const total = counts.reduce((a, b) => a + b, 0);
    const own = shareOut(counts, room == null ? sheets : Math.max(counts.filter(Boolean).length, Math.min(room, Math.round(total / per))));
    scenes.push({ ...s, groups: s.groups.map((g, i) => ({ ...g, count: counts[i], sheets: own[i] })) });
  };

  add({
    layout: "wall", legend: true, kicker: d.mode === "send" ? "What happened to them" : d.mode === "sign" ? "What you decided" : "Your part in them",
    number: d.outcome[0][1],
    line: d.outcome[0][0] === "signed" ? (d.mode === "send" ? (d.outcome[0][1] === 1 ? "was signed" : "were signed") : "signed by you") : LABEL[d.mode][d.outcome[0][0]],
    groups: d.outcome.map(([k]) => ({ label: LABEL[d.mode][k], tone: TONE[k] })),
  }, d.outcome.map(x => x[1]));

  const first = d.months.findIndex(Boolean), last = 11 - [...d.months].reverse().findIndex(Boolean), best = d.months.indexOf(Math.max(...d.months));
  const busy = n >= 10 && last > first;
  if (busy) add({
    layout: "columns", best: best - first, kicker: "Your busiest month", word: MONTHS[best], line: `${d.months[best]} ${docs(d.months[best])}`,
    groups: d.months.slice(first, last + 1).map((_, i) => ({ label: MONTHS[first + i].slice(0, 3) })),
  }, d.months.slice(first, last + 1));

  // The next two are about signed documents only: the other sheets step aside.
  const room = d.outcome[0][0] === "signed" ? scenes[0].groups[0].sheets : 0;
  const sum = a => a.reduce((x, y) => x + y, 0);
  const quick = d.speed && sum(d.speed) >= 5 && d.speed[0] > 0 && room >= 3;
  if (quick) add({
    layout: "columns", best: 0, subset: true, kicker: d.mode === "send" ? "How quickly they were signed" : "How quickly you signed",
    number: d.speed[0], line: "signed within a day", note: `Out of ${sum(d.speed)} signed ${docs(sum(d.speed))}.`,
    groups: ["Within a day", "1 to 3 days", "Longer"].map(label => ({ label })),
  }, d.speed, room);
  const named = d.people?.filter(([k]) => k !== "Others") || [];
  if (named.length && sum(d.people.map(p => p[1])) >= 5 && room >= d.people.length) add({
    layout: "rows", best: 0, subset: true, kicker: d.mode === "send" ? "Who completed most of them" : "Who you signed for most",
    word: d.people[0][0], line: d.mode === "send" ? `gave the last signature on ${d.people[0][1]}` : `${d.people[0][1]} ${docs(d.people[0][1])}`,
    groups: d.people.map(([label]) => ({ label })),
  }, d.people.map(p => p[1]), room);

  return {
    year: d.year, sheets, scenes,
    first: { kicker: `In ${d.year}`, number: n, line: `${docs(n)} ${did}`, note: per === 1 ? "Each sheet is one document." : `Each sheet is about ${per} documents.` },
    tiles: [
      d.sent > 0 ? { icon: "sent", value: d.sent, label: `${docs(d.sent)} sent` } : { icon: "sent", value: n, label: `${docs(n)} answered` },
      d.mode === "send" ? d.outcome[0][0] === "signed" && { icon: "signed", value: d.outcome[0][1], label: "signed" }
        : d.signed > 0 && { icon: "signed", value: d.signed, label: "signed by you" },
      busy && { icon: "month", value: MONTHS[best], label: "busiest month" },
      quick && { icon: "quick", value: d.speed[0], label: "signed within a day" },
    ].filter(Boolean),
  };
}

/** What is waiting for this person now, and the dashboard list that shows it. */
export function nextStep({ role, turn, returned, open }) {
  if (role === "admin") return null;
  const signer = role === "approver" || role === "executive";
  if (turn) return { text: `${turn} ${plural(turn, "document is", "documents are")} waiting for your signature.`, button: turn === 1 ? "Review the document" : `Review the ${turn} documents`, tab: signer ? "pending" : "awaiting-sig" };
  if (returned) return { text: `${returned} ${plural(returned, "document was", "documents were")} sent back to you for changes.`, button: "See what to change", tab: signer ? "my-requests" : "returned" };
  if (open) return { text: `${open} of your documents ${plural(open, "is", "are")} still waiting for a signature.`, button: "See my documents", tab: signer ? "my-requests" : "pending" };
  return null;
}
