// The pure half of a document's route: which action a stage defaults to, and
// what a stage looks like once this document's choice is applied.
//
//   node test/eaRoute.test.mjs      (from server/; no database needed)
import { applyRoute, defaultAction, kindForAction, parsePeople, ROUTE_ACTIONS } from "../src/eaRoute.js";

const pass = [], fail = [];
const ck = (ok, label) => (ok ? pass : fail).push(label);

const sig = { id: "s1", position: 1, stage_kind: "signature", signer_id: "u_ceo", requires_signature: 1 };
const rev = { id: "s2", position: 2, stage_kind: "review", signer_id: "u_cfo" };
const cc = { id: "s3", position: 3, stage_kind: "cc", signer_id: null };
const plain = { id: "s4", position: 4, stage_kind: "plain", signer_id: null };
const legacy = { id: "s5", position: 5, stage_kind: null, requires_signature: 1, signer_id: "u_old" };

ck(ROUTE_ACTIONS.join() === "hold,sign,concern,approve,inform,skip", "the six actions, in order");
ck(defaultAction(sig) === "sign", "a signature stage defaults to sign");
ck(defaultAction(rev) === "concern", "a review stage defaults to concern");
ck(defaultAction(cc) === "inform", "a cc stage defaults to inform");
ck(defaultAction(plain) === "hold", "a plain stage defaults to hold");
ck(defaultAction({ stage_kind: "approval" }) === "approve", "an approval stage defaults to approve");
ck(defaultAction(legacy) === "sign", "a row from before stage_kind still reads as sign");

ck(applyRoute(sig, null) === sig, "no row: the stage itself, untouched");
ck(applyRoute(null, { action: "sign" }) === null, "no stage: nothing");

const asConcern = applyRoute(sig, { action: "concern", person_id: "u_cfo", people_json: null });
ck(asConcern.stage_kind === "review" && asConcern.signer_id === "u_cfo" && asConcern.requires_signature === 0,
  "sign → concern: review kind, the chosen person, no signature");
ck(asConcern.id === "s1" && asConcern.position === 1, "id and position are kept");
ck(sig.stage_kind === "signature", "the board's stage object is not mutated");

const skipped = applyRoute(rev, { action: "skip", person_id: null, people_json: null });
ck(skipped.skip === true && skipped.stage_kind === "plain" && skipped.signer_id === null,
  "skip: nobody is asked even if the card is dragged onto the stage");

const informed = applyRoute(plain, { action: "inform", person_id: null, people_json: '["u_a","u_b"]' });
ck(informed.stage_kind === "cc" && informed.route_people.join() === "u_a,u_b", "inform: cc kind with this document's people");

const approveNobody = applyRoute(rev, { action: "approve", person_id: null, people_json: null });
ck(approveNobody.stage_kind === "approval" && approveNobody.signer_id === null, "approve with nobody named stamps on arrival");

ck(kindForAction("skip") === "plain" && kindForAction("sign") === "signature" && kindForAction("nonsense") === "plain", "kindForAction");
ck(parsePeople("not json").length === 0 && parsePeople('["a",1,"b"]').join() === "a,b", "parsePeople is forgiving and keeps strings only");

for (const p of pass) console.log("PASS  " + p);
for (const f of fail) console.log("FAIL  " + f);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
