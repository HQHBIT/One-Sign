// ============================================================
//   PRAISE — the words on a top performer's own dashboard
//   Pure: places in ({ kind, rank, value }, best first), words out.
// ============================================================
import { spoken } from "./myYear.js";

const FIRST = {
  signed: y => `You signed more documents than anyone else at HQHB in ${y}.`,
  quick: y => `You were the quickest to sign at HQHB in ${y}.`,
  sent: y => `You sent more documents than anyone else at HQHB in ${y}.`,
};
const TOP = {
  signed: y => `You are one of the top three signers at HQHB in ${y}.`,
  quick: y => `You are one of the three quickest signers at HQHB in ${y}.`,
  sent: y => `You are one of the top three senders at HQHB in ${y}.`,
};
const THANKS = {
  signed: "Thank you for keeping everyone's work moving.",
  quick: "Thank you for never keeping people waiting.",
  sent: "Thank you for the work behind every one of them.",
};
const LABEL = { signed: "documents signed", quick: "usual time to sign", sent: "documents sent" };

export function praiseFor(awards, year) {
  const known = (awards || []).filter(a => FIRST[a.kind]);
  if (!known.length) return null;
  const lead = known[0];
  return {
    text: (lead.rank === 1 ? FIRST : TOP)[lead.kind](year), thanks: THANKS[lead.kind],
    figures: known.map(a => ({ kind: a.kind, value: a.kind === "quick" ? spoken(a.value) : a.value.toLocaleString("en-IN"), label: LABEL[a.kind], place: a.rank === 1 ? "First at HQHB" : "Top three" })),
  };
}
