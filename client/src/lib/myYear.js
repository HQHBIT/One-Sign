// ============================================================
//   MY YEAR — turns one person's figures into the pages of the story
//   ------------------------------------------------------------
//   Pure: figures in, pages out. A page is left out when there is too little
//   behind it to say anything true.
// ============================================================
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const HOUR = 3600000, DAY = 24 * HOUR;
const sum = a => a.reduce((x, y) => x + y, 0);
const plural = (n, one, many = one + "s") => (n === 1 ? one : many);
const docs = n => plural(n, "document");
const fmt = n => n.toLocaleString("en-IN");
export const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");

/** A length of time the way a person would say it. */
export function spoken(ms) {
  if (ms < HOUR) { const m = Math.max(1, Math.round(ms / 60000)); return `${m} ${plural(m, "minute")}`; }
  if (ms < 2 * DAY) { const h = Math.round(ms / HOUR); return `${h} ${plural(h, "hour")}`; }
  const d = Math.round(ms / DAY); return `${d} days`;
}

/** One month as calendar rows, Monday first: { day, count, level 0–4 }; null pads the first week. */
export function monthGrid(year, month, days, max) {
  const lead = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7, n = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return [...Array(lead).fill(null), ...Array.from({ length: n }, (_, i) => {
    const count = days[`${String(month + 1).padStart(2, "0")}-${String(i + 1).padStart(2, "0")}`] || 0;
    return { day: i + 1, count, level: count ? Math.max(1, Math.ceil(4 * count / Math.max(4, max))) : 0 };
  })];
}

const LABEL = {
  send: { signed: "Signed", withdrawn: "Withdrawn by you", rejected: "Rejected", returned: "Sent back to you", waiting: "Still waiting" },
  sign: { signed: "Signed", returned: "Sent back for changes", rejected: "Rejected" },
  both: { signed: "Signed by you", sent: "Sent to others", returned: "Sent back for changes", rejected: "Rejected" },
};

export function buildStory(d) {
  const n = d.total, max = Math.max(0, ...Object.values(d.days)), used = Object.keys(d.days).length, pages = [];
  const first = d.months.findIndex(Boolean), last = 11 - [...d.months].reverse().findIndex(Boolean), best = d.months.indexOf(Math.max(...d.months));

  pages.push({
    kind: "calendar", number: n, line: `${docs(n)} ${{ send: "sent", sign: "answered", both: "sent or signed" }[d.mode]}`,
    note: used === 1 ? "All on one day." : `On ${used} different days.`,
    months: d.months.slice(first, last + 1).map((count, i) => ({ name: MONTHS[first + i], count, days: monthGrid(d.year, first + i, d.days, max) })),
  });

  const [top, topCount] = d.outcome[0];
  pages.push({
    kind: "outcome", number: topCount,
    line: top !== "signed" ? LABEL[d.mode][top].toLowerCase() : d.mode === "send" ? plural(topCount, "was signed", "were signed") : "signed by you",
    note: topCount < n ? `Out of ${fmt(n)}.` : "Every one of them.",
    parts: d.outcome.map(([key, count]) => ({ key, count, label: LABEL[d.mode][key] })),
  });

  const busy = n >= 10 && last > first;
  if (busy) {
    const days = monthGrid(d.year, best, d.days, max), peak = Math.max(...days.map(x => x?.count || 0)), day = peak > 1 ? days.find(x => x?.count === peak).day : null;
    pages.push({
      kind: "month", word: MONTHS[best], line: "was your busiest month",
      note: `${fmt(d.months[best])} documents.` + (day ? ` The ${ordinal(day)} was the busiest day, with ${peak}.` : ""),
      name: `${MONTHS[best]} ${d.year}`, days, day,
    });
  }

  const timed = d.speed && d.usual != null && sum(d.speed) >= 5;
  if (timed) pages.push({
    kind: "clock", word: spoken(d.usual), line: d.mode === "send" ? "is the usual wait for a signature" : "is your usual time to sign",
    note: d.speed[0] ? `${fmt(d.speed[0])} of ${fmt(sum(d.speed))} were signed within a day.` : `${fmt(d.speed[1])} of ${fmt(sum(d.speed))} were signed within three days.`, share: Math.min(1, d.usual / DAY),
  });

  if (d.people?.some(([k]) => k !== "Others") && sum(d.people.map(p => p[1])) >= 5) {
    // "Others" is a remainder, never the headline, and always listed last.
    const [name, count] = d.people[0], most = Math.max(...d.people.map(p => p[1]));
    pages.push({
      kind: "people", word: name, line: d.mode === "send" ? `completed ${fmt(count)} of your documents` : "is who you signed for most",
      note: d.mode === "send" ? "By giving the last signature." : `${fmt(count)} ${docs(count)}.`, teams: d.mode !== "send",
      rows: d.people.map(([label, c]) => ({ label, count: c, share: c / most })),
    });
  }

  return {
    year: d.year, pages,
    figures: [
      d.sent > 0 ? { icon: "sent", value: fmt(d.sent), label: `${docs(d.sent)} sent` } : { icon: "sent", value: fmt(n), label: `${docs(n)} answered` },
      d.mode === "send" ? top === "signed" && { icon: "signed", value: fmt(topCount), label: "signed" } : d.signed > 0 && { icon: "signed", value: fmt(d.signed), label: "signed by you" },
      busy && { icon: "month", value: MONTHS[best], label: "busiest month" },
      timed && { icon: "quick", value: spoken(d.usual), label: d.mode === "send" ? "usual wait" : "usual time to sign" },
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
