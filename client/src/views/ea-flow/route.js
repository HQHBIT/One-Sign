// A route for each document — the words and small lookups the board, the route
// panel and the signature-box screen share, so all three say the same thing.

export const ACTIONS_OFFERED = ["sign", "concern", "approve", "inform", "skip"];
export const ACTION_LABEL = {
  hold: "Holding step", sign: "Sign", concern: "Concern", approve: "Approve",
  inform: "For information", skip: "Skip this stage",
};
// The stage kind each action behaves as ("skip" is its own, for the box screen).
export const ACTION_KIND = { hold: "plain", sign: "signature", concern: "review", approve: "approval", inform: "cc", skip: "skip" };
export const KIND_ACTION = Object.fromEntries(Object.entries(ACTION_KIND).map(([a, k]) => [k, a]));
export const needsPerson = (action) => action === "sign" || action === "concern";
export const takesPerson = (action) => action === "sign" || action === "concern" || action === "approve";

export const routeFor = (doc, stageId) => doc?.route?.find((r) => r.stageId === stageId) || null;

const first = (name) => String(name || "").split(" ")[0] || "They";
const listNames = (people) => {
  const n = (people || []).map((p) => p.name);
  return n.length <= 1 ? (n[0] || "Nobody") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
};

/** One plain sentence: what happens at this stage for this paper. */
export function routeSentence(r) {
  const who = r.person?.name;
  switch (r.action) {
    case "sign": return who ? `${who} signs on the paper. The card waits until ${first(who)} has signed.` : "Choose who signs.";
    case "concern": return who ? `${who} opens it and gives their concern. No signature. The card waits for ${first(who)}.` : "Choose whose concern is needed.";
    case "approve": return who ? `${who} approves it; the Approved stamp and time are recorded. The card waits for ${first(who)}.` : "Arriving here marks it Approved, with the time. Nobody is asked.";
    case "inform": return r.people?.length ? `${listNames(r.people)} ${r.people.length > 1 ? "are" : "is"} shown it for information. The card does not wait.` : "Choose who is shown it.";
    case "skip": return "Skipped — nobody is asked, and it is recorded as skipped.";
    default: return "A holding step — nobody is asked.";
  }
}

/** The board's stages as THIS paper meets them, shaped like the board's stage
 *  objects (kind, signer, ccPeople), for screens written against stages. */
export function routeStages(doc, stages) {
  return (stages || []).map((s) => {
    const r = routeFor(doc, s.id);
    if (!r) return s;
    return {
      ...s,
      kind: ACTION_KIND[r.action],
      requiresSignature: r.action === "sign",
      signer: takesPerson(r.action) ? r.person : null,
      holder: takesPerson(r.action) ? r.person : null,
      ccPeople: r.action === "inform" ? r.people : [],
      routeState: r.state,
    };
  });
}
