// The guided Document flow (owner, 2026-12-27): "a better picture of the flow
// where the user can know and get guided through that flow itself".
//
// Everything the screen SAYS about a paper is worked out here, from the
// document the server sends, so the path, the guide and the list always agree —
// and so it can be tested without a browser.
import { KIND_ACTION, takesPerson } from "./route.js";
import { fmtDuration } from "./time.js";

/** "Ali", "Ali and Sara", "Ali, Sara and 2 others". */
export function names(people) {
  const n = (people || []).map((p) => p?.name).filter(Boolean);
  if (!n.length) return "";
  if (n.length <= 2) return n.join(" and ");
  return `${n[0]}, ${n[1]} and ${n.length - 2} other${n.length - 2 === 1 ? "" : "s"}`;
}

/** Who acts at this step of a route, as a phrase. */
export const whoAt = (r) => (r?.action === "inform" ? names(r.people) : r?.person?.name || "");

// What a step does, as the label on its station.
const LABEL = { sign: "Signs", concern: "Gives concern", approve: "Approves", inform: "Reads", skip: "Skipped", hold: "Holding step" };
// ...as a verb after the person's name ("Taha BS gives concern").
const VERB = { sign: "signs", concern: "gives concern", approve: "approves", inform: "reads" };
// ...as what the paper is waiting for ("With Taha BS to give concern").
const ASK = { sign: "to sign", concern: "to give concern", approve: "to approve", inform: "to read" };
// ...once it is behind the paper.
const PAST = { sign: "Signed", concern: "Concern given", approve: "Approved", inform: "Read", hold: "Passed" };

/** Does anybody act at this step? A holding step, a skipped one, or an
 *  approval that names nobody asks no one. */
export const asksSomeone = (r) => !!r && (r.action === "sign" || r.action === "concern" || r.action === "inform" || (r.action === "approve" && !!r.person));

/** The label on a step's station. `i` and `total` place it on the path: the
 *  first holding step is where the assistant sends from, the last is the end. */
export function stepLabel(r, i, total) {
  if (r.action === "hold") return i === total - 1 ? "Complete" : i === 0 ? "You send it" : "You move it on";
  if (r.action === "approve" && !r.person) return "Marked approved";
  return LABEL[r.action] || "Holding step";
}

/** One short clause for a route written out in words: "Taha BS gives concern". */
export function stepClause(r) {
  if (!asksSomeone(r)) return r.action === "approve" ? `marked approved at ${r.stageName}` : "";
  return `${whoAt(r) || r.stageName} ${r.action === "inform" && (r.people || []).length > 1 ? "read" : VERB[r.action]}`;
}

/** The whole route as a list of clauses, skipping what asks nobody. */
export function routeInWords(route, fromIndex = 0) {
  return (route || []).slice(fromIndex).filter((r) => r.action !== "skip").map(stepClause).filter(Boolean);
}

/** One plain sentence: what happens at this step for this paper. */
export function stepSentence(r, i, total) {
  const who = whoAt(r);
  const many = (r.people || []).length > 1;
  switch (r.action) {
    case "sign": return who ? `${who} signs on the paper. It moves on as soon as they have signed.` : "Choose who signs.";
    case "concern": return who ? `${who} opens it and gives their concern, without signing. It moves on once they have.` : "Choose whose concern is needed.";
    case "approve": return who
      ? `${who} approves it, and the approval and time are recorded. It moves on once they have.`
      : "Marked approved on arrival, with the time. Nobody is asked, so it waits here for you to move it on.";
    case "inform": return who ? `${who} ${many ? "are" : "is"} shown it to read. It moves on once ${many ? "all of them have" : "they have"} opened it.` : "Choose who reads it.";
    case "skip": return "Skipped for this paper. Nobody is asked.";
    default: return i === total - 1 ? "The paper is complete when it arrives here."
      : i === 0 ? "Where the paper starts. It waits here with you until you send it."
        : "A holding step. It waits here for you to move it on.";
  }
}

/** The board's stages as a fresh route — what a NEW paper does at each step
 *  until the assistant changes it. Shaped like the server's `route`. */
export function routeFromStages(stages) {
  return (stages || []).map((s, i) => {
    const kind = s.kind || (s.requiresSignature ? "signature" : "plain");
    const action = KIND_ACTION[kind] || "hold";
    const person = takesPerson(action) ? (s.holder || (action === "sign" ? s.signer : null) || null) : null;
    const people = action === "inform" ? (s.ccPeople || []) : [];
    return { stageId: s.id, stageName: s.name, position: i, action, defaultAction: action, changed: false, person, people, state: "ahead" };
  });
}

/** A route as the editor holds it: ids beside the people, so a picker can be
 *  a plain <select>. */
export const toDraft = (route) => (route || []).map((r) => ({
  ...r, personId: r.person?.id || "", peopleIds: (r.people || []).map((p) => p.id),
}));

/** The editor's row back as a route step, names looked up from `known`. */
export function fromDraft(row, known) {
  const nameOf = (id) => (known || []).find((x) => x.id === id)?.name || "";
  return {
    ...row,
    person: takesPerson(row.action) && row.personId ? { id: row.personId, name: nameOf(row.personId) } : null,
    people: row.action === "inform" ? row.peopleIds.map((id) => ({ id, name: nameOf(id) })) : [],
  };
}

/** Has the assistant changed this row from what it started as? */
export function rowChanged(row, original) {
  if (!original) return false;
  if (row.action !== original.action) return true;
  if (takesPerson(row.action)) return (row.personId || "") !== (original.person?.id || "");
  if (row.action !== "inform") return false;
  const was = new Set((original.people || []).map((p) => p.id));
  return row.peopleIds.length !== was.size || row.peopleIds.some((id) => !was.has(id));
}

/** What the server needs for one changed row. */
export const rowPayload = (row) => ({
  stageId: row.stageId, action: row.action,
  personId: takesPerson(row.action) ? (row.personId || null) : null,
  peopleIds: row.action === "inform" ? row.peopleIds : [],
});

/** The first thing wrong with a draft route, as a sentence — or null. */
export function draftProblem(rows, fromIndex = 0) {
  for (const r of rows.slice(fromIndex)) {
    if (r.action === "sign" && !r.personId) return `Choose who signs at "${r.stageName}".`;
    if (r.action === "concern" && !r.personId) return `Choose whose concern is needed at "${r.stageName}".`;
    if (r.action === "inform" && !r.peopleIds.length) return `Choose who reads it at "${r.stageName}".`;
  }
  return null;
}

/** Where a new paper begins: the first step, from `fromIndex`, it does not skip. */
export function startIndex(rows, fromIndex = 0) {
  const i = rows.findIndex((r, n) => n >= fromIndex && r.action !== "skip");
  return i < 0 ? rows.length - 1 : i;
}

/** Signing steps still without a box — the ones that must have one before the
 *  paper can go, because from then on it moves by itself. */
export function missingBoxes(doc) {
  const planned = doc?.plannedBoxes || {};
  const rejected = doc?.request?.status === "rejected";
  return (doc?.route || []).filter((r) => r.action === "sign"
    && (r.state === "ahead" || (r.state === "current" && (doc.notSent || rejected)))
    && !(planned[r.stageId]?.length > 0));
}

/** Signing steps whose box can still be placed or moved. */
export function placeableSigners(doc) {
  const rejected = doc?.request?.status === "rejected";
  return (doc?.route || []).filter((r) => r.action === "sign"
    && (r.state === "ahead" || (r.state === "current" && (doc.notSent || rejected))));
}

/**
 * Where one paper stands, in the words the guide uses.
 *   tone      "you" (the assistant must act) | "moving" (someone else has it,
 *             or it is on its way) | "done"
 *   headline  the one line that answers "where is it?"
 *   detail    what that means right now
 *   then      what happens after — or ""
 *   primary   the one action to offer: { type, label } or null.
 *             send     ask the signatory of the step it is on
 *             next     move it to its next step
 *             boxes    open the signature boxes
 *             remind   remind whoever has not opened it
 */
// "Waiting <1m" reads like a fault; a paper sent this minute was simply just asked.
export const waitText = (waited) => (waited === "<1m" ? "Asked just now" : `Waiting ${waited}`);

export function paperStatus(doc, now = Date.now()) {
  const route = doc?.route || [];
  const at = route.findIndex((r) => r.state === "current");
  const here = route[at] || null;
  const isLast = at === route.length - 1;
  const next = doc?.next || null;
  const waited = fmtDuration(now - Number(doc?.enteredStageAt || now));
  const need = missingBoxes(doc);
  const needNames = names(need.map((r) => r.person || { name: r.stageName }));
  const nextIs = next ? (asksSomeone(next) ? stepClause(next) : `it waits at ${next.stageName}`) : "it is complete";
  const then = (who) => (isLast ? "" : `When ${who} done, the paper moves on by itself and ${nextIs}.`);
  const boxes = { type: "boxes", label: `Place the box for ${needNames}` };
  const done = { tone: "done", headline: "Complete", detail: "Everyone on its path has done their part.", then: "", primary: null, waited };

  // The step is finished but the paper is still on it.
  const finished = (what) => {
    if (isLast) return done;
    if (need.length) {
      return { tone: "you", headline: `${what} — it needs a signature box`, waited, primary: boxes, then: "",
        detail: `${needNames} ${need.length > 1 ? "sign" : "signs"} next and ${need.length > 1 ? "have" : "has"} no box yet. Place it and the paper moves on.` };
    }
    return { tone: "moving", headline: `${what} — moving on`, waited, then: "",
      detail: next ? `It moves to ${next.stageName} by itself in a moment.` : "It moves on by itself in a moment.",
      primary: next ? { type: "next", label: "Move it on now" } : null };
  };
  // A step that names someone who was never asked: it was changed after the
  // paper arrived. Arriving is what asks, so it has to arrive again.
  const notAsked = (who) => ({ tone: "you", headline: `${who || "Nobody"} has not been asked yet`, waited, then: "", primary: null,
    detail: "This step was changed after the paper arrived. Move the paper to another step and back to ask them." });

  if (!here) return { tone: "moving", headline: "On its way", detail: "", then: "", primary: null, waited };
  const who = whoAt(here) || here.stageName;

  if (here.action === "sign") {
    const st = doc.request?.status;
    if (st === "rejected") {
      return { tone: "you", headline: `${who} sent it back`, waited, then: "",
        detail: doc.request.rejectReason ? `Their reason: "${doc.request.rejectReason}"` : "They rejected it without giving a reason.",
        primary: need.length ? boxes : { type: "send", label: `Send again to ${who}` } };
    }
    if (doc.notSent) {
      return { tone: "you", headline: `Ready to send to ${who}`, waited,
        detail: need.length ? `Place the signature box for ${needNames} first.` : `Nobody has been asked yet. Send it and ${who} is asked to sign.`,
        then: "", primary: need.length ? boxes : { type: "send", label: `Send to ${who}` } };
    }
    if (doc.waitingForSignature) {
      return { tone: "moving", headline: `With ${who} ${ASK.sign}`, waited, detail: `${waitText(waited)}. Nothing for you to do.`, then: then(`${who} is`), primary: null };
    }
    return finished(`${who} signed`);
  }

  if (here.action === "concern" || (here.action === "approve" && here.person)) {
    if (!doc.holder) return notAsked(who);
    if (!doc.holder.signedOffAt) {
      return { tone: "moving", headline: `With ${who} ${ASK[here.action]}`, waited,
        detail: `${waitText(waited)}. ${doc.holder.viewedAt ? `${who} has opened it.` : `${who} has not opened it yet.`}`,
        then: then(`${who} is`), primary: null };
    }
    return finished(here.action === "concern" ? `${who} gave their concern` : `${who} approved`);
  }

  if (here.action === "inform") {
    if (!doc.cc) return notAsked(who);
    if (doc.cc.viewed < doc.cc.notified) {
      const left = doc.cc.notified - doc.cc.viewed;
      const ready = doc.cc.canRemind && (!doc.cc.remindableAt || now >= doc.cc.remindableAt);
      return { tone: "moving", headline: `With ${who} ${ASK.inform}`, waited,
        detail: doc.cc.notified === 1 ? `${waitText(waited)}. Not opened yet.` : `${waitText(waited)}. ${doc.cc.viewed} of ${doc.cc.notified} have opened it.`,
        then: then(left > 1 ? "they are all" : `${doc.cc.notified === 1 ? who : "the last one"} is`),
        primary: ready ? { type: "remind", label: left === 1 ? "Send a reminder" : `Remind the ${left} who have not opened it` } : null };
    }
    return finished(doc.cc.notified === 1 ? `${who} has read it` : "Everyone has read it");
  }

  // A step nobody acts on: it waits for the assistant.
  if (isLast) return done;
  const go = need.length ? boxes
    : next ? { type: "next", label: asksSomeone(next) ? `Send to ${whoAt(next) || next.stageName}` : `Move it on to ${next.stageName}` } : null;
  if (at === 0 || !Object.keys(doc.visited || {}).some((id) => id !== here.stageId)) {
    return { tone: "you", headline: "With you — not sent yet", waited, primary: go,
      detail: need.length ? `Place the signature box for ${needNames}, then send it.` : "It is ready. Send it and you do not need to move it again.",
      then: next && asksSomeone(next) ? `Next: ${stepClause(next)}.` : "" };
  }
  return { tone: "you", headline: `Waiting for you at ${here.stageName}`, waited, primary: go,
    detail: here.action === "approve" ? "It was marked approved here. Nobody is asked at this step, so it waits for you." : "Nobody is asked at this step, so it waits for you to move it on.",
    then: next && asksSomeone(next) ? `Next: ${stepClause(next)}.` : "" };
}

/** One line for the paper in a list. */
export function statusLine(doc, now = Date.now()) {
  const s = paperStatus(doc, now);
  return s.tone === "done" ? "Complete" : s.tone === "moving" && s.waited ? `${s.headline} · ${s.waited}` : s.headline;
}

// ---------------------------------------------------------------------------
// The path: one station per step. Every caller builds the same shape, so the
// drawing code does not care whether it shows the flow, one paper, or a paper
// that is still being added.
//   state   "plain" | "done" | "now" | "next" | "skipped"
// ---------------------------------------------------------------------------
const station = (r, i, total, extra) => ({
  id: r.stageId, index: i, name: r.stageName, action: r.action,
  who: whoAt(r), label: stepLabel(r, i, total), state: "plain", tag: "", foot: "", ...extra,
});

/** The flow itself: what each step does and how many papers sit on it. */
export function flowStations(stages, docs) {
  const route = routeFromStages(stages);
  return route.map((r, i) => {
    const n = (docs || []).filter((d) => d.stageId === r.stageId).length;
    const last = i === route.length - 1;
    return station(r, i, route.length, {
      count: n,
      foot: n ? `${n} paper${n === 1 ? "" : "s"} ${last ? "completed" : "here"}` : (last ? "None completed yet" : "Nothing here"),
    });
  });
}

/** One paper's journey: what is done, where it is, what is still to come. */
export function paperStations(doc, now = Date.now()) {
  const route = doc?.route || [];
  const status = paperStatus(doc, now);
  const visited = doc?.visited || {};
  // Only the very next step is "Next"; the ones after it are simply ahead.
  const nextId = route.find((r) => r.state === "ahead" && r.action !== "skip")?.stageId;
  return route.map((r, i) => {
    if (r.action === "skip") return station(r, i, route.length, { state: "skipped", foot: "Skipped for this paper" });
    if (r.state === "passed") {
      // Behind the paper but never visited: it was filed further along, or
      // moved past by hand. Saying "Signed" there would be untrue.
      if (!visited[r.stageId]) return station(r, i, route.length, { state: "skipped", foot: "Not visited" });
      return station(r, i, route.length, { state: "done", tag: "Done", foot: i === 0 && r.action === "hold" ? "Sent" : PAST[r.action] || "Passed" });
    }
    if (r.state === "current") {
      if (status.tone === "done") return station(r, i, route.length, { state: "done", tag: "Done", foot: "Complete" });
      return station(r, i, route.length, { state: "now", tag: "Now", foot: status.tone === "you" ? "Waiting for you" : waitText(status.waited) });
    }
    const needsBox = r.action === "sign" && !(doc.plannedBoxes?.[r.stageId]?.length > 0);
    return station(r, i, route.length, { state: "next", tag: r.stageId === nextId ? "Next" : "", foot: needsBox ? "Needs a signature box" : i === route.length - 1 ? "" : "Then moves on" });
  });
}

/** A paper that is still being added: `rows` is the draft route, `from` the
 *  index it starts at, `boxes` what has been placed so far. */
export function draftStations(rows, known, { from = 0, boxes = {}, showBoxes = false } = {}) {
  const start = startIndex(rows, from);
  const nextIdx = rows.findIndex((r, i) => i > start && r.action !== "skip");
  return rows.map((row, i) => {
    const r = fromDraft(row, known);
    if (i < start && r.action !== "skip") return station(r, i, rows.length, { state: "skipped", foot: "Before it starts" });
    if (r.action === "skip") return station(r, i, rows.length, { state: "skipped", foot: "Skipped for this paper" });
    if (i === start) {
      return station(r, i, rows.length, { state: "now", tag: "Starts here",
        foot: asksSomeone(r) ? "Asked as soon as you add it" : "With you until you send it" });
    }
    const placed = boxes[r.stageId]?.length > 0;
    return station(r, i, rows.length, { state: "next", tag: i === nextIdx ? "Next" : "",
      foot: r.action === "sign" && showBoxes ? (placed ? "Box placed" : "Needs a signature box") : i === rows.length - 1 ? "" : "Then moves on" });
  });
}

/** Change what a step does, keeping the person where that still makes sense:
 *  a step named after someone should not forget them when "Signs" becomes
 *  "Reads", or the other way round. */
export function switchAction(row, action, usual) {
  if (action === row.action) return row;
  const next = { ...row, action };
  if (action === "inform" && !row.peopleIds.length && row.personId) next.peopleIds = [row.personId];
  if (takesPerson(action) && !row.personId && row.peopleIds.length === 1) next.personId = row.peopleIds[0];
  // Still nobody — a step that was skipped for this paper has forgotten its
  // people. Offer the ones the flow usually names there rather than a blank.
  const u = usual ? toDraft([usual])[0] : null;
  if (u && action === "inform" && !next.peopleIds.length) next.peopleIds = u.peopleIds.length ? u.peopleIds : u.personId ? [u.personId] : [];
  if (u && takesPerson(action) && !next.personId) next.personId = u.personId || (u.peopleIds.length === 1 ? u.peopleIds[0] : "");
  return next;
}
