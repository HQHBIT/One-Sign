// node client/src/views/ea-flow/status.test.mjs
import { paperStatus, paperStations, flowStations, draftStations, routeFromStages, toDraft, rowChanged, draftProblem,
  startIndex, missingBoxes, routeInWords, statusLine, names, stepLabel, switchAction } from "./status.js";

let pass = 0, fail = 0;
const ck = (ok, label) => { if (ok) pass++; else { fail++; console.log("FAIL", label); } };
const NOW = 1_800_000_000_000;
const H = 3600_000;

const P = (id, name) => ({ id, name });
const step = (stageId, stageName, action, state, extra = {}) => ({ stageId, stageName, action, state, person: null, people: [], ...extra });
// Received -> Shabbar signs -> Taikhoom signs -> Taha concern -> Mazoon reads -> Sign done
const route = (at, over = {}) => [
  step("s0", "Received", "hold"),
  step("s1", "Shabbar BS", "sign", "", { person: P("u1", "Shabbar BS") }),
  step("s2", "Taikhoom Bs", "sign", "", { person: P("u2", "Taikhoom Bs") }),
  step("s3", "Taha BS", "concern", "", { person: P("u3", "Taha BS") }),
  step("s4", "Mazoon Saheb", "inform", "", { people: [P("u4", "Mazoon Saheb")] }),
  step("s5", "Sign done", "hold"),
].map((r, i) => ({ ...r, ...(over[i] || {}), state: i < at ? "passed" : i === at ? "current" : "ahead" }));
const doc = (at, extra = {}, over = {}) => {
  const r = route(at, over);
  return { id: "d", title: "Paper", stageId: r[at].stageId, enteredStageAt: NOW - 2 * H, route: r,
    next: r.find((x) => x.state === "ahead" && x.action !== "skip") || null,
    plannedBoxes: { s1: [{}], s2: [{}] }, visited: Object.fromEntries(r.slice(0, at + 1).map((x) => [x.stageId, NOW - 3 * H])),
    request: null, notSent: false, waitingForSignature: false, cc: null, holder: null, ...extra };
};

// ---- names ----
ck(names([P(1, "A"), P(2, "B")]) === "A and B", "two names read 'A and B'");
ck(names([P(1, "A"), P(2, "B"), P(3, "C"), P(4, "D")]) === "A, B and 2 others", "four names are shortened");

// ---- with the assistant, at the start ----
let s = paperStatus(doc(0), NOW);
ck(s.tone === "you" && s.headline === "With you — not sent yet", "a new paper is with the assistant");
ck(s.primary?.type === "next" && s.primary.label === "Send to Shabbar BS", "…and the one action is Send to the first signatory");
s = paperStatus(doc(0, { plannedBoxes: { s1: [{}] } }), NOW);
ck(s.primary?.type === "boxes" && /Taikhoom Bs/.test(s.primary.label), "a signatory without a box turns Send into Place the box");
ck(missingBoxes(doc(0, { plannedBoxes: {} })).length === 2, "both signatories are missing a box when none is placed");

// ---- waiting for a signature ----
s = paperStatus(doc(2, { waitingForSignature: true, request: { status: "pending", signerName: "Taikhoom Bs" } }), NOW);
ck(s.tone === "moving" && s.headline === "With Taikhoom Bs to sign", "waiting on a signature names who has it");
ck(/2h/.test(s.detail) && /Nothing for you to do/.test(s.detail), "…says how long, and that nothing is needed");
ck(/Taha BS gives concern/.test(s.then), "…and what happens next");
ck(statusLine(doc(2, { waitingForSignature: true, request: { status: "pending" } }), NOW) === "With Taikhoom Bs to sign · 2h", "the list line carries the wait");

// ---- signature step that has not asked, and one sent back ----
s = paperStatus(doc(1, { notSent: true }), NOW);
ck(s.tone === "you" && s.primary?.type === "send" && s.primary.label === "Send to Shabbar BS", "a signing step that asked nobody offers Send");
s = paperStatus(doc(1, { request: { status: "rejected", rejectReason: "amount differs" } }), NOW);
ck(s.tone === "you" && s.headline === "Shabbar BS sent it back" && /amount differs/.test(s.detail), "a rejection is with the assistant, with the reason");
ck(s.primary?.type === "send" && /Send again/.test(s.primary.label), "…and can be sent again");
s = paperStatus(doc(1, { request: { status: "rejected" }, plannedBoxes: { s2: [{}] } }), NOW);
ck(s.primary?.type === "boxes", "sent back with its own box gone: place the box first");

// ---- signed, still on the step ----
s = paperStatus(doc(1, { request: { status: "approved" }, plannedBoxes: { s1: [{}] } }), NOW);
ck(s.tone === "you" && s.primary?.type === "boxes" && /Taikhoom Bs/.test(s.detail), "signed but the next signatory has no box: the assistant places it");
s = paperStatus(doc(1, { request: { status: "approved" } }), NOW);
ck(s.tone === "moving" && /moving on/.test(s.headline) && s.primary?.type === "next", "signed with every box in place: it is moving on");

// ---- concern ----
s = paperStatus(doc(3, { holder: { name: "Taha BS", asks: "concern", viewedAt: null, signedOffAt: null } }), NOW);
ck(s.tone === "moving" && s.headline === "With Taha BS to give concern" && /not opened it yet/.test(s.detail), "a concern step waits for its person");
ck(/Mazoon Saheb reads/.test(s.then), "…and names the reader that follows");
s = paperStatus(doc(3, { holder: null }), NOW);
ck(s.tone === "you" && /has not been asked yet/.test(s.headline), "a concern step whose person was never asked says so");

// ---- reads ----
s = paperStatus(doc(4, { cc: { notified: 1, viewed: 0, canRemind: true, remindableAt: 0 } }), NOW);
ck(s.tone === "moving" && s.headline === "With Mazoon Saheb to read" && s.primary?.type === "remind", "a reading step waits, and offers a reminder");
s = paperStatus(doc(4, { cc: { notified: 1, viewed: 0, canRemind: true, remindableAt: NOW + H } }), NOW);
ck(s.primary === null, "no reminder is offered while the last one is still fresh");
s = paperStatus(doc(4, { cc: { notified: 3, viewed: 1, canRemind: true, remindableAt: 0 } }, { 4: { people: [P("a", "A"), P("b", "B"), P("c", "C")] } }), NOW);
ck(/1 of 3 have opened it/.test(s.detail) && /Remind the 2/.test(s.primary?.label || ""), "several readers are counted");

// ---- complete ----
s = paperStatus(doc(5), NOW);
ck(s.tone === "done" && s.headline === "Complete" && s.primary === null, "the last step is complete");
ck(statusLine(doc(5), NOW) === "Complete", "…and reads Complete in the list");

// ---- a holding step in the middle ----
s = paperStatus(doc(2, {}, { 2: { action: "hold", person: null } }), NOW);
ck(s.tone === "you" && /Waiting for you at Taikhoom Bs/.test(s.headline) && s.primary?.label === "Send to Taha BS", "a holding step in the middle waits for the assistant");

// ---- the path for one paper ----
let st = paperStations(doc(2, { waitingForSignature: true, request: { status: "pending" } }), NOW);
ck(st.map((x) => x.state).join() === "done,done,now,next,next,next", "the path shows done, now and next");
ck(st[0].foot === "Sent" && st[1].foot === "Signed" && st[2].foot === "Waiting 2h", "…with what happened at each");
ck(st[0].label === "You send it" && st[5].label === "Complete" && st[3].label === "Gives concern", "each station says what happens there");
st = paperStations(doc(3, { holder: { signedOffAt: null } }, { 2: { action: "skip" } }), NOW);
ck(st[2].state === "skipped" && st[2].foot === "Skipped for this paper", "a skipped step is shown as skipped");
const filed = doc(3, { holder: { signedOffAt: null } }); filed.visited = { s3: NOW };
ck(paperStations(filed, NOW)[1].foot === "Not visited", "a step the paper never visited is not called Signed");
st = paperStations(doc(0, { plannedBoxes: { s1: [{}] } }), NOW);
ck(st[2].foot === "Needs a signature box" && st[1].foot === "Then moves on", "a signatory ahead without a box is flagged on the path");
ck(paperStations(doc(5), NOW)[5].state === "done", "a complete paper's last station is done");

// ---- the flow itself ----
const stages = [
  { id: "s0", name: "Received", kind: "plain" },
  { id: "s1", name: "Shabbar BS", kind: "signature", signer: P("u1", "Shabbar BS"), holder: P("u1", "Shabbar BS") },
  { id: "s3", name: "Taha BS", kind: "review", signer: P("u3", "Taha BS"), holder: P("u3", "Taha BS") },
  { id: "s4", name: "Readers", kind: "cc", signer: P("u4", "Mazoon"), ccPeople: [P("u4", "Mazoon"), P("u5", "Ali")] },
  { id: "s5", name: "Stamp", kind: "approval", signer: null, holder: null },
  { id: "s6", name: "Done", kind: "plain" },
];
const fr = routeFromStages(stages);
ck(fr.map((r) => r.action).join() === "hold,sign,concern,inform,approve,hold", "the board's stages become a fresh route");
ck(fr[3].people.length === 2 && fr[1].person?.id === "u1" && fr[4].person === null, "…with the people each stage names");
const fs = flowStations(stages, [{ stageId: "s1" }, { stageId: "s1" }, { stageId: "s6" }]);
ck(fs[1].foot === "2 papers here" && fs[0].foot === "Nothing here" && fs[5].foot === "1 paper completed", "the flow counts the papers at each step");
ck(fs[4].label === "Marked approved" && stepLabel(fr[5], 5, 6) === "Complete", "an approval naming nobody reads Marked approved");
ck(routeInWords(fr).join(" > ") === "Shabbar BS signs > Taha BS gives concern > Mazoon and Ali read > marked approved at Stamp", "the route reads as a sentence");

// ---- a paper being added ----
const rows = toDraft(fr);
ck(draftProblem(rows) === null, "an untouched draft has nothing wrong with it");
rows[2] = { ...rows[2], action: "sign", personId: "" };
ck(/Choose who signs at "Taha BS"/.test(draftProblem(rows) || ""), "a signing step with nobody chosen is named");
ck(rowChanged(rows[2], fr[2]) && !rowChanged(rows[1], fr[1]), "only the row that was changed counts as changed");
rows[2] = { ...rows[2], personId: "u3" };
const known = [P("u1", "Shabbar BS"), P("u3", "Taha BS"), P("u4", "Mazoon"), P("u5", "Ali")];
let ds = draftStations(rows, known, { boxes: { s1: [{}] }, showBoxes: true });
ck(ds[0].state === "now" && ds[0].foot === "With you until you send it", "a draft starts with the assistant");
ck(ds[1].foot === "Box placed" && ds[2].foot === "Needs a signature box", "the draft path shows which signatures have a box");
rows[0] = { ...rows[0], action: "skip" };
ck(startIndex(rows) === 1, "a skipped first step starts the paper at the next one");
ds = draftStations(rows, known, {});
ck(ds[0].state === "skipped" && ds[1].tag === "Starts here" && ds[1].foot === "Asked as soon as you add it", "…and the path says so");
ds = draftStations(toDraft(fr), known, { from: 2 });
ck(ds[1].foot === "Before it starts" && ds[2].tag === "Starts here", "a paper filed further along shows what came before it");

// ---- changing what a step does keeps its person ----
const sw = switchAction({ action: "sign", personId: "u1", peopleIds: [] }, "inform");
ck(sw.peopleIds.join() === "u1", "Signs to Reads keeps the same person as the reader");
ck(switchAction({ action: "inform", personId: "", peopleIds: ["u4"] }, "concern").personId === "u4", "Reads (one person) to Concern keeps them");
ck(switchAction({ action: "inform", personId: "", peopleIds: ["u4", "u5"] }, "sign").personId === "", "Reads (several) to Signs chooses nobody for the assistant");
// A step skipped for this paper has forgotten its people; switching it back on
// offers the ones the flow usually names there.
const usualReads = { stageId: "s4", action: "inform", person: null, people: [P("u4", "Mazoon"), P("u5", "Huzefa")] };
const usualSigns = { stageId: "s1", action: "sign", person: P("u1", "Shabbar"), people: [] };
const skipped = { action: "skip", personId: "", peopleIds: [] };
ck(switchAction(skipped, "inform", usualReads).peopleIds.join() === "u4,u5", "a skipped step switched back to Reads gets its usual readers");
ck(switchAction(skipped, "sign", usualSigns).personId === "u1", "a skipped step switched back to Signs gets its usual signer");
ck(switchAction(skipped, "inform", usualSigns).peopleIds.join() === "u1", "…and to Reads, the usual signer as the reader");
ck(switchAction(skipped, "sign", usualReads).personId === "", "several usual readers: nobody is guessed as the signer");
ck(switchAction({ action: "skip", personId: "u9", peopleIds: [] }, "sign", usualSigns).personId === "u9", "a person already chosen is never replaced by the usual one");
const p2 = paperStations({ route: route(1), plannedBoxes: {}, visited: { s0: 1, s1: 2 }, enteredStageAt: NOW - H }, NOW);
ck(p2.filter((s) => s.tag === "Next").length === 1, "only the very next step is marked Next");

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
